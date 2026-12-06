import { ClipColorGrade, ProjectSettings, TimelineClip, Track } from "../types/editor";

export interface CompositorRenderOptions {
  /** Render resolution multiplier (1 = full, 0.5 = half, 0.25 = quarter) for fast preview */
  scale?: number;
  /** Skip expensive Canvas2D CSS filters (blur/color grade) for low-end GPUs */
  bypassEffects?: boolean;
}

interface VideoPoolEntry {
  src: string;
  el: HTMLVideoElement;
  disposed: boolean;
  hasInitialSeek: boolean;
  lastSeekTarget: number;
  pendingPausedSeek: number | null;
  lastHardSeekAt: number;
  lastAppliedRate: number;
  isPlayPending: boolean;
  preseekedTo: number | null;
  lastUsedAt: number;
}

const MAX_VIDEO_POOL_SIZE = 6;
const VIDEO_PRELOAD_AHEAD_SEC = 3.0;
const VIDEO_KEEP_BEHIND_SEC = 2.0;
const HARD_SEEK_COOLDOWN_MS = 450;

interface ImagePoolEntry {
  src: string;
  el: HTMLImageElement;
  loaded: boolean;
}

function buildFilterString(g: ClipColorGrade): string {
  const hasB = g.brightness !== 100;
  const hasC = g.contrast !== 100;
  const hasS = g.saturate !== 100;
  const hasH = g.hue !== 0;
  const hasBlur = g.blur > 0;
  if (!hasB && !hasC && !hasS && !hasH && !hasBlur) return "none";

  const parts: string[] = [];
  if (hasB) parts.push(`brightness(${g.brightness}%)`);
  if (hasC) parts.push(`contrast(${g.contrast}%)`);
  if (hasS) parts.push(`saturate(${g.saturate}%)`);
  if (hasH) parts.push(`hue-rotate(${g.hue}deg)`);
  if (hasBlur) parts.push(`blur(${g.blur}px)`);
  return parts.join(" ");
}

function computeFadeAlpha(
  localTime: number,
  duration: number,
  fadeIn: number,
  fadeOut: number
): number {
  let alpha = 1;
  if (fadeIn > 0 && localTime < fadeIn) {
    alpha = Math.min(alpha, Math.max(0, localTime / fadeIn));
  }
  if (fadeOut > 0 && localTime > duration - fadeOut) {
    alpha = Math.min(alpha, Math.max(0, (duration - localTime) / fadeOut));
  }
  return alpha;
}

function hexToRgba(hex: string, alphaPercent: number): string {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16) || 0;
  const g = parseInt(clean.slice(2, 4), 16) || 0;
  const b = parseInt(clean.slice(4, 6), 16) || 0;
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, alphaPercent / 100))})`;
}

function clampVideoTime(video: HTMLVideoElement, clip: TimelineClip, rawTarget: number): number {
  const mediaDur =
    Number.isFinite(video.duration) && video.duration > 0
      ? Math.min(clip.sourceDuration, video.duration)
      : clip.sourceDuration;
  const maxTime = Math.max(0, mediaDur - 0.03);
  return Math.max(0, Math.min(maxTime, rawTarget));
}

/**
 * High-performance Canvas2D compositor using a hardware-accelerated HTML5 <video> & <img> pool.
 * Used for browser MediaRecorder exports and Canvas2D fallback rendering.
 */
export class KromaCompositor {
  private videoPool = new Map<string, VideoPoolEntry>();
  private imagePool = new Map<string, ImagePoolEntry>();
  private onFrameReadyCallback: (() => void) | null = null;

  // Pre-allocated scratch collections (zero per-frame heap allocations)
  private scratchExistingIds = new Set<string>();
  private scratchActiveIds = new Set<string>();
  private scratchNearbyIds = new Set<string>();
  private scratchUpcoming: TimelineClip[] = [];
  private scratchInactiveEvict: [string, VideoPoolEntry][] = [];

  public setOnFrameReady(cb: (() => void) | null): void {
    this.onFrameReadyCallback = cb;
  }

  private getVideoEntry(clip: TimelineClip): VideoPoolEntry | null {
    if (!clip.src) return null;
    const existing = this.videoPool.get(clip.id);
    if (existing && existing.src === clip.src) {
      existing.lastUsedAt = performance.now();
      return existing;
    }

    if (existing) {
      existing.disposed = true;
      this.releaseVideoElement(existing.el);
      this.videoPool.delete(clip.id);
    }

    const video = document.createElement("video");
    video.muted = true; // Audio is handled by KromaAudioEngine for synced mixing + VU meter
    video.playsInline = true;
    video.preload = "auto";
    video.crossOrigin = "anonymous";

    const entry: VideoPoolEntry = {
      src: clip.src,
      el: video,
      disposed: false,
      hasInitialSeek: false,
      lastSeekTarget: -1,
      pendingPausedSeek: null,
      lastHardSeekAt: 0,
      lastAppliedRate: 1,
      isPlayPending: false,
      preseekedTo: null,
      lastUsedAt: performance.now(),
    };

    video.addEventListener("loadeddata", () => {
      if (entry.disposed) return;
      this.onFrameReadyCallback?.();
    });

    video.addEventListener("loadedmetadata", () => {
      if (entry.disposed) return;
      if (entry.preseekedTo !== null && !video.seeking) {
        const maxT =
          Number.isFinite(video.duration) && video.duration > 0
            ? Math.max(0, video.duration - 0.03)
            : entry.preseekedTo;
        const safe = Math.max(0, Math.min(maxT, entry.preseekedTo));
        if (Math.abs(video.currentTime - safe) > 0.04) {
          try {
            video.currentTime = safe;
          } catch {
            // ignore
          }
        }
        entry.hasInitialSeek = true;
      }
    });

    video.addEventListener("seeked", () => {
      if (entry.disposed) return;
      if (entry.pendingPausedSeek !== null && video.paused) {
        const nextTarget = entry.pendingPausedSeek;
        entry.pendingPausedSeek = null;
        if (Math.abs(video.currentTime - nextTarget) > 0.025) {
          try {
            video.currentTime = nextTarget;
          } catch {
            // ignore
          }
          return;
        }
      }
      this.onFrameReadyCallback?.();
    });

    video.src = clip.src;
    this.videoPool.set(clip.id, entry);
    return entry;
  }

  private releaseVideoElement(el: HTMLVideoElement): void {
    try {
      el.pause();
      el.removeAttribute("src");
      el.load();
    } catch {
      // ignore
    }
  }

  private getImageEntry(clip: TimelineClip): ImagePoolEntry | null {
    if (!clip.src) return null;
    const existing = this.imagePool.get(clip.id);
    if (existing && existing.src === clip.src) return existing;

    const img = new Image();
    img.crossOrigin = "anonymous";
    const entry: ImagePoolEntry = { src: clip.src, el: img, loaded: false };
    img.onload = () => {
      entry.loaded = true;
      this.onFrameReadyCallback?.();
    };
    img.src = clip.src;
    this.imagePool.set(clip.id, entry);
    return entry;
  }

  public syncAndRender(
    canvas: HTMLCanvasElement,
    tracks: Track[],
    project: ProjectSettings,
    playhead: number,
    isPlaying: boolean,
    options?: CompositorRenderOptions
  ): void {
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return;

    const renderScale = Math.max(0.25, Math.min(1, options?.scale ?? 1));
    const bypassEffects = options?.bypassEffects ?? false;

    const targetW = Math.max(2, Math.round(project.width * renderScale));
    const targetH = Math.max(2, Math.round(project.height * renderScale));

    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const virtualW = project.width;
    const virtualH = project.height;

    ctx.save();
    ctx.setTransform(renderScale, 0, 0, renderScale, 0, 0);
    ctx.filter = "none";
    ctx.globalAlpha = 1;
    ctx.fillStyle = project.backgroundColor || "#000000";
    ctx.fillRect(0, 0, virtualW, virtualH);

    const now = performance.now();
    const existingVideoClipIds = this.scratchExistingIds;
    const activeVideoClipIds = this.scratchActiveIds;
    const nearbyVideoClipIds = this.scratchNearbyIds;
    const upcomingVideoClips = this.scratchUpcoming;

    existingVideoClipIds.clear();
    activeVideoClipIds.clear();
    nearbyVideoClipIds.clear();
    upcomingVideoClips.length = 0;

    // Draw bottom-to-top so upper tracks (V2) overlay lower tracks (V1)
    for (let ti = tracks.length - 1; ti >= 0; ti--) {
      const track = tracks[ti];
      if (track.type !== "video") continue;
      const items = track.items;

      for (let ci = 0; ci < items.length; ci++) {
        const clip = items[ci];
        if (clip.kind === "video") {
          existingVideoClipIds.add(clip.id);
          const clipEnd = clip.start + clip.duration;
          const isAhead =
            clip.start >= playhead && clip.start <= playhead + VIDEO_PRELOAD_AHEAD_SEC;
          const isBehind =
            clipEnd <= playhead && clipEnd >= playhead - VIDEO_KEEP_BEHIND_SEC;
          const isActive = playhead >= clip.start && playhead < clipEnd;
          if (isActive || isAhead || isBehind) {
            nearbyVideoClipIds.add(clip.id);
          }
          if (!track.isHidden && !isActive && isAhead) {
            upcomingVideoClips.push(clip);
          }
        }
      }
      if (track.isHidden) continue;

      for (let ci = 0; ci < items.length; ci++) {
        const clip = items[ci];
        if (playhead < clip.start || playhead >= clip.start + clip.duration) {
          continue;
        }

        const localTime = playhead - clip.start;
        const fade = computeFadeAlpha(
          localTime,
          clip.duration,
          clip.transition.fadeIn,
          clip.transition.fadeOut
        );
        const opacity = Math.max(0, Math.min(1, (clip.transform.opacity / 100) * fade));
        if (opacity <= 0.001) continue;

        if (clip.kind === "video") {
          activeVideoClipIds.add(clip.id);
          const entry = this.getVideoEntry(clip);
          if (!entry) continue;

          const video = entry.el;
          const targetSourceTime = clampVideoTime(
            video,
            clip,
            clip.trimIn + localTime * clip.speed
          );
          const baseRate = Math.max(0.25, Math.min(4, clip.speed));

          if (isPlaying) {
            entry.pendingPausedSeek = null;
            if (!video.seeking && video.readyState >= 1) {
              const signedDrift = video.currentTime - targetSourceTime;
              const absDrift = Math.abs(signedDrift);
              let didHardSeek = false;

              if (
                (!entry.hasInitialSeek && absDrift > 0.04) ||
                (absDrift > 0.38 && now - entry.lastHardSeekAt > HARD_SEEK_COOLDOWN_MS)
              ) {
                try {
                  video.currentTime = targetSourceTime;
                  entry.lastHardSeekAt = now;
                  entry.hasInitialSeek = true;
                  didHardSeek = true;
                } catch {
                  // ignore
                }
                if (Math.abs(entry.lastAppliedRate - baseRate) > 0.005) {
                  video.playbackRate = baseRate;
                  entry.lastAppliedRate = baseRate;
                }
              } else if (absDrift > 0.075) {
                const correction = Math.max(-0.03, Math.min(0.03, -signedDrift * 0.16));
                const nudged = Math.max(0.25, Math.min(4, baseRate * (1 + correction)));
                if (Math.abs(entry.lastAppliedRate - nudged) > 0.004) {
                  video.playbackRate = nudged;
                  entry.lastAppliedRate = nudged;
                }
              } else if (Math.abs(entry.lastAppliedRate - baseRate) > 0.005) {
                video.playbackRate = baseRate;
                entry.lastAppliedRate = baseRate;
              }

              entry.hasInitialSeek = true;

              if (!didHardSeek && video.paused && !entry.isPlayPending && video.readyState >= 2) {
                entry.isPlayPending = true;
                video
                  .play()
                  .catch(() => {})
                  .finally(() => {
                    entry.isPlayPending = false;
                  });
              }
            } else if (video.readyState < 1) {
              entry.preseekedTo = targetSourceTime;
            }
          } else {
            if (!video.paused) video.pause();
            if (Math.abs(entry.lastAppliedRate - baseRate) > 0.005) {
              video.playbackRate = baseRate;
              entry.lastAppliedRate = baseRate;
            }
            if (video.readyState >= 1) {
              if (
                Math.abs(video.currentTime - targetSourceTime) > 0.025 &&
                Math.abs(entry.lastSeekTarget - targetSourceTime) > 0.015
              ) {
                if (video.seeking) {
                  entry.pendingPausedSeek = targetSourceTime;
                } else {
                  entry.pendingPausedSeek = null;
                  entry.lastSeekTarget = targetSourceTime;
                  try {
                    video.currentTime = targetSourceTime;
                  } catch {
                    // ignore
                  }
                }
              }
              entry.hasInitialSeek = true;
            } else {
              entry.preseekedTo = targetSourceTime;
            }
          }

          if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
            this.drawVisualLayer(
              ctx,
              virtualW,
              virtualH,
              video,
              video.videoWidth,
              video.videoHeight,
              clip,
              opacity,
              bypassEffects
            );
          }
        } else if (clip.kind === "image") {
          const entry = this.getImageEntry(clip);
          if (entry && entry.loaded && entry.el.naturalWidth > 0) {
            this.drawVisualLayer(
              ctx,
              virtualW,
              virtualH,
              entry.el,
              entry.el.naturalWidth,
              entry.el.naturalHeight,
              clip,
              opacity,
              bypassEffects
            );
          }
        } else if (clip.kind === "text" && clip.textStyle) {
          this.drawTextLayer(ctx, virtualW, virtualH, clip, opacity);
        }
      }
    }

    ctx.restore();

    // Pre-warm upcoming video clips so transitions in Canvas2D export have frames ready
    if (isPlaying && upcomingVideoClips.length > 0) {
      if (upcomingVideoClips.length > 1) {
        upcomingVideoClips.sort((a, b) => a.start - b.start);
      }
      for (let i = 0; i < upcomingVideoClips.length; i++) {
        const clip = upcomingVideoClips[i];
        if (this.videoPool.size >= MAX_VIDEO_POOL_SIZE && !this.videoPool.has(clip.id)) break;
        const entry = this.getVideoEntry(clip);
        if (!entry) continue;
        if (!entry.el.paused) entry.el.pause();
        const targetTrim = clampVideoTime(entry.el, clip, clip.trimIn);
        entry.preseekedTo = targetTrim;
        if (
          entry.el.readyState >= 1 &&
          !entry.el.seeking &&
          Math.abs(entry.el.currentTime - targetTrim) > 0.05
        ) {
          try {
            entry.el.currentTime = targetTrim;
            entry.hasInitialSeek = true;
          } catch {
            // ignore
          }
        }
      }
    }

    // Pause inactive videos and evict deleted or distant ones to keep decoder RAM low
    for (const [id, entry] of this.videoPool.entries()) {
      if (!existingVideoClipIds.has(id) || (!activeVideoClipIds.has(id) && !nearbyVideoClipIds.has(id))) {
        entry.disposed = true;
        this.releaseVideoElement(entry.el);
        this.videoPool.delete(id);
      } else if (!activeVideoClipIds.has(id) && !entry.el.paused) {
        entry.el.pause();
      }
    }

    // Hard LRU cap on inactive video decoders
    if (this.videoPool.size > MAX_VIDEO_POOL_SIZE) {
      const inactive = this.scratchInactiveEvict;
      inactive.length = 0;
      for (const pair of this.videoPool.entries()) {
        if (!activeVideoClipIds.has(pair[0])) {
          inactive.push(pair);
        }
      }
      inactive.sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt);
      let excess = this.videoPool.size - MAX_VIDEO_POOL_SIZE;
      for (let i = 0; i < inactive.length && excess > 0; i++) {
        const [id, entry] = inactive[i];
        entry.disposed = true;
        this.releaseVideoElement(entry.el);
        this.videoPool.delete(id);
        excess--;
      }
      inactive.length = 0;
    }
  }

  private drawVisualLayer(
    ctx: CanvasRenderingContext2D,
    canvasW: number,
    canvasH: number,
    source: HTMLVideoElement | HTMLImageElement,
    srcW: number,
    srcH: number,
    clip: TimelineClip,
    opacity: number,
    bypassEffects = false
  ): void {
    const srcRatio = srcW / srcH;
    const dstRatio = canvasW / canvasH;
    let drawW = canvasW;
    let drawH = canvasH;
    if (srcRatio > dstRatio) {
      drawW = canvasW;
      drawH = canvasW / srcRatio;
    } else {
      drawH = canvasH;
      drawW = canvasH * srcRatio;
    }

    const { x, y, scale, rotation, flipH, flipV } = clip.transform;
    const scaleFactor = scale / 100;

    ctx.save();
    ctx.globalAlpha = opacity;
    if (!bypassEffects) {
      const filter = buildFilterString(clip.colorGrade);
      if (filter !== "none") ctx.filter = filter;
    }

    ctx.translate(canvasW / 2 + x, canvasH / 2 + y);
    if (rotation !== 0) ctx.rotate((rotation * Math.PI) / 180);
    ctx.scale(scaleFactor * (flipH ? -1 : 1), scaleFactor * (flipV ? -1 : 1));

    ctx.drawImage(source, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();
  }

  private drawTextLayer(
    ctx: CanvasRenderingContext2D,
    canvasW: number,
    canvasH: number,
    clip: TimelineClip,
    opacity: number
  ): void {
    const style = clip.textStyle;
    if (!style || !style.text.trim()) return;

    const { x, y, scale, rotation, flipH, flipV } = clip.transform;
    const scaleFactor = scale / 100;

    ctx.save();
    ctx.globalAlpha = opacity;
    ctx.translate(canvasW / 2 + x, canvasH / 2 + y);
    if (rotation !== 0) ctx.rotate((rotation * Math.PI) / 180);
    ctx.scale(scaleFactor * (flipH ? -1 : 1), scaleFactor * (flipV ? -1 : 1));

    ctx.font = `${style.fontWeight} ${style.fontSize}px ${style.fontFamily}`;
    ctx.textBaseline = "middle";
    ctx.textAlign = style.align;

    const lines = style.text.split("\n");
    const lineHeight = style.fontSize * 1.24;
    const totalH = lines.length * lineHeight;

    let maxLineW = 0;
    for (const line of lines) {
      const m = ctx.measureText(line);
      if (m.width > maxLineW) maxLineW = m.width;
    }

    if (style.backgroundOpacity > 0) {
      const padX = style.fontSize * 0.45;
      const padY = style.fontSize * 0.25;
      const boxW = maxLineW + padX * 2;
      const boxH = totalH + padY * 2;
      let boxX = -boxW / 2;
      if (style.align === "left") boxX = -padX;
      if (style.align === "right") boxX = -boxW + padX;

      ctx.fillStyle = hexToRgba(style.backgroundColor, style.backgroundOpacity);
      ctx.beginPath();
      ctx.roundRect(boxX, -boxH / 2, boxW, boxH, Math.min(24, style.fontSize * 0.25));
      ctx.fill();
    }

    if (style.shadow) {
      ctx.shadowColor = "rgba(0, 0, 0, 0.72)";
      ctx.shadowBlur = Math.max(4, style.fontSize * 0.14);
      ctx.shadowOffsetY = Math.max(2, style.fontSize * 0.05);
    }

    ctx.fillStyle = style.color;
    lines.forEach((line, i) => {
      const ly = -totalH / 2 + lineHeight * (i + 0.5);
      ctx.fillText(line, 0, ly);
    });

    ctx.restore();
  }

  public pauseAll(): void {
    for (const entry of this.videoPool.values()) {
      if (!entry.el.paused) entry.el.pause();
    }
  }

  public dispose(): void {
    for (const entry of this.videoPool.values()) {
      entry.disposed = true;
      this.releaseVideoElement(entry.el);
    }
    this.videoPool.clear();
    this.imagePool.clear();
  }
}

export const sharedCompositor = new KromaCompositor();
