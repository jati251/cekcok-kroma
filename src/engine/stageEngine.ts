import { ClipColorGrade, ProjectSettings, TimelineClip, Track } from "../types/editor";
import { sharedAudioEngine } from "./audioEngine";

export interface StageSyncOptions {
  /** Preview quality hint: 1 = Full, 0.5 = Balanced, 0.25 = Ultra-light (controls blur & decoder pool) */
  quality?: number;
  /** Virtual stage resolution multiplier (0.25..1) so GPU textures & filters rasterize fewer pixels */
  renderScale?: number;
  /** Global transport shuttle multiplier (e.g. -4, -2, -1, 1, 2, 4) */
  playbackRate?: number;
  /** Skip CSS color/blur filters for maximum GPU throughput */
  bypassEffects?: boolean;
  /** True while actively dragging the playhead scrub bar (uses fastSeek & skips lookahead pre-warm) */
  isScrubbing?: boolean;
  /** Force immediate exact seek (e.g. on loop wrap, jump, or scrub settle) */
  forceSeek?: boolean;
}

export interface StageSyncResult {
  /** True when the master/active video clip does not yet have a decoded frame ready or is seeking */
  hasBufferingVideo: boolean;
  /** Number of simultaneously active video layers at this playhead */
  activeVideoCount: number;
  /** Hardware media clock timeline position from the primary actively-playing video (null if none playing) */
  masterVideoClockPos: number | null;
  /** Clip ID currently serving as the hardware master clock */
  masterVideoClipId: string | null;
  /** Map of pooled visible video clip IDs (active + pre-warmed) to their mounted <video> elements */
  activeVideoElements: Map<string, HTMLVideoElement>;
}

interface VideoLayerEntry {
  clipId: string;
  src: string;
  el: HTMLVideoElement;
  disposed: boolean;
  isPlayPending: boolean;
  hasInitialSeek: boolean;
  lastHardSeekAt: number;
  lastAppliedRate: number;
  preseekedTo: number | null;
  pendingPausedSeek: number | null;
  pendingPausedFast: boolean;
  lastUsedAt: number;
  // Dirty-checked style caches to avoid redundant DOM writes on steady playback frames
  lastTransform: string;
  lastOpacity: string;
  lastFilter: string;
  lastZIndex: string;
  lastVisibility: string;
  lastWillChange: string;
  isVisible: boolean;
}

interface ImageLayerEntry {
  clipId: string;
  src: string;
  el: HTMLImageElement;
  loaded: boolean;
  lastTransform: string;
  lastOpacity: string;
  lastFilter: string;
  lastZIndex: string;
  lastVisibility: string;
  lastWillChange: string;
  isVisible: boolean;
}

interface TextLayerEntry {
  clipId: string;
  outer: HTMLDivElement;
  inner: HTMLDivElement;
  lastTransform: string;
  lastOpacity: string;
  lastZIndex: string;
  lastVisibility: string;
  lastWillChange: string;
  lastStyleSig: string;
  lastText: string;
  isVisible: boolean;
}

const PRELOAD_AHEAD_SEC = 2.5;
const NEXT_CLIP_MAX_AHEAD_SEC = 6.0;
const KEEP_BEHIND_SEC = 1.5;
const SECONDARY_HARD_SEEK_COOLDOWN_MS = 1500;
const SECONDARY_DRIFT_THRESHOLD_SEC = 0.45;

function setVideoPreservesPitch(video: HTMLVideoElement): void {
  const v = video as HTMLVideoElement & {
    preservesPitch?: boolean;
    webkitPreservesPitch?: boolean;
  };
  if ("preservesPitch" in v) {
    v.preservesPitch = true;
  }
  if ("webkitPreservesPitch" in v) {
    v.webkitPreservesPitch = true;
  }
}

function buildCssFilter(
  g: ClipColorGrade,
  quality: number,
  renderScale: number,
  bypassEffects: boolean
): string {
  if (bypassEffects) return "none";
  const hasBrightness = g.brightness !== 100;
  const hasContrast = g.contrast !== 100;
  const hasSaturate = g.saturate !== 100;
  const hasHue = g.hue !== 0;
  const hasBlur = g.blur > 0 && quality > 0.25;
  if (!hasBrightness && !hasContrast && !hasSaturate && !hasHue && !hasBlur) {
    return "none";
  }
  const parts: string[] = [];
  if (hasBrightness) parts.push(`brightness(${g.brightness}%)`);
  if (hasContrast) parts.push(`contrast(${g.contrast}%)`);
  if (hasSaturate) parts.push(`saturate(${g.saturate}%)`);
  if (hasHue) parts.push(`hue-rotate(${g.hue}deg)`);
  if (hasBlur) {
    const scaledBlur = Math.max(0.5, g.blur * Math.min(quality, renderScale));
    parts.push(`blur(${scaledBlur.toFixed(2)}px)`);
  }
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

function buildVisualTransform(clip: TimelineClip, renderScale: number): string {
  const { x, y, scale, rotation, flipH, flipV } = clip.transform;
  const tx = Math.round(x * renderScale * 100) / 100;
  const ty = Math.round(y * renderScale * 100) / 100;
  const sx = (scale / 100) * (flipH ? -1 : 1);
  const sy = (scale / 100) * (flipV ? -1 : 1);
  return `translate3d(${tx}px, ${ty}px, 0) rotate(${rotation}deg) scale(${sx}, ${sy})`;
}

function clampSourceTime(video: HTMLVideoElement, clip: TimelineClip, rawTarget: number): number {
  const mediaDur =
    Number.isFinite(video.duration) && video.duration > 0
      ? Math.min(clip.sourceDuration, video.duration)
      : clip.sourceDuration;
  const maxTime = Math.max(0, mediaDur - 0.03);
  return Math.max(0, Math.min(maxTime, rawTarget));
}

function seekVideoElement(video: HTMLVideoElement, target: number, fast: boolean): void {
  const safe = Math.max(0, target);
  try {
    if (fast && typeof video.fastSeek === "function") {
      video.fastSeek(safe);
    } else {
      video.currentTime = safe;
    }
  } catch {
    try {
      video.currentTime = safe;
    } catch {
      // ignore seek race
    }
  }
}

/**
 * Zero-copy Hardware GPU Preview Stage Engine.
 *
 * Mounts pooled native <video>, <img>, and text <div> elements directly inside a
 * resolution-scaled virtual stage container so macOS WKWebView (CoreAnimation/VideoToolbox)
 * and Windows WebView2 (DirectComposition) composite multiple video streams entirely
 * on the GPU with zero Canvas2D texture readbacks and true resolution scaling.
 */
export class KromaStageEngine {
  private container: HTMLDivElement | null = null;
  private videoPool = new Map<string, VideoLayerEntry>();
  private imagePool = new Map<string, ImageLayerEntry>();
  private textPool = new Map<string, TextLayerEntry>();
  private lastBgColor = "";

  // Pre-allocated scratch collections reused across every rAF tick (zero GC churn)
  private scratchExistingVideoIds = new Set<string>();
  private scratchActiveVideoIds = new Set<string>();
  private scratchKeepVideoIds = new Set<string>();
  private scratchExistingImageIds = new Set<string>();
  private scratchActiveImageIds = new Set<string>();
  private scratchExistingTextIds = new Set<string>();
  private scratchActiveTextIds = new Set<string>();
  private scratchUpcomingVideos: TimelineClip[] = [];
  private scratchUpcomingImages: TimelineClip[] = [];
  private scratchActiveVideoElements = new Map<string, HTMLVideoElement>();
  private scratchInactiveEvict: [string, VideoLayerEntry][] = [];

  public attachContainer(container: HTMLDivElement): void {
    if (this.container === container) return;
    this.container = container;
    this.lastBgColor = "";

    // Re-attach any warm pooled elements (e.g. switching between Easy & Pro mode)
    for (const entry of this.videoPool.values()) {
      if (entry.el.parentElement !== container) {
        container.appendChild(entry.el);
      }
    }
    for (const entry of this.imagePool.values()) {
      if (entry.el.parentElement !== container) {
        container.appendChild(entry.el);
      }
    }
    for (const entry of this.textPool.values()) {
      if (entry.outer.parentElement !== container) {
        container.appendChild(entry.outer);
      }
    }
  }

  public detachContainer(container: HTMLDivElement): void {
    if (this.container !== container) return;
    this.pauseAll();
    this.container = null;
  }

  private getOrCreateVideoEntry(clip: TimelineClip): VideoLayerEntry | null {
    if (!clip.src || !this.container) return null;
    const existing = this.videoPool.get(clip.id);
    if (existing && existing.src === clip.src) {
      existing.lastUsedAt = performance.now();
      if (!existing.el.poster && clip.thumbnail) {
        existing.el.poster = clip.thumbnail;
      }
      if (existing.el.parentElement !== this.container) {
        this.container.appendChild(existing.el);
      }
      return existing;
    }

    if (existing) {
      this.releaseVideoEntry(clip.id);
    }

    const video = document.createElement("video");
    video.crossOrigin = "anonymous";
    video.muted = true; // Unmuted & routed automatically by KromaAudioEngine when paired
    video.playsInline = true;
    video.preload = "auto";
    video.disableRemotePlayback = true;
    setVideoPreservesPitch(video);
    if (clip.thumbnail) {
      video.poster = clip.thumbnail;
    }

    // Base GPU-composited full-stage aspect-fit styling
    video.style.position = "absolute";
    video.style.inset = "0";
    video.style.width = "100%";
    video.style.height = "100%";
    video.style.objectFit = "contain";
    video.style.transformOrigin = "center center";
    video.style.pointerEvents = "none";
    video.style.willChange = "auto";
    video.style.visibility = "hidden";
    video.style.opacity = "0";
    video.style.zIndex = "-1";
    video.style.transform = "translate3d(0px, 0px, 0)";
    video.style.filter = "none";

    const entry: VideoLayerEntry = {
      clipId: clip.id,
      src: clip.src,
      el: video,
      disposed: false,
      isPlayPending: false,
      hasInitialSeek: false,
      lastHardSeekAt: 0,
      lastAppliedRate: 1,
      preseekedTo: null,
      pendingPausedSeek: null,
      pendingPausedFast: false,
      lastUsedAt: performance.now(),
      lastTransform: "translate3d(0px, 0px, 0)",
      lastOpacity: "0",
      lastFilter: "none",
      lastZIndex: "-1",
      lastVisibility: "hidden",
      lastWillChange: "auto",
      isVisible: false,
    };

    // When a paused scrub seek finishes, immediately flush the latest queued scrub target
    video.addEventListener("seeked", () => {
      if (entry.disposed) return;
      if (entry.pendingPausedSeek !== null && video.paused) {
        const nextTarget = entry.pendingPausedSeek;
        const useFast = entry.pendingPausedFast;
        entry.pendingPausedSeek = null;
        if (Math.abs(video.currentTime - nextTarget) > 0.025) {
          seekVideoElement(video, nextTarget, useFast);
        }
      }
    });

    // When metadata loads for a pre-warmed/cold clip, seek immediately to its entry point
    video.addEventListener("loadedmetadata", () => {
      if (entry.disposed) return;
      if (entry.preseekedTo !== null && !video.seeking) {
        const maxT =
          Number.isFinite(video.duration) && video.duration > 0
            ? Math.max(0, video.duration - 0.03)
            : entry.preseekedTo;
        const safe = Math.max(0, Math.min(maxT, entry.preseekedTo));
        if (Math.abs(video.currentTime - safe) > 0.04) {
          seekVideoElement(video, safe, false);
        }
        entry.hasInitialSeek = true;
      }
    });

    video.src = clip.src;
    this.container.appendChild(video);
    this.videoPool.set(clip.id, entry);
    return entry;
  }

  private releaseVideoEntry(clipId: string): void {
    const entry = this.videoPool.get(clipId);
    if (!entry) return;
    entry.disposed = true;
    sharedAudioEngine.detachVideoElement(entry.el);
    try {
      entry.el.pause();
      entry.el.removeAttribute("src");
      entry.el.removeAttribute("poster");
      entry.el.load();
      entry.el.remove();
    } catch {
      // ignore
    }
    this.videoPool.delete(clipId);
  }

  private getOrCreateImageEntry(clip: TimelineClip): ImageLayerEntry | null {
    if (!clip.src || !this.container) return null;
    const existing = this.imagePool.get(clip.id);
    if (existing && existing.src === clip.src) {
      if (existing.el.parentElement !== this.container) {
        this.container.appendChild(existing.el);
      }
      return existing;
    }

    if (existing) {
      existing.el.remove();
      this.imagePool.delete(clip.id);
    }

    const img = document.createElement("img");
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    img.draggable = false;
    img.alt = "";
    img.style.position = "absolute";
    img.style.inset = "0";
    img.style.width = "100%";
    img.style.height = "100%";
    img.style.objectFit = "contain";
    img.style.transformOrigin = "center center";
    img.style.pointerEvents = "none";
    img.style.willChange = "auto";
    img.style.visibility = "hidden";
    img.style.opacity = "0";
    img.style.zIndex = "-1";
    img.style.transform = "translate3d(0px, 0px, 0)";
    img.style.filter = "none";

    const entry: ImageLayerEntry = {
      clipId: clip.id,
      src: clip.src,
      el: img,
      loaded: false,
      lastTransform: "translate3d(0px, 0px, 0)",
      lastOpacity: "0",
      lastFilter: "none",
      lastZIndex: "-1",
      lastVisibility: "hidden",
      lastWillChange: "auto",
      isVisible: false,
    };
    img.onload = () => {
      entry.loaded = true;
    };
    img.src = clip.src;
    this.container.appendChild(img);
    this.imagePool.set(clip.id, entry);
    return entry;
  }

  private getOrCreateTextEntry(clip: TimelineClip): TextLayerEntry | null {
    if (!this.container) return null;
    const existing = this.textPool.get(clip.id);
    if (existing) {
      if (existing.outer.parentElement !== this.container) {
        this.container.appendChild(existing.outer);
      }
      return existing;
    }

    const outer = document.createElement("div");
    outer.style.position = "absolute";
    outer.style.left = "50%";
    outer.style.top = "50%";
    outer.style.width = "0px";
    outer.style.height = "0px";
    outer.style.overflow = "visible";
    outer.style.pointerEvents = "none";
    outer.style.willChange = "auto";
    outer.style.visibility = "hidden";
    outer.style.opacity = "0";
    outer.style.zIndex = "-1";

    const inner = document.createElement("div");
    inner.style.position = "absolute";
    inner.style.left = "0";
    inner.style.top = "0";
    inner.style.whiteSpace = "pre";
    inner.style.lineHeight = "1.24";
    inner.style.pointerEvents = "none";

    outer.appendChild(inner);
    this.container.appendChild(outer);

    const entry: TextLayerEntry = {
      clipId: clip.id,
      outer,
      inner,
      lastTransform: "",
      lastOpacity: "0",
      lastZIndex: "-1",
      lastVisibility: "hidden",
      lastWillChange: "auto",
      lastStyleSig: "",
      lastText: "",
      isVisible: false,
    };
    this.textPool.set(clip.id, entry);
    return entry;
  }

  private hideVideoEntry(entry: VideoLayerEntry, keepPromoted = false): void {
    if (entry.isVisible || entry.lastOpacity !== "0") {
      entry.el.style.opacity = "0";
      entry.lastOpacity = "0";
      entry.isVisible = false;
    }
    if (entry.lastZIndex !== "-1") {
      entry.el.style.zIndex = "-1";
      entry.lastZIndex = "-1";
    }
    const targetVis = keepPromoted ? "visible" : "hidden";
    if (entry.lastVisibility !== targetVis) {
      entry.el.style.visibility = targetVis;
      entry.lastVisibility = targetVis;
    }
    const targetWC = keepPromoted ? "transform, opacity" : "auto";
    if (entry.lastWillChange !== targetWC) {
      entry.el.style.willChange = targetWC;
      entry.lastWillChange = targetWC;
    }
  }

  private hideImageEntry(entry: ImageLayerEntry): void {
    if (entry.isVisible || entry.lastOpacity !== "0") {
      entry.el.style.opacity = "0";
      entry.lastOpacity = "0";
      entry.isVisible = false;
    }
    if (entry.lastZIndex !== "-1") {
      entry.el.style.zIndex = "-1";
      entry.lastZIndex = "-1";
    }
    if (entry.lastVisibility !== "hidden") {
      entry.el.style.visibility = "hidden";
      entry.lastVisibility = "hidden";
    }
    if (entry.lastWillChange !== "auto") {
      entry.el.style.willChange = "auto";
      entry.lastWillChange = "auto";
    }
  }

  private hideTextEntry(entry: TextLayerEntry): void {
    if (entry.isVisible || entry.lastOpacity !== "0") {
      entry.outer.style.opacity = "0";
      entry.lastOpacity = "0";
      entry.isVisible = false;
    }
    if (entry.lastZIndex !== "-1") {
      entry.outer.style.zIndex = "-1";
      entry.lastZIndex = "-1";
    }
    if (entry.lastVisibility !== "hidden") {
      entry.outer.style.visibility = "hidden";
      entry.lastVisibility = "hidden";
    }
    if (entry.lastWillChange !== "auto") {
      entry.outer.style.willChange = "auto";
      entry.lastWillChange = "auto";
    }
  }

  /**
   * Synchronizes all visible & lookahead media layers on the GPU stage for `playhead`.
   */
  public sync(
    tracks: Track[],
    project: ProjectSettings,
    playhead: number,
    isPlaying: boolean,
    options?: StageSyncOptions
  ): StageSyncResult {
    const activeVideoElements = this.scratchActiveVideoElements;
    activeVideoElements.clear();

    if (!this.container) {
      return {
        hasBufferingVideo: false,
        activeVideoCount: 0,
        masterVideoClockPos: null,
        masterVideoClipId: null,
        activeVideoElements,
      };
    }

    const now = performance.now();
    const quality = options?.quality ?? 1;
    const renderScale = Math.max(0.25, Math.min(1, options?.renderScale ?? 1));
    const globalRate = options?.playbackRate ?? 1;
    const isReverseShuttle = isPlaying && globalRate < 0;
    const bypassEffects = options?.bypassEffects ?? false;
    const isScrubbing = options?.isScrubbing ?? false;
    const forceSeek = options?.forceSeek ?? false;
    const maxVideoPool = quality <= 0.25 ? 4 : quality <= 0.5 ? 6 : 8;

    const bgColor = project.backgroundColor || "#000000";
    if (this.lastBgColor !== bgColor) {
      this.container.style.backgroundColor = bgColor;
      this.lastBgColor = bgColor;
    }

    const existingVideoIds = this.scratchExistingVideoIds;
    const activeVideoIds = this.scratchActiveVideoIds;
    const keepVideoIds = this.scratchKeepVideoIds;
    const existingImageIds = this.scratchExistingImageIds;
    const activeImageIds = this.scratchActiveImageIds;
    const existingTextIds = this.scratchExistingTextIds;
    const activeTextIds = this.scratchActiveTextIds;
    const upcomingVideoClips = this.scratchUpcomingVideos;
    const upcomingImageClips = this.scratchUpcomingImages;

    existingVideoIds.clear();
    activeVideoIds.clear();
    keepVideoIds.clear();
    existingImageIds.clear();
    activeImageIds.clear();
    existingTextIds.clear();
    activeTextIds.clear();
    upcomingVideoClips.length = 0;
    upcomingImageClips.length = 0;

    let hasBufferingVideo = false;
    let activeVideoCount = 0;
    let masterVideoClockPos: number | null = null;
    let masterVideoClipId: string | null = null;
    let layerOrder = 10;

    // Iterate tracks bottom-to-top (UI puts V2 above V1 -> reverse order gives V1 lower z-index)
    for (let ti = tracks.length - 1; ti >= 0; ti--) {
      const track = tracks[ti];
      if (track.type !== "video") continue;

      let nextUpcomingOnTrack: TimelineClip | null = null;
      const items = track.items;

      for (let ci = 0; ci < items.length; ci++) {
        const clip = items[ci];
        if (clip.kind === "video") existingVideoIds.add(clip.id);
        else if (clip.kind === "image") existingImageIds.add(clip.id);
        else if (clip.kind === "text") existingTextIds.add(clip.id);

        if (track.isHidden) continue;

        const clipEnd = clip.start + clip.duration;
        const isActive = playhead >= clip.start && playhead < clipEnd;
        const isInAheadWindow =
          !isScrubbing &&
          !isReverseShuttle &&
          clip.start >= playhead &&
          clip.start <= playhead + PRELOAD_AHEAD_SEC;
        const isRecentlyPlayed =
          clipEnd <= playhead && clipEnd >= playhead - KEEP_BEHIND_SEC;

        if (clip.kind === "video" && (isActive || isInAheadWindow || isRecentlyPlayed)) {
          keepVideoIds.add(clip.id);
        }

        if (!isActive) {
          if (!isScrubbing && !isReverseShuttle) {
            if (clip.kind === "video") {
              if (isInAheadWindow) {
                upcomingVideoClips.push(clip);
              } else if (
                isPlaying &&
                clip.start > playhead &&
                clip.start <= playhead + NEXT_CLIP_MAX_AHEAD_SEC &&
                (!nextUpcomingOnTrack || clip.start < nextUpcomingOnTrack.start)
              ) {
                nextUpcomingOnTrack = clip;
              }
            } else if (clip.kind === "image" && isInAheadWindow) {
              upcomingImageClips.push(clip);
            }
          }
          continue;
        }

        const localTime = playhead - clip.start;
        const fade = computeFadeAlpha(
          localTime,
          clip.duration,
          clip.transition.fadeIn,
          clip.transition.fadeOut
        );
        const opacityNum = Math.max(0, Math.min(1, (clip.transform.opacity / 100) * fade));
        const zStr = String(layerOrder++);

        if (clip.kind === "video") {
          activeVideoIds.add(clip.id);
          activeVideoCount++;
          const entry = this.getOrCreateVideoEntry(clip);
          if (!entry) continue;

          const video = entry.el;
          activeVideoElements.set(clip.id, video);

          const rawSourceTime = clip.trimIn + localTime * clip.speed;
          const targetSourceTime = clampSourceTime(video, clip, rawSourceTime);
          const effectiveRate = Math.max(0.25, Math.min(4, clip.speed * Math.abs(globalRate)));

          if (isPlaying && !isReverseShuttle) {
            entry.pendingPausedSeek = null;
            const isMasterCandidate = masterVideoClipId === null;
            if (isMasterCandidate) {
              masterVideoClipId = clip.id;
            }

            // ONLY update playbackRate when user clip speed or J/K/L shuttle rate changed.
            // NEVER micro-nudge playbackRate per frame — in macOS WKWebView/AVFoundation,
            // changing playbackRate flushes the CoreAudio/AVPlayer pipeline and causes severe stutter!
            if (Math.abs(entry.lastAppliedRate - effectiveRate) > 0.005) {
              video.playbackRate = effectiveRate;
              entry.lastAppliedRate = effectiveRate;
            }

            if (video.readyState < 2) {
              if (isMasterCandidate) {
                hasBufferingVideo = true;
              }
              entry.preseekedTo = targetSourceTime;
              if (video.readyState >= 1 && !video.seeking && !entry.hasInitialSeek) {
                if (Math.abs(video.currentTime - targetSourceTime) > 0.05) {
                  seekVideoElement(video, targetSourceTime, false);
                }
                entry.hasInitialSeek = true;
              }
            } else if (video.seeking) {
              if (isMasterCandidate) {
                hasBufferingVideo = true;
              }
            } else {
              const absDrift = Math.abs(video.currentTime - targetSourceTime);
              let didHardSeek = false;

              if (isMasterCandidate) {
                // Master video owns the hardware playback clock during steady playback:
                // only seek on explicit user jump/loop (`forceSeek`), initial entry, or >1s edit jump.
                if (
                  forceSeek ||
                  (!entry.hasInitialSeek && absDrift > 0.05) ||
                  (absDrift > 1.0 && now - entry.lastHardSeekAt > SECONDARY_HARD_SEEK_COOLDOWN_MS)
                ) {
                  seekVideoElement(video, targetSourceTime, false);
                  entry.lastHardSeekAt = now;
                  entry.hasInitialSeek = true;
                  didHardSeek = true;
                } else if (!video.paused && video.readyState >= 2) {
                  const mediaTimelinePos =
                    clip.start + (video.currentTime - clip.trimIn) / Math.max(0.05, clip.speed);
                  masterVideoClockPos = Math.max(
                    clip.start,
                    Math.min(clip.start + clip.duration, mediaTimelinePos)
                  );
                }
              } else {
                // Secondary stacked video layers follow the master clock with wide hysteresis
                // and zero playbackRate thrashing so they never enter hard-seek stutter loops.
                if (
                  forceSeek ||
                  (!entry.hasInitialSeek && absDrift > 0.05) ||
                  (absDrift > SECONDARY_DRIFT_THRESHOLD_SEC &&
                    now - entry.lastHardSeekAt > SECONDARY_HARD_SEEK_COOLDOWN_MS)
                ) {
                  seekVideoElement(video, targetSourceTime, false);
                  entry.lastHardSeekAt = now;
                  entry.hasInitialSeek = true;
                  didHardSeek = true;
                }
              }

              entry.hasInitialSeek = true;

              // Never call play() while a hard seek is still in flight
              if (!didHardSeek && video.paused && !entry.isPlayPending) {
                entry.isPlayPending = true;
                video
                  .play()
                  .catch(() => {})
                  .finally(() => {
                    entry.isPlayPending = false;
                  });
              }
            }
          } else {
            // Paused, Scrubbing, or Reverse Shuttle (J key)
            if (!video.paused) {
              video.pause();
            }
            if (Math.abs(entry.lastAppliedRate - effectiveRate) > 0.005) {
              video.playbackRate = effectiveRate;
              entry.lastAppliedRate = effectiveRate;
            }

            const useFast = isScrubbing || isReverseShuttle;
            if (video.readyState >= 1) {
              const drift = Math.abs(video.currentTime - targetSourceTime);
              if (drift > 0.025 || forceSeek) {
                if (video.seeking) {
                  // Coalesce while a seek is already in flight — flushed on `seeked`
                  entry.pendingPausedSeek = targetSourceTime;
                  entry.pendingPausedFast = useFast;
                } else {
                  entry.pendingPausedSeek = null;
                  seekVideoElement(video, targetSourceTime, useFast);
                }
              }
              entry.hasInitialSeek = true;
            } else {
              entry.preseekedTo = targetSourceTime;
            }
          }

          // Dirty-checked GPU style updates
          const tf = buildVisualTransform(clip, renderScale);
          if (entry.lastTransform !== tf) {
            video.style.transform = tf;
            entry.lastTransform = tf;
          }
          const flt = buildCssFilter(clip.colorGrade, quality, renderScale, bypassEffects);
          if (entry.lastFilter !== flt) {
            video.style.filter = flt;
            entry.lastFilter = flt;
          }
          const visible = opacityNum > 0.001;
          const opStr = visible ? opacityNum.toFixed(3) : "0";
          if (entry.lastOpacity !== opStr) {
            video.style.opacity = opStr;
            entry.lastOpacity = opStr;
          }
          if (entry.lastZIndex !== zStr) {
            video.style.zIndex = zStr;
            entry.lastZIndex = zStr;
          }
          const targetVis = visible ? "visible" : "hidden";
          if (entry.lastVisibility !== targetVis) {
            video.style.visibility = targetVis;
            entry.lastVisibility = targetVis;
          }
          // Let WebKit/CoreAnimation composite <video> directly as a native AVPlayerLayer
          // without forcing an extra CSS will-change raster backing store
          if (entry.lastWillChange !== "auto") {
            video.style.willChange = "auto";
            entry.lastWillChange = "auto";
          }
          entry.isVisible = visible;
        } else if (clip.kind === "image") {
          activeImageIds.add(clip.id);
          const entry = this.getOrCreateImageEntry(clip);
          if (!entry) continue;

          const tf = buildVisualTransform(clip, renderScale);
          if (entry.lastTransform !== tf) {
            entry.el.style.transform = tf;
            entry.lastTransform = tf;
          }
          const flt = buildCssFilter(clip.colorGrade, quality, renderScale, bypassEffects);
          if (entry.lastFilter !== flt) {
            entry.el.style.filter = flt;
            entry.lastFilter = flt;
          }
          const visible = opacityNum > 0.001;
          const opStr = visible ? opacityNum.toFixed(3) : "0";
          if (entry.lastOpacity !== opStr) {
            entry.el.style.opacity = opStr;
            entry.lastOpacity = opStr;
          }
          if (entry.lastZIndex !== zStr) {
            entry.el.style.zIndex = zStr;
            entry.lastZIndex = zStr;
          }
          const targetVis = visible ? "visible" : "hidden";
          if (entry.lastVisibility !== targetVis) {
            entry.el.style.visibility = targetVis;
            entry.lastVisibility = targetVis;
          }
          const targetWC = visible ? "transform, opacity" : "auto";
          if (entry.lastWillChange !== targetWC) {
            entry.el.style.willChange = targetWC;
            entry.lastWillChange = targetWC;
          }
          entry.isVisible = visible;
        } else if (clip.kind === "text" && clip.textStyle) {
          activeTextIds.add(clip.id);
          const entry = this.getOrCreateTextEntry(clip);
          if (!entry) continue;

          const style = clip.textStyle;
          const { x, y, scale, rotation, flipH, flipV } = clip.transform;
          const tx = Math.round(x * renderScale * 100) / 100;
          const ty = Math.round(y * renderScale * 100) / 100;
          const sx = (scale / 100) * (flipH ? -1 : 1);
          const sy = (scale / 100) * (flipV ? -1 : 1);
          const outerTf = `translate3d(${tx}px, ${ty}px, 0) rotate(${rotation}deg) scale(${sx}, ${sy})`;
          if (entry.lastTransform !== outerTf) {
            entry.outer.style.transform = outerTf;
            entry.lastTransform = outerTf;
          }

          const visible = opacityNum > 0.001 && style.text.trim().length > 0;
          const opStr = visible ? opacityNum.toFixed(3) : "0";
          if (entry.lastOpacity !== opStr) {
            entry.outer.style.opacity = opStr;
            entry.lastOpacity = opStr;
          }
          if (entry.lastZIndex !== zStr) {
            entry.outer.style.zIndex = zStr;
            entry.lastZIndex = zStr;
          }
          const targetVis = visible ? "visible" : "hidden";
          if (entry.lastVisibility !== targetVis) {
            entry.outer.style.visibility = targetVis;
            entry.lastVisibility = targetVis;
          }
          const targetWC = visible ? "transform, opacity" : "auto";
          if (entry.lastWillChange !== targetWC) {
            entry.outer.style.willChange = targetWC;
            entry.lastWillChange = targetWC;
          }
          entry.isVisible = visible;

          if (entry.lastText !== style.text) {
            entry.inner.textContent = style.text;
            entry.lastText = style.text;
          }

          const useShadow = style.shadow && quality > 0.25;
          const scaledFontSize = style.fontSize * renderScale;
          const styleSig = `${style.fontFamily}|${scaledFontSize.toFixed(2)}|${style.fontWeight}|${style.color}|${style.backgroundColor}|${style.backgroundOpacity}|${style.align}|${useShadow}`;
          if (entry.lastStyleSig !== styleSig) {
            entry.lastStyleSig = styleSig;
            const inner = entry.inner;
            inner.style.fontFamily = style.fontFamily;
            inner.style.fontSize = `${scaledFontSize}px`;
            inner.style.fontWeight = style.fontWeight;
            inner.style.color = style.color;
            inner.style.textAlign = style.align;

            const anchorX =
              style.align === "left" ? "0%" : style.align === "right" ? "-100%" : "-50%";
            inner.style.transform = `translate(${anchorX}, -50%)`;

            if (style.backgroundOpacity > 0) {
              const padX = scaledFontSize * 0.45;
              const padY = scaledFontSize * 0.25;
              inner.style.padding = `${padY}px ${padX}px`;
              inner.style.borderRadius = `${Math.min(24 * renderScale, scaledFontSize * 0.25)}px`;
              inner.style.backgroundColor = hexToRgba(
                style.backgroundColor,
                style.backgroundOpacity
              );
            } else {
              inner.style.padding = "0px";
              inner.style.borderRadius = "0px";
              inner.style.backgroundColor = "transparent";
            }

            if (useShadow) {
              const blurPx = Math.max(2, scaledFontSize * 0.14);
              const offY = Math.max(1, scaledFontSize * 0.05);
              inner.style.textShadow = `0px ${offY}px ${blurPx}px rgba(0, 0, 0, 0.72)`;
            } else {
              inner.style.textShadow = "none";
            }
          }
        }
      }

      // Include the single closest next clip on this track during playback so cuts are 0ms
      if (nextUpcomingOnTrack) {
        keepVideoIds.add(nextUpcomingOnTrack.id);
        upcomingVideoClips.push(nextUpcomingOnTrack);
      }
    }

    // Pre-warm upcoming video clips (closest first, capped tightly to avoid VideoToolbox exhaustion)
    if (!isScrubbing && !isReverseShuttle && upcomingVideoClips.length > 0) {
      if (upcomingVideoClips.length > 1) {
        upcomingVideoClips.sort((a, b) => a.start - b.start);
      }
      const prewarmBudget = Math.max(maxVideoPool, activeVideoCount + 2);
      let prewarmed = 0;
      for (let i = 0; i < upcomingVideoClips.length; i++) {
        const clip = upcomingVideoClips[i];
        if (prewarmed >= 3) break;
        if (this.videoPool.size >= prewarmBudget && !this.videoPool.has(clip.id)) {
          break;
        }
        const entry = this.getOrCreateVideoEntry(clip);
        if (!entry) continue;
        prewarmed++;

        // Keep pre-warmed videos cleanly hidden with will-change: auto (zero CALayer churn)
        this.hideVideoEntry(entry, false);
        activeVideoElements.set(clip.id, entry.el);

        const video = entry.el;
        if (!video.paused) video.pause();

        const targetTrim = clampSourceTime(video, clip, clip.trimIn);
        entry.preseekedTo = targetTrim;
        if (
          video.readyState >= 1 &&
          !video.seeking &&
          Math.abs(video.currentTime - targetTrim) > 0.05
        ) {
          seekVideoElement(video, targetTrim, false);
          entry.hasInitialSeek = true;
        }
      }
    }

    // Pre-warm upcoming image clips so image cuts don't decode lazily on transition frame
    if (!isScrubbing && upcomingImageClips.length > 0) {
      for (let i = 0; i < upcomingImageClips.length; i++) {
        const entry = this.getOrCreateImageEntry(upcomingImageClips[i]);
        if (entry) this.hideImageEntry(entry);
      }
    }

    // Hide & pause inactive videos, evict deleted or distant clips
    for (const [id, entry] of this.videoPool.entries()) {
      if (!existingVideoIds.has(id) || (!activeVideoIds.has(id) && !keepVideoIds.has(id))) {
        this.releaseVideoEntry(id);
      } else if (!activeVideoIds.has(id)) {
        if (!entry.el.paused) {
          entry.el.pause();
        }
        // Keep GPU layer hidden unless already promoted above as imminent upcoming
        if (!activeVideoElements.has(id)) {
          this.hideVideoEntry(entry, false);
        }
      }
    }

    // Hard LRU cap on inactive video decoders
    if (this.videoPool.size > maxVideoPool) {
      const inactive = this.scratchInactiveEvict;
      inactive.length = 0;
      for (const pair of this.videoPool.entries()) {
        if (!activeVideoIds.has(pair[0])) {
          inactive.push(pair);
        }
      }
      inactive.sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt);
      let excess = this.videoPool.size - maxVideoPool;
      for (let i = 0; i < inactive.length && excess > 0; i++) {
        this.releaseVideoEntry(inactive[i][0]);
        excess--;
      }
      inactive.length = 0;
    }

    // Hide inactive images & evict removed ones
    for (const [id, entry] of this.imagePool.entries()) {
      if (!existingImageIds.has(id)) {
        entry.el.remove();
        this.imagePool.delete(id);
      } else if (!activeImageIds.has(id)) {
        this.hideImageEntry(entry);
      }
    }

    // Hide inactive text layers & evict removed ones
    for (const [id, entry] of this.textPool.entries()) {
      if (!existingTextIds.has(id)) {
        entry.outer.remove();
        this.textPool.delete(id);
      } else if (!activeTextIds.has(id)) {
        this.hideTextEntry(entry);
      }
    }

    return {
      hasBufferingVideo,
      activeVideoCount,
      masterVideoClockPos,
      masterVideoClipId,
      activeVideoElements,
    };
  }

  /**
   * Captures a full-resolution PNG data URL directly from the currently loaded
   * stage media elements without opening any extra decoders.
   */
  public captureSnapshot(
    tracks: Track[],
    project: ProjectSettings,
    playhead: number,
    bypassEffects = false
  ): string | null {
    const canvas = document.createElement("canvas");
    canvas.width = project.width;
    canvas.height = project.height;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return null;

    ctx.fillStyle = project.backgroundColor || "#000000";
    ctx.fillRect(0, 0, project.width, project.height);

    for (let ti = tracks.length - 1; ti >= 0; ti--) {
      const track = tracks[ti];
      if (track.type !== "video" || track.isHidden) continue;
      for (const clip of track.items) {
        if (playhead < clip.start || playhead >= clip.start + clip.duration) continue;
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
          const entry = this.videoPool.get(clip.id);
          if (entry && entry.el.readyState >= 2 && entry.el.videoWidth > 0) {
            this.drawSnapshotVisual(
              ctx,
              project.width,
              project.height,
              entry.el,
              entry.el.videoWidth,
              entry.el.videoHeight,
              clip,
              opacity,
              bypassEffects
            );
          }
        } else if (clip.kind === "image") {
          const entry = this.imagePool.get(clip.id);
          if (entry && entry.el.complete && entry.el.naturalWidth > 0) {
            this.drawSnapshotVisual(
              ctx,
              project.width,
              project.height,
              entry.el,
              entry.el.naturalWidth,
              entry.el.naturalHeight,
              clip,
              opacity,
              bypassEffects
            );
          }
        } else if (clip.kind === "text" && clip.textStyle && clip.textStyle.text.trim()) {
          this.drawSnapshotText(ctx, project.width, project.height, clip, opacity);
        }
      }
    }

    return canvas.toDataURL("image/png");
  }

  private drawSnapshotVisual(
    ctx: CanvasRenderingContext2D,
    canvasW: number,
    canvasH: number,
    source: HTMLVideoElement | HTMLImageElement,
    srcW: number,
    srcH: number,
    clip: TimelineClip,
    opacity: number,
    bypassEffects: boolean
  ): void {
    const srcRatio = srcW / srcH;
    const dstRatio = canvasW / canvasH;
    const drawW = srcRatio > dstRatio ? canvasW : canvasH * srcRatio;
    const drawH = srcRatio > dstRatio ? canvasW / srcRatio : canvasH;
    const { x, y, scale, rotation, flipH, flipV } = clip.transform;
    const scaleFactor = scale / 100;

    ctx.save();
    ctx.globalAlpha = opacity;
    const flt = buildCssFilter(clip.colorGrade, 1, 1, bypassEffects);
    if (flt !== "none") ctx.filter = flt;
    ctx.translate(canvasW / 2 + x, canvasH / 2 + y);
    if (rotation !== 0) ctx.rotate((rotation * Math.PI) / 180);
    ctx.scale(scaleFactor * (flipH ? -1 : 1), scaleFactor * (flipV ? -1 : 1));
    ctx.drawImage(source, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();
  }

  private drawSnapshotText(
    ctx: CanvasRenderingContext2D,
    canvasW: number,
    canvasH: number,
    clip: TimelineClip,
    opacity: number
  ): void {
    const style = clip.textStyle;
    if (!style) return;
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
      ctx.fillText(line, 0, -totalH / 2 + lineHeight * (i + 0.5));
    });
    ctx.restore();
  }

  public pauseAll(): void {
    for (const entry of this.videoPool.values()) {
      if (!entry.el.paused) {
        entry.el.pause();
      }
    }
  }

  public dispose(): void {
    for (const id of Array.from(this.videoPool.keys())) {
      this.releaseVideoEntry(id);
    }
    for (const entry of this.imagePool.values()) {
      entry.el.remove();
    }
    for (const entry of this.textPool.values()) {
      entry.outer.remove();
    }
    this.imagePool.clear();
    this.textPool.clear();
    this.container = null;
  }
}

export const sharedStageEngine = new KromaStageEngine();
