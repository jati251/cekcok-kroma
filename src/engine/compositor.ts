import { ClipColorGrade, ProjectSettings, TimelineClip, Track } from "../types/editor";

interface VideoPoolEntry {
  src: string;
  el: HTMLVideoElement;
  lastSeekTarget: number;
}

interface ImagePoolEntry {
  src: string;
  el: HTMLImageElement;
  loaded: boolean;
}

function buildFilterString(g: ClipColorGrade): string {
  const parts: string[] = [];
  if (g.brightness !== 100) parts.push(`brightness(${g.brightness}%)`);
  if (g.contrast !== 100) parts.push(`contrast(${g.contrast}%)`);
  if (g.saturate !== 100) parts.push(`saturate(${g.saturate}%)`);
  if (g.hue !== 0) parts.push(`hue-rotate(${g.hue}deg)`);
  if (g.blur > 0) parts.push(`blur(${g.blur}px)`);
  return parts.length > 0 ? parts.join(" ") : "none";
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

/**
 * High-performance Canvas2D compositor using a hardware-accelerated HTML5 <video> & <img> pool.
 */
export class KromaCompositor {
  private videoPool = new Map<string, VideoPoolEntry>();
  private imagePool = new Map<string, ImagePoolEntry>();
  private onFrameReadyCallback: (() => void) | null = null;

  public setOnFrameReady(cb: (() => void) | null): void {
    this.onFrameReadyCallback = cb;
  }

  private getVideoEntry(clip: TimelineClip): VideoPoolEntry | null {
    if (!clip.src) return null;
    const existing = this.videoPool.get(clip.id);
    if (existing && existing.src === clip.src) return existing;

    if (existing) {
      existing.el.pause();
      existing.el.src = "";
      this.videoPool.delete(clip.id);
    }

    const video = document.createElement("video");
    video.src = clip.src;
    video.muted = true; // Audio is handled by KromaAudioEngine for synced mixing + VU meter
    video.playsInline = true;
    video.preload = "auto";
    video.crossOrigin = "anonymous";

    const triggerRedraw = () => {
      this.onFrameReadyCallback?.();
    };
    video.addEventListener("loadeddata", triggerRedraw);
    video.addEventListener("seeked", triggerRedraw);

    const entry: VideoPoolEntry = {
      src: clip.src,
      el: video,
      lastSeekTarget: -1,
    };
    this.videoPool.set(clip.id, entry);
    return entry;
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
    isPlaying: boolean
  ): void {
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return;

    if (canvas.width !== project.width || canvas.height !== project.height) {
      canvas.width = project.width;
      canvas.height = project.height;
    }

    // Background fill
    ctx.save();
    ctx.filter = "none";
    ctx.globalAlpha = 1;
    ctx.fillStyle = project.backgroundColor || "#000000";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.restore();

    // Collect all existing video clip IDs to prune removed ones
    const existingVideoClipIds = new Set<string>();
    const activeVideoClipIds = new Set<string>();

    // Video tracks are ordered top-to-bottom in UI (V2 above V1).
    // Draw bottom-to-top so upper tracks overlay lower tracks!
    const videoTracks = tracks.filter((t) => t.type === "video").reverse();

    for (const track of videoTracks) {
      for (const clip of track.items) {
        if (clip.kind === "video") existingVideoClipIds.add(clip.id);
      }
      if (track.isHidden) continue;

      for (const clip of track.items) {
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
          const targetSourceTime = Math.max(
            0,
            Math.min(
              Math.max(0, clip.sourceDuration - 0.03),
              clip.trimIn + localTime * clip.speed
            )
          );

          const clampedRate = Math.max(0.25, Math.min(4, clip.speed));
          if (Math.abs(video.playbackRate - clampedRate) > 0.01) {
            video.playbackRate = clampedRate;
          }

          if (isPlaying) {
            const drift = Math.abs(video.currentTime - targetSourceTime);
            if (drift > 0.15 && video.readyState >= 1) {
              video.currentTime = targetSourceTime;
            }
            if (video.paused && video.readyState >= 2) {
              video.play().catch(() => {});
            }
          } else {
            if (!video.paused) video.pause();
            if (
              video.readyState >= 1 &&
              Math.abs(video.currentTime - targetSourceTime) > 0.025 &&
              Math.abs(entry.lastSeekTarget - targetSourceTime) > 0.015
            ) {
              entry.lastSeekTarget = targetSourceTime;
              video.currentTime = targetSourceTime;
            }
          }

          if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
            this.drawVisualLayer(
              ctx,
              canvas.width,
              canvas.height,
              video,
              video.videoWidth,
              video.videoHeight,
              clip,
              opacity
            );
          }
        } else if (clip.kind === "image") {
          const entry = this.getImageEntry(clip);
          if (entry && entry.loaded && entry.el.naturalWidth > 0) {
            this.drawVisualLayer(
              ctx,
              canvas.width,
              canvas.height,
              entry.el,
              entry.el.naturalWidth,
              entry.el.naturalHeight,
              clip,
              opacity
            );
          }
        } else if (clip.kind === "text" && clip.textStyle) {
          this.drawTextLayer(ctx, canvas.width, canvas.height, clip, opacity);
        }
      }
    }

    // Pause inactive videos and prune deleted ones
    for (const [id, entry] of this.videoPool.entries()) {
      if (!existingVideoClipIds.has(id)) {
        entry.el.pause();
        entry.el.src = "";
        this.videoPool.delete(id);
      } else if (!activeVideoClipIds.has(id) && !entry.el.paused) {
        entry.el.pause();
      }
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
    opacity: number
  ): void {
    // Aspect-fit into canvas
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
    const filter = buildFilterString(clip.colorGrade);
    if (filter !== "none") ctx.filter = filter;

    ctx.translate(canvasW / 2 + x, canvasH / 2 + y);
    if (rotation !== 0) ctx.rotate((rotation * Math.PI) / 180);
    ctx.scale(
      scaleFactor * (flipH ? -1 : 1),
      scaleFactor * (flipV ? -1 : 1)
    );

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

    const { x, y, scale, rotation } = clip.transform;
    const scaleFactor = scale / 100;

    ctx.save();
    ctx.globalAlpha = opacity;
    ctx.translate(canvasW / 2 + x, canvasH / 2 + y);
    if (rotation !== 0) ctx.rotate((rotation * Math.PI) / 180);
    ctx.scale(scaleFactor, scaleFactor);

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

    // Optional rounded pill background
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
      entry.el.pause();
      entry.el.src = "";
    }
    this.videoPool.clear();
    this.imagePool.clear();
  }
}

export const sharedCompositor = new KromaCompositor();
