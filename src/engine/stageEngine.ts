import { ClipColorGrade, ProjectSettings, TimelineClip, Track } from "../types/editor";
import { sharedAudioEngine } from "./audioEngine";
import {
  CompositorLayer,
  KromaWebGLCompositor,
} from "./webglCompositor";

export interface StageSyncOptions {
  /** Preview quality hint: 1 = Full, 0.5 = Balanced, 0.25 = Ultra-light (controls blur & decoder pool) */
  quality?: number;
  /** Virtual stage resolution multiplier (0.25..1) so GPU textures & filters rasterize fewer pixels */
  renderScale?: number;
  /** Global transport shuttle multiplier (e.g. -4, -2, -1, 1, 2, 4) */
  playbackRate?: number;
  /** Skip GPU color/blur shader effects for maximum throughput */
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
  /** True when the GPU compositor actually executed a draw pass on this tick */
  renderedFrame?: boolean;
}

interface VideoFrameMetadata {
  presentationTime: number;
  expectedDisplayTime: number;
  width: number;
  height: number;
  mediaTime: number;
  presentedFrames: number;
}

type VideoFrameCallback = (now: number, metadata: VideoFrameMetadata) => void;

type HTMLVideoElementWithRvfc = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: VideoFrameCallback) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

interface VideoDecoderSlot {
  /** Stable slot ID used as the WebGL texture pool key */
  slotId: string;
  src: string;
  el: HTMLVideoElementWithRvfc;
  assignedClipId: string | null;
  assignedTrackId: string | null;
  disposed: boolean;
  isPlayPending: boolean;
  hasInitialSeek: boolean;
  lastHardSeekAt: number;
  lastAppliedRate: number;
  preseekedTo: number | null;
  pendingPausedSeek: number | null;
  pendingPausedFast: boolean;
  lastUsedAt: number;
  // Dirty-frame tracking
  hasRvfc: boolean;
  rvfcHandle: number | null;
  frameCounter: number;
  lastUploadedFrameCounter: number;
  lastUploadedMediaTime: number;
}

interface ImagePoolEntry {
  src: string;
  slotKey: string;
  el: HTMLImageElement;
  loaded: boolean;
  dirty: boolean;
  lastUsedAt: number;
}

interface ActiveTrackRange {
  src: string;
  endTimeline: number;
  endSource: number;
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

function buildSnapshotCssFilter(
  g: ClipColorGrade,
  bypassEffects: boolean
): string {
  if (bypassEffects) return "none";
  const hasBrightness = g.brightness !== 100;
  const hasContrast = g.contrast !== 100;
  const hasSaturate = g.saturate !== 100;
  const hasHue = g.hue !== 0;
  const hasBlur = g.blur > 0;
  if (!hasBrightness && !hasContrast && !hasSaturate && !hasHue && !hasBlur) {
    return "none";
  }
  const parts: string[] = [];
  if (hasBrightness) parts.push(`brightness(${g.brightness}%)`);
  if (hasContrast) parts.push(`contrast(${g.contrast}%)`);
  if (hasSaturate) parts.push(`saturate(${g.saturate}%)`);
  if (hasHue) parts.push(`hue-rotate(${g.hue}deg)`);
  if (hasBlur) parts.push(`blur(${g.blur.toFixed(2)}px)`);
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
 * Single-Canvas WebGL2 GPU Preview Stage Engine with `src`-keyed Media Decoder Pool.
 *
 * - Composites all video, image, and cached text layers onto a single WebGL2 `<canvas>`
 *   (with automatic Canvas2D fallback), eliminating stacked DOM compositor layers and CSS filter overhead.
 * - Pools `<video>` decoders by media `src` rather than `clip.id` so split clips of the same
 *   source file seamlessly reuse the warm playing decoder across cuts with zero seek/setup stutter.
 * - Tracks decoded video frames via `requestVideoFrameCallback` + scene signature hashing to
 *   skip redundant GPU redraws on static or paused frames.
 */
export class KromaStageEngine {
  private container: HTMLDivElement | null = null;
  private decoderHost: HTMLDivElement | null = null;
  private compositor: KromaWebGLCompositor | null = null;

  private nextSlotSeq = 1;
  private videoSlots = new Map<string, VideoDecoderSlot>();
  private imagePool = new Map<string, ImagePoolEntry>();

  private lastRenderedSceneSig = "";
  private forceRedraw = true;
  private onFrameReadyCb: (() => void) | null = null;

  // Pre-allocated scratch collections reused across every rAF tick (zero GC churn)
  private scratchExistingVideoSrcs = new Set<string>();
  private scratchKeepVideoSrcs = new Set<string>();
  private scratchExistingImageSrcs = new Set<string>();
  private scratchExistingTextIds = new Set<string>();
  private scratchClaimedSlotIds = new Set<string>();
  private scratchUpcomingVideos: TimelineClip[] = [];
  private scratchUpcomingImages: TimelineClip[] = [];
  private scratchActiveVideoElements = new Map<string, HTMLVideoElement>();
  private scratchLayers: CompositorLayer[] = [];
  private scratchUploadedSlots: VideoDecoderSlot[] = [];
  private scratchUploadedImages: ImagePoolEntry[] = [];
  private scratchActiveByTrack = new Map<string, ActiveTrackRange>();
  private scratchInactiveEvict: VideoDecoderSlot[] = [];

  private ensureCompositor(): KromaWebGLCompositor {
    if (!this.compositor) {
      this.compositor = new KromaWebGLCompositor(() => {
        this.forceRedraw = true;
        this.lastRenderedSceneSig = "";
        this.onFrameReadyCb?.();
      });
    }
    return this.compositor;
  }

  private ensureDecoderHost(): HTMLDivElement {
    if (!this.decoderHost) {
      const host = document.createElement("div");
      host.style.position = "absolute";
      host.style.left = "0";
      host.style.top = "0";
      host.style.width = "1px";
      host.style.height = "1px";
      host.style.opacity = "0";
      host.style.pointerEvents = "none";
      host.style.overflow = "hidden";
      host.style.zIndex = "-1";
      host.setAttribute("aria-hidden", "true");
      this.decoderHost = host;
    }
    return this.decoderHost;
  }

  public setOnFrameReady(cb: (() => void) | null): void {
    this.onFrameReadyCb = cb;
  }

  public attachContainer(container: HTMLDivElement): void {
    if (this.container === container) return;
    this.container = container;
    this.forceRedraw = true;
    this.lastRenderedSceneSig = "";

    const host = this.ensureDecoderHost();
    if (host.parentElement !== container) {
      container.appendChild(host);
    }

    const comp = this.ensureCompositor();
    if (comp.canvas.parentElement !== container) {
      container.appendChild(comp.canvas);
    }

    // Ensure any warm pooled <video> elements stay mounted inside the hidden decoder host
    for (const slot of this.videoSlots.values()) {
      if (slot.el.parentElement !== host) {
        host.appendChild(slot.el);
      }
    }
  }

  public detachContainer(container: HTMLDivElement): void {
    if (this.container !== container) return;
    this.pauseAll();
    this.container = null;
  }

  private registerRvfc(slot: VideoDecoderSlot): void {
    const video = slot.el;
    if (typeof video.requestVideoFrameCallback !== "function") {
      slot.hasRvfc = false;
      return;
    }
    slot.hasRvfc = true;
    const onFrame: VideoFrameCallback = () => {
      if (slot.disposed) return;
      slot.frameCounter++;
      if (video.paused) {
        this.onFrameReadyCb?.();
      }
      if (typeof video.requestVideoFrameCallback === "function") {
        slot.rvfcHandle = video.requestVideoFrameCallback(onFrame);
      }
    };
    slot.rvfcHandle = video.requestVideoFrameCallback(onFrame);
  }

  private createVideoSlot(src: string, clipId: string | null, trackId: string | null): VideoDecoderSlot | null {
    if (!src || !this.container) return null;
    const host = this.ensureDecoderHost();

    const video = document.createElement("video") as HTMLVideoElementWithRvfc;
    video.crossOrigin = "anonymous";
    video.muted = true; // Unmuted & routed automatically by KromaAudioEngine when paired
    video.playsInline = true;
    video.preload = "auto";
    video.disableRemotePlayback = true;
    setVideoPreservesPitch(video);

    // Keep 1x1 hidden in DOM so WebKit/AVFoundation & WebView2 keep hardware decoding alive
    video.style.position = "absolute";
    video.style.left = "0";
    video.style.top = "0";
    video.style.width = "1px";
    video.style.height = "1px";
    video.style.opacity = "0";
    video.style.pointerEvents = "none";

    const slotId = `vslot_${this.nextSlotSeq++}`;
    const slot: VideoDecoderSlot = {
      slotId,
      src,
      el: video,
      assignedClipId: clipId,
      assignedTrackId: trackId,
      disposed: false,
      isPlayPending: false,
      hasInitialSeek: false,
      lastHardSeekAt: 0,
      lastAppliedRate: 1,
      preseekedTo: null,
      pendingPausedSeek: null,
      pendingPausedFast: false,
      lastUsedAt: performance.now(),
      hasRvfc: false,
      rvfcHandle: null,
      frameCounter: 0,
      lastUploadedFrameCounter: -1,
      lastUploadedMediaTime: -1,
    };

    const markDecodedFrameReady = () => {
      if (slot.disposed) return;
      slot.frameCounter++;
      if (video.paused) {
        this.onFrameReadyCb?.();
      }
    };

    video.addEventListener("seeked", () => {
      if (slot.disposed) return;
      slot.frameCounter++;
      if (slot.pendingPausedSeek !== null && video.paused) {
        const nextTarget = slot.pendingPausedSeek;
        const useFast = slot.pendingPausedFast;
        slot.pendingPausedSeek = null;
        if (Math.abs(video.currentTime - nextTarget) > 0.025) {
          seekVideoElement(video, nextTarget, useFast);
          return;
        }
      }
      if (video.paused) {
        this.onFrameReadyCb?.();
      }
    });

    video.addEventListener("loadeddata", markDecodedFrameReady);
    video.addEventListener("canplay", markDecodedFrameReady);

    video.addEventListener("loadedmetadata", () => {
      if (slot.disposed) return;
      if (slot.preseekedTo !== null && !video.seeking) {
        const maxT =
          Number.isFinite(video.duration) && video.duration > 0
            ? Math.max(0, video.duration - 0.03)
            : slot.preseekedTo;
        const safe = Math.max(0, Math.min(maxT, slot.preseekedTo));
        if (Math.abs(video.currentTime - safe) > 0.04) {
          seekVideoElement(video, safe, false);
        }
        slot.hasInitialSeek = true;
      }
    });

    video.src = src;
    host.appendChild(video);
    this.registerRvfc(slot);
    this.videoSlots.set(slotId, slot);
    return slot;
  }

  /**
   * Acquires a warm `<video>` decoder slot by `src` (reusing an unclaimed slot
   * across split cuts of the same file) or allocates a new slot when the same
   * `src` is simultaneously active on multiple tracks.
   */
  private acquireVideoSlot(
    clip: TimelineClip,
    targetSourceTime: number,
    claimedSlotIds: Set<string>,
    now: number
  ): VideoDecoderSlot | null {
    if (!clip.src || !this.container) return null;

    // 1. Exact clip match already assigned to an unclaimed slot
    for (const slot of this.videoSlots.values()) {
      if (
        !claimedSlotIds.has(slot.slotId) &&
        slot.src === clip.src &&
        slot.assignedClipId === clip.id
      ) {
        claimedSlotIds.add(slot.slotId);
        slot.lastUsedAt = now;
        slot.assignedTrackId = clip.trackId;
        return slot;
      }
    }

    // 2. Unclaimed warm slot with matching `src` (prefer same track + closest media time)
    let bestSlot: VideoDecoderSlot | null = null;
    let bestScore = Number.POSITIVE_INFINITY;

    for (const slot of this.videoSlots.values()) {
      if (claimedSlotIds.has(slot.slotId) || slot.src !== clip.src) continue;
      const timeDiff = Math.abs(slot.el.currentTime - targetSourceTime);
      const trackPenalty = slot.assignedTrackId === clip.trackId ? 0 : 1000;
      const playingBonus = !slot.el.paused && timeDiff < 0.2 ? -500 : 0;
      const score = trackPenalty + playingBonus + timeDiff;
      if (score < bestScore) {
        bestScore = score;
        bestSlot = slot;
      }
    }

    if (bestSlot) {
      claimedSlotIds.add(bestSlot.slotId);
      bestSlot.lastUsedAt = now;
      bestSlot.assignedClipId = clip.id;
      bestSlot.assignedTrackId = clip.trackId;
      // If media time is already aligned (contiguous split cut!), keep warm without forcing a seek
      const timeDiff = Math.abs(bestSlot.el.currentTime - targetSourceTime);
      bestSlot.hasInitialSeek = bestSlot.el.readyState >= 1 && timeDiff <= 0.1;
      return bestSlot;
    }

    // 3. Allocate a new decoder slot for this `src`
    const created = this.createVideoSlot(clip.src, clip.id, clip.trackId);
    if (created) {
      claimedSlotIds.add(created.slotId);
      created.lastUsedAt = now;
    }
    return created;
  }

  private releaseVideoSlot(slotId: string): void {
    const slot = this.videoSlots.get(slotId);
    if (!slot) return;
    slot.disposed = true;
    if (
      slot.rvfcHandle !== null &&
      typeof slot.el.cancelVideoFrameCallback === "function"
    ) {
      try {
        slot.el.cancelVideoFrameCallback(slot.rvfcHandle);
      } catch {
        // ignore
      }
      slot.rvfcHandle = null;
    }
    sharedAudioEngine.detachVideoElement(slot.el);
    this.compositor?.deleteTexture(slot.slotId);
    try {
      slot.el.pause();
      slot.el.removeAttribute("src");
      slot.el.load();
      slot.el.remove();
    } catch {
      // ignore
    }
    this.videoSlots.delete(slotId);
  }

  private getOrCreateImageEntry(src: string, now: number): ImagePoolEntry | null {
    if (!src) return null;
    const existing = this.imagePool.get(src);
    if (existing) {
      existing.lastUsedAt = now;
      return existing;
    }

    const img = document.createElement("img");
    img.crossOrigin = "anonymous";
    img.decoding = "async";

    const entry: ImagePoolEntry = {
      src,
      slotKey: `img_${src}`,
      el: img,
      loaded: false,
      dirty: true,
      lastUsedAt: now,
    };

    img.onload = () => {
      entry.loaded = true;
      entry.dirty = true;
      this.forceRedraw = true;
      this.onFrameReadyCb?.();
    };
    img.src = src;
    this.imagePool.set(src, entry);
    return entry;
  }

  /**
   * Synchronizes all visible & lookahead media layers on the GPU stage for `playhead`
   * and composites the frame onto the single WebGL2 canvas when dirty.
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
        renderedFrame: false,
      };
    }

    const comp = this.ensureCompositor();
    const now = performance.now();
    const quality = options?.quality ?? 1;
    const renderScale = Math.max(0.25, Math.min(1, options?.renderScale ?? 1));
    const globalRate = options?.playbackRate ?? 1;
    const isReverseShuttle = isPlaying && globalRate < 0;
    const bypassEffects = options?.bypassEffects ?? false;
    const isScrubbing = options?.isScrubbing ?? false;
    const forceSeek = options?.forceSeek ?? false;
    const maxVideoPool = quality <= 0.25 ? 4 : quality <= 0.5 ? 6 : 8;

    const projectW = Math.max(2, project.width || 1920);
    const projectH = Math.max(2, project.height || 1080);
    const renderW = Math.max(2, Math.round(projectW * renderScale));
    const renderH = Math.max(2, Math.round(projectH * renderScale));
    const bgColor = project.backgroundColor || "#000000";

    const resized = comp.resize(renderW, renderH);
    if (resized) {
      this.forceRedraw = true;
    }

    const existingVideoSrcs = this.scratchExistingVideoSrcs;
    const keepVideoSrcs = this.scratchKeepVideoSrcs;
    const existingImageSrcs = this.scratchExistingImageSrcs;
    const existingTextIds = this.scratchExistingTextIds;
    const claimedSlotIds = this.scratchClaimedSlotIds;
    const upcomingVideoClips = this.scratchUpcomingVideos;
    const upcomingImageClips = this.scratchUpcomingImages;
    const layers = this.scratchLayers;
    const uploadedSlots = this.scratchUploadedSlots;
    const uploadedImages = this.scratchUploadedImages;
    const activeByTrack = this.scratchActiveByTrack;

    existingVideoSrcs.clear();
    keepVideoSrcs.clear();
    existingImageSrcs.clear();
    existingTextIds.clear();
    claimedSlotIds.clear();
    upcomingVideoClips.length = 0;
    upcomingImageClips.length = 0;
    layers.length = 0;
    uploadedSlots.length = 0;
    uploadedImages.length = 0;
    activeByTrack.clear();

    let hasBufferingVideo = false;
    let activeVideoCount = 0;
    let masterVideoClockPos: number | null = null;
    let masterVideoClipId: string | null = null;
    let anyLayerNeedsUpload = false;
    let sceneSig = `${renderW}x${renderH}|${projectW}x${projectH}|${bgColor}|${bypassEffects ? 1 : 0}`;

    // Iterate tracks bottom-to-top (UI puts V2 above V1 -> reverse order renders V1 first)
    for (let ti = tracks.length - 1; ti >= 0; ti--) {
      const track = tracks[ti];
      if (track.type !== "video") continue;

      let nextUpcomingOnTrack: TimelineClip | null = null;
      const items = track.items;

      for (let ci = 0; ci < items.length; ci++) {
        const clip = items[ci];
        if (clip.kind === "video" && clip.src) existingVideoSrcs.add(clip.src);
        else if (clip.kind === "image" && clip.src) existingImageSrcs.add(clip.src);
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

        if (clip.kind === "video" && clip.src && (isActive || isInAheadWindow || isRecentlyPlayed)) {
          keepVideoSrcs.add(clip.src);
        }

        if (!isActive) {
          if (!isScrubbing && !isReverseShuttle) {
            if (clip.kind === "video" && clip.src) {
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
            } else if (clip.kind === "image" && clip.src && isInAheadWindow) {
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

        if (clip.kind === "video" && clip.src) {
          activeVideoCount++;
          const rawSourceTime = clip.trimIn + localTime * clip.speed;
          const slot = this.acquireVideoSlot(clip, rawSourceTime, claimedSlotIds, now);
          if (!slot) continue;

          activeByTrack.set(track.id, {
            src: clip.src,
            endTimeline: clipEnd,
            endSource: clip.trimIn + clip.duration * clip.speed,
          });

          const video = slot.el;
          activeVideoElements.set(clip.id, video);

          const targetSourceTime = clampSourceTime(video, clip, rawSourceTime);
          const effectiveRate = Math.max(0.25, Math.min(4, clip.speed * Math.abs(globalRate)));

          if (isPlaying && !isReverseShuttle) {
            slot.pendingPausedSeek = null;
            const isMasterCandidate = masterVideoClipId === null;
            if (isMasterCandidate) {
              masterVideoClipId = clip.id;
            }

            // ONLY update playbackRate when user clip speed or J/K/L shuttle rate changed.
            if (Math.abs(slot.lastAppliedRate - effectiveRate) > 0.005) {
              video.playbackRate = effectiveRate;
              slot.lastAppliedRate = effectiveRate;
            }

            if (video.readyState < 2) {
              if (isMasterCandidate) {
                hasBufferingVideo = true;
              }
              slot.preseekedTo = targetSourceTime;
              if (video.readyState >= 1 && !video.seeking && !slot.hasInitialSeek) {
                if (Math.abs(video.currentTime - targetSourceTime) > 0.05) {
                  seekVideoElement(video, targetSourceTime, false);
                }
                slot.hasInitialSeek = true;
              }
            } else if (video.seeking) {
              if (isMasterCandidate) {
                hasBufferingVideo = true;
              }
            } else {
              const absDrift = Math.abs(video.currentTime - targetSourceTime);
              let didHardSeek = false;

              if (isMasterCandidate) {
                if (
                  forceSeek ||
                  (!slot.hasInitialSeek && absDrift > 0.05) ||
                  (absDrift > 1.0 && now - slot.lastHardSeekAt > SECONDARY_HARD_SEEK_COOLDOWN_MS)
                ) {
                  seekVideoElement(video, targetSourceTime, false);
                  slot.lastHardSeekAt = now;
                  slot.hasInitialSeek = true;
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
                if (
                  forceSeek ||
                  (!slot.hasInitialSeek && absDrift > 0.05) ||
                  (absDrift > SECONDARY_DRIFT_THRESHOLD_SEC &&
                    now - slot.lastHardSeekAt > SECONDARY_HARD_SEEK_COOLDOWN_MS)
                ) {
                  seekVideoElement(video, targetSourceTime, false);
                  slot.lastHardSeekAt = now;
                  slot.hasInitialSeek = true;
                  didHardSeek = true;
                }
              }

              slot.hasInitialSeek = true;

              if (!didHardSeek && video.paused && !slot.isPlayPending) {
                slot.isPlayPending = true;
                video
                  .play()
                  .catch(() => {})
                  .finally(() => {
                    slot.isPlayPending = false;
                  });
              }
            }
          } else {
            // Paused, Scrubbing, or Reverse Shuttle (J key)
            if (!video.paused) {
              video.pause();
            }
            if (Math.abs(slot.lastAppliedRate - effectiveRate) > 0.005) {
              video.playbackRate = effectiveRate;
              slot.lastAppliedRate = effectiveRate;
            }

            const useFast = isScrubbing || isReverseShuttle;
            if (video.readyState >= 1) {
              const drift = Math.abs(video.currentTime - targetSourceTime);
              if (drift > 0.025 || forceSeek) {
                if (video.seeking) {
                  slot.pendingPausedSeek = targetSourceTime;
                  slot.pendingPausedFast = useFast;
                } else {
                  slot.pendingPausedSeek = null;
                  seekVideoElement(video, targetSourceTime, useFast);
                }
              }
              slot.hasInitialSeek = true;
            } else {
              slot.preseekedTo = targetSourceTime;
            }
          }

          if (opacityNum > 0.001 && video.readyState >= 2 && video.videoWidth > 0) {
            const mediaTime = video.currentTime;
            const needsUpload =
              slot.frameCounter !== slot.lastUploadedFrameCounter ||
              Math.abs(mediaTime - slot.lastUploadedMediaTime) > 0.0005;

            if (needsUpload) {
              anyLayerNeedsUpload = true;
              uploadedSlots.push(slot);
            }

            layers.push({
              kind: "video",
              slotKey: slot.slotId,
              source: video,
              srcWidth: video.videoWidth,
              srcHeight: video.videoHeight,
              transform: clip.transform,
              colorGrade: clip.colorGrade,
              opacity: opacityNum,
              bypassEffects,
              quality,
              needsUpload,
            });

            const tf = clip.transform;
            const cg = clip.colorGrade;
            sceneSig += `;V:${slot.slotId}:${tf.x},${tf.y},${tf.scale},${tf.rotation},${tf.flipH ? 1 : 0},${tf.flipV ? 1 : 0},${opacityNum.toFixed(4)}:${cg.brightness},${cg.contrast},${cg.saturate},${cg.hue},${cg.blur},${quality}`;
          }
        } else if (clip.kind === "image" && clip.src) {
          const entry = this.getOrCreateImageEntry(clip.src, now);
          if (!entry) continue;

          if (
            opacityNum > 0.001 &&
            entry.el.complete &&
            entry.el.naturalWidth > 0
          ) {
            entry.loaded = true;
            const needsUpload = entry.dirty;
            if (needsUpload) {
              anyLayerNeedsUpload = true;
              uploadedImages.push(entry);
            }

            layers.push({
              kind: "image",
              slotKey: entry.slotKey,
              source: entry.el,
              srcWidth: entry.el.naturalWidth,
              srcHeight: entry.el.naturalHeight,
              transform: clip.transform,
              colorGrade: clip.colorGrade,
              opacity: opacityNum,
              bypassEffects,
              quality,
              needsUpload,
            });

            const tf = clip.transform;
            const cg = clip.colorGrade;
            sceneSig += `;I:${entry.slotKey}:${tf.x},${tf.y},${tf.scale},${tf.rotation},${tf.flipH ? 1 : 0},${tf.flipV ? 1 : 0},${opacityNum.toFixed(4)}:${cg.brightness},${cg.contrast},${cg.saturate},${cg.hue},${cg.blur},${quality}`;
          }
        } else if (clip.kind === "text" && clip.textStyle) {
          const style = clip.textStyle;
          if (opacityNum > 0.001 && style.text.trim().length > 0) {
            layers.push({
              kind: "text",
              slotKey: clip.id,
              textStyle: style,
              transform: clip.transform,
              opacity: opacityNum,
              quality,
            });

            const tf = clip.transform;
            sceneSig += `;T:${clip.id}:${tf.x},${tf.y},${tf.scale},${tf.rotation},${tf.flipH ? 1 : 0},${tf.flipV ? 1 : 0},${opacityNum.toFixed(4)}:${style.text}|${style.fontFamily}|${style.fontSize}|${style.fontWeight}|${style.color}|${style.backgroundColor}|${style.backgroundOpacity}|${style.align}|${style.shadow ? 1 : 0}|${quality}`;
          }
        }
      }

      if (nextUpcomingOnTrack && nextUpcomingOnTrack.src) {
        keepVideoSrcs.add(nextUpcomingOnTrack.src);
        upcomingVideoClips.push(nextUpcomingOnTrack);
      }
    }

    // Composite onto the single WebGL2 canvas ONLY when scene or media frames changed
    let renderedFrame = false;
    if (this.forceRedraw || anyLayerNeedsUpload || sceneSig !== this.lastRenderedSceneSig) {
      comp.render(projectW, projectH, bgColor, layers);
      this.lastRenderedSceneSig = sceneSig;
      this.forceRedraw = false;
      renderedFrame = true;

      for (let i = 0; i < uploadedSlots.length; i++) {
        const s = uploadedSlots[i];
        s.lastUploadedFrameCounter = s.frameCounter;
        s.lastUploadedMediaTime = s.el.currentTime;
      }
      for (let i = 0; i < uploadedImages.length; i++) {
        uploadedImages[i].dirty = false;
      }
    }

    // Pre-warm upcoming video clips (skipping contiguous split cuts that will reuse the active slot!)
    if (!isScrubbing && !isReverseShuttle && upcomingVideoClips.length > 0) {
      if (upcomingVideoClips.length > 1) {
        upcomingVideoClips.sort((a, b) => a.start - b.start);
      }
      const prewarmBudget = Math.max(maxVideoPool, activeVideoCount + 2);
      let prewarmed = 0;

      for (let i = 0; i < upcomingVideoClips.length; i++) {
        const clip = upcomingVideoClips[i];
        if (!clip.src) continue;
        if (prewarmed >= 3) break;

        // If this upcoming clip is a contiguous split cut of the currently active clip on the
        // same track, DO NOT allocate a second decoder — it will seamlessly inherit the warm slot!
        const activeOnTrack = activeByTrack.get(clip.trackId);
        if (
          activeOnTrack &&
          activeOnTrack.src === clip.src &&
          Math.abs(clip.start - activeOnTrack.endTimeline) < 0.06 &&
          Math.abs(clip.trimIn - activeOnTrack.endSource) < 0.12
        ) {
          continue;
        }

        // Check if an unclaimed slot for this `src` already exists
        let slot: VideoDecoderSlot | null = null;
        for (const s of this.videoSlots.values()) {
          if (!claimedSlotIds.has(s.slotId) && s.src === clip.src) {
            slot = s;
            break;
          }
        }

        if (!slot) {
          if (this.videoSlots.size >= prewarmBudget) break;
          slot = this.createVideoSlot(clip.src, clip.id, clip.trackId);
        }
        if (!slot) continue;

        claimedSlotIds.add(slot.slotId);
        slot.assignedClipId = clip.id;
        slot.assignedTrackId = clip.trackId;
        slot.lastUsedAt = now;
        prewarmed++;

        activeVideoElements.set(clip.id, slot.el);

        const video = slot.el;
        if (!video.paused) video.pause();

        const targetTrim = clampSourceTime(video, clip, clip.trimIn);
        slot.preseekedTo = targetTrim;
        if (
          video.readyState >= 1 &&
          !video.seeking &&
          Math.abs(video.currentTime - targetTrim) > 0.05
        ) {
          seekVideoElement(video, targetTrim, false);
          slot.hasInitialSeek = true;
        }
      }
    }

    // Pre-warm upcoming image clips so image cuts don't decode lazily
    if (!isScrubbing && upcomingImageClips.length > 0) {
      for (let i = 0; i < upcomingImageClips.length; i++) {
        const src = upcomingImageClips[i].src;
        if (src) {
          this.getOrCreateImageEntry(src, now);
        }
      }
    }

    // Pause unclaimed slots & evict deleted or distant sources
    for (const [slotId, slot] of this.videoSlots.entries()) {
      if (claimedSlotIds.has(slotId)) continue;

      if (!existingVideoSrcs.has(slot.src) || !keepVideoSrcs.has(slot.src)) {
        this.releaseVideoSlot(slotId);
      } else {
        if (!slot.el.paused) {
          slot.el.pause();
        }
      }
    }

    // Hard LRU cap on unclaimed video decoders
    if (this.videoSlots.size > maxVideoPool) {
      const inactive = this.scratchInactiveEvict;
      inactive.length = 0;
      for (const slot of this.videoSlots.values()) {
        if (!claimedSlotIds.has(slot.slotId)) {
          inactive.push(slot);
        }
      }
      inactive.sort((a, b) => a.lastUsedAt - b.lastUsedAt);
      let excess = this.videoSlots.size - maxVideoPool;
      for (let i = 0; i < inactive.length && excess > 0; i++) {
        this.releaseVideoSlot(inactive[i].slotId);
        excess--;
      }
      inactive.length = 0;
    }

    // Evict removed image sources & their GPU textures
    for (const [src, entry] of this.imagePool.entries()) {
      if (!existingImageSrcs.has(src)) {
        comp.deleteTexture(entry.slotKey);
        this.imagePool.delete(src);
      }
    }

    // Prune deleted text clip raster caches & textures
    comp.pruneUnusedTextCaches(existingTextIds);

    return {
      hasBufferingVideo,
      activeVideoCount,
      masterVideoClockPos,
      masterVideoClipId,
      activeVideoElements,
      renderedFrame,
    };
  }

  /**
   * Captures a full-resolution PNG data URL directly from the currently loaded
   * pooled stage media elements without opening any extra decoders.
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

        if (clip.kind === "video" && clip.src) {
          const slot = this.findSnapshotVideoSlot(clip);
          if (slot && slot.el.readyState >= 2 && slot.el.videoWidth > 0) {
            this.drawSnapshotVisual(
              ctx,
              project.width,
              project.height,
              slot.el,
              slot.el.videoWidth,
              slot.el.videoHeight,
              clip,
              opacity,
              bypassEffects
            );
          }
        } else if (clip.kind === "image" && clip.src) {
          const entry = this.imagePool.get(clip.src);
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

  private findSnapshotVideoSlot(clip: TimelineClip): VideoDecoderSlot | null {
    for (const slot of this.videoSlots.values()) {
      if (slot.assignedClipId === clip.id && slot.el.readyState >= 2) {
        return slot;
      }
    }
    for (const slot of this.videoSlots.values()) {
      if (slot.src === clip.src && slot.el.readyState >= 2) {
        return slot;
      }
    }
    return null;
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
    const flt = buildSnapshotCssFilter(clip.colorGrade, bypassEffects);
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
    for (const slot of this.videoSlots.values()) {
      if (!slot.el.paused) {
        slot.el.pause();
      }
    }
  }

  public dispose(): void {
    for (const slotId of Array.from(this.videoSlots.keys())) {
      this.releaseVideoSlot(slotId);
    }
    this.imagePool.clear();
    if (this.compositor) {
      this.compositor.dispose();
      this.compositor = null;
    }
    if (this.decoderHost) {
      this.decoderHost.remove();
      this.decoderHost = null;
    }
    this.container = null;
    this.lastRenderedSceneSig = "";
    this.forceRedraw = true;
    this.onFrameReadyCb = null;
  }
}

export const sharedStageEngine = new KromaStageEngine();
