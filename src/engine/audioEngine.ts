import { TimelineClip, Track } from "../types/editor";

interface AudioSlot {
  slotId: string;
  src: string;
  assignedClipId: string | null;
  assignedTrackId: string | null;
  element: HTMLAudioElement;
  sourceNode: MediaElementAudioSourceNode | null;
  gainNode: GainNode | null;
  disposed: boolean;
  lastVolume: number;
  lastMuted: boolean;
  lastAppliedRate: number;
  lastHardSeekAt: number;
  isPlayPending: boolean;
  hasInitialSeek: boolean;
  preseekedTo: number | null;
  lastUsedAt: number;
}

interface PairedVideoAudioNode {
  sourceNode: MediaElementAudioSourceNode;
  gainNode: GainNode;
  lastGain: number;
}

interface ActiveAudioTrackRange {
  src: string;
  endTimeline: number;
  endSource: number;
}

function setAudioPreservesPitch(el: HTMLAudioElement): void {
  const a = el as HTMLAudioElement & {
    preservesPitch?: boolean;
    webkitPreservesPitch?: boolean;
  };
  if ("preservesPitch" in a) {
    a.preservesPitch = true;
  }
  if ("webkitPreservesPitch" in a) {
    a.webkitPreservesPitch = true;
  }
}

function computeFadeGain(
  localTime: number,
  duration: number,
  fadeIn: number,
  fadeOut: number
): number {
  let factor = 1;
  if (fadeIn > 0 && localTime < fadeIn) {
    factor = Math.min(factor, Math.max(0, localTime / fadeIn));
  }
  if (fadeOut > 0 && localTime > duration - fadeOut) {
    factor = Math.min(factor, Math.max(0, (duration - localTime) / fadeOut));
  }
  return factor;
}

function calcRms(arr: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < arr.length; i++) {
    const v = (arr[i] - 128) / 128;
    sum += v * v;
  }
  const rms = Math.sqrt(sum / arr.length);
  return Math.min(1, rms * 2.8);
}

function clampAudioTime(el: HTMLAudioElement, clip: TimelineClip, rawTarget: number): number {
  const mediaDur =
    Number.isFinite(el.duration) && el.duration > 0
      ? Math.min(clip.sourceDuration, el.duration)
      : clip.sourceDuration;
  const maxTime = Math.max(0, mediaDur - 0.02);
  return Math.max(0, Math.min(maxTime, rawTarget));
}

function sampleClipWaveformLevel(clip: TimelineClip, sourceTime: number): number {
  const wf = clip.waveform;
  if (!wf || wf.length === 0 || clip.sourceDuration <= 0) {
    return 0.45;
  }
  const frac = Math.max(0, Math.min(0.9999, sourceTime / clip.sourceDuration));
  const idx = Math.floor(frac * wf.length);
  const peak = wf[idx] ?? 0.4;
  return Math.max(0.05, Math.min(1, peak));
}

const AUDIO_PRELOAD_AHEAD_SEC = 2.5;
const AUDIO_KEEP_BEHIND_SEC = 1.5;
const MAX_AUDIO_SLOTS = 6;
const HARD_SEEK_COOLDOWN_MS = 1400;
const HARD_SEEK_DRIFT_THRESHOLD_SEC = 0.45;

/**
 * Checks whether an audio clip is tightly paired with a visible video clip at `playhead`
 * so we can reuse the <video> element's native decoded audio stream directly (1 decoder
 * instead of opening the same MP4 twice) with zero lip-sync drift.
 */
function isSyncedWithVideo(
  audioClip: TimelineClip,
  videoClip: TimelineClip,
  playhead: number
): boolean {
  if (!audioClip.src || audioClip.src !== videoClip.src) return false;
  if (Math.abs(audioClip.start - videoClip.start) > 0.015) return false;
  if (Math.abs(audioClip.trimIn - videoClip.trimIn) > 0.015) return false;
  if (Math.abs(audioClip.speed - videoClip.speed) > 0.005) return false;
  if (playhead >= videoClip.start + videoClip.duration) return false;
  return true;
}

/**
 * Native-Hardware-First Multi-Track Audio Engine with `src`-keyed Decoder Pool.
 *
 * CRITICAL FOR MACOS WKWEBVIEW (TAURI):
 * During live editor playback, we NEVER attach `AudioContext.createMediaElementSource()`
 * to `<video>` or `<audio>` elements. In WebKit/AVFoundation, `createMediaElementSource`
 * pulls media out of the CoreAudio/VideoToolbox hardware fast-path into WebAudio's
 * software ring buffer, causing severe video stuttering and audio drop-outs.
 *
 * Instead, live playback drives native `element.muted` / `element.volume` directly on
 * CoreAudio's hardware mixer with zero `playbackRate` thrashing, pools standalone `<audio>`
 * elements by `src` so split cuts reuse warm decoders seamlessly, and computes zero-CPU
 * VU meter levels from clip waveform envelopes. WebAudio routing is engaged ONLY when
 * browser MediaRecorder export explicitly requests `getExportStream()`.
 */
export class KromaAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private limiter: DynamicsCompressorNode | null = null;
  private analyserL: AnalyserNode | null = null;
  private analyserR: AnalyserNode | null = null;
  private exportDest: MediaStreamAudioDestinationNode | null = null;
  private dataL: Uint8Array<ArrayBuffer> = new Uint8Array(256);
  private dataR: Uint8Array<ArrayBuffer> = new Uint8Array(256);

  // Only true when browser export needs a MediaStreamAudioDestinationNode capture
  private webAudioExportMode = false;

  private nextSlotSeq = 1;
  private slots: Map<string, AudioSlot> = new Map();
  private pairedVideoNodes: Map<HTMLVideoElement, PairedVideoAudioNode> = new Map();
  private controlledVideos: Set<HTMLVideoElement> = new Set();
  private failedVideoAttach: WeakSet<HTMLVideoElement> = new WeakSet();
  private masterVolume = 1;
  private isMasterMuted = false;
  private lastSyncPlaying = false;

  // Zero-CPU smoothed stereo VU meter levels computed from active clip waveform envelopes
  private meterL = 0;
  private meterR = 0;

  // Pre-allocated scratch collections (zero per-frame heap allocations)
  private scratchVisibleVideos = new Map<string, TimelineClip>();
  private scratchClaimedSlotIds = new Set<string>();
  private scratchAllAudioSrcs = new Set<string>();
  private scratchKeepAudioSrcs = new Set<string>();
  private scratchUpcomingClips: TimelineClip[] = [];
  private scratchActivePairedVideos = new Set<HTMLVideoElement>();
  private scratchActiveByTrack = new Map<string, ActiveAudioTrackRange>();
  private scratchInactiveEvict: AudioSlot[] = [];

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.isMasterMuted ? 0 : this.masterVolume;

      this.limiter = this.ctx.createDynamicsCompressor();
      this.limiter.threshold.value = -1.5;
      this.limiter.knee.value = 3;
      this.limiter.ratio.value = 12;
      this.limiter.attack.value = 0.003;
      this.limiter.release.value = 0.06;

      const splitter = this.ctx.createChannelSplitter(2);
      this.analyserL = this.ctx.createAnalyser();
      this.analyserR = this.ctx.createAnalyser();
      this.analyserL.fftSize = 256;
      this.analyserR.fftSize = 256;
      this.analyserL.smoothingTimeConstant = 0.72;
      this.analyserR.smoothingTimeConstant = 0.72;

      this.dataL = new Uint8Array(this.analyserL.frequencyBinCount);
      this.dataR = new Uint8Array(this.analyserR.frequencyBinCount);

      this.masterGain.connect(this.limiter);
      this.limiter.connect(this.ctx.destination);
      this.limiter.connect(splitter);
      splitter.connect(this.analyserL, 0);
      splitter.connect(this.analyserR, 1);

      this.exportDest = this.ctx.createMediaStreamDestination();
      this.limiter.connect(this.exportDest);
    }
    return this.ctx;
  }

  public resume(): void {
    // Only resume AudioContext if WebAudio export mode is active; live playback uses native hardware audio
    if (this.webAudioExportMode && this.ctx && this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
  }

  public setMasterVolume(vol: number): void {
    this.masterVolume = Math.max(0, Math.min(1, vol));
    if (this.masterGain && this.ctx) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setTargetAtTime(
        this.isMasterMuted ? 0 : this.masterVolume,
        now,
        0.012
      );
    }
  }

  public setMasterMute(muted: boolean): void {
    this.isMasterMuted = muted;
    if (this.masterGain && this.ctx) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setTargetAtTime(muted ? 0 : this.masterVolume, now, 0.01);
    }
  }

  /**
   * Used ONLY by browser MediaRecorder fallback export.
   */
  public getExportStream(): MediaStream | null {
    this.webAudioExportMode = true;
    const ctx = this.ensureContext();
    if (ctx.state === "suspended") {
      ctx.resume().catch(() => {});
    }
    return this.exportDest ? this.exportDest.stream : null;
  }

  private getOrAttachVideoNode(videoEl: HTMLVideoElement): PairedVideoAudioNode | null {
    if (!this.webAudioExportMode) return null;
    if (this.failedVideoAttach.has(videoEl)) return null;
    const existing = this.pairedVideoNodes.get(videoEl);
    if (existing) return existing;

    try {
      const ctx = this.ensureContext();
      const sourceNode = ctx.createMediaElementSource(videoEl);
      const gainNode = ctx.createGain();
      gainNode.gain.value = 0;
      sourceNode.connect(gainNode);
      gainNode.connect(this.masterGain!);
      videoEl.muted = false;
      const node: PairedVideoAudioNode = {
        sourceNode,
        gainNode,
        lastGain: 0,
      };
      this.pairedVideoNodes.set(videoEl, node);
      return node;
    } catch {
      this.failedVideoAttach.add(videoEl);
      return null;
    }
  }

  public detachVideoElement(videoEl: HTMLVideoElement): void {
    this.controlledVideos.delete(videoEl);
    const node = this.pairedVideoNodes.get(videoEl);
    if (!node) return;
    try {
      node.sourceNode.disconnect();
      node.gainNode.disconnect();
    } catch {
      // ignore
    }
    this.pairedVideoNodes.delete(videoEl);
  }

  private createAudioSlot(src: string, clipId: string | null, trackId: string | null): AudioSlot | null {
    if (!src) return null;

    const el = document.createElement("audio");
    el.crossOrigin = "anonymous";
    el.preload = "auto";
    el.muted = true;
    el.volume = 0;
    setAudioPreservesPitch(el);

    let sourceNode: MediaElementAudioSourceNode | null = null;
    let gainNode: GainNode | null = null;
    if (this.webAudioExportMode) {
      const ctx = this.ensureContext();
      sourceNode = ctx.createMediaElementSource(el);
      gainNode = ctx.createGain();
      gainNode.gain.value = 0;
      sourceNode.connect(gainNode);
      gainNode.connect(this.masterGain!);
      el.muted = false;
      el.volume = 1;
    }

    const slotId = `aslot_${this.nextSlotSeq++}`;
    const slot: AudioSlot = {
      slotId,
      src,
      assignedClipId: clipId,
      assignedTrackId: trackId,
      element: el,
      sourceNode,
      gainNode,
      disposed: false,
      lastVolume: 0,
      lastMuted: !this.webAudioExportMode,
      lastAppliedRate: 1,
      lastHardSeekAt: 0,
      isPlayPending: false,
      hasInitialSeek: false,
      preseekedTo: null,
      lastUsedAt: performance.now(),
    };

    el.addEventListener("loadedmetadata", () => {
      if (slot.disposed) return;
      if (slot.preseekedTo !== null && !el.seeking) {
        const maxT =
          Number.isFinite(el.duration) && el.duration > 0
            ? Math.max(0, el.duration - 0.02)
            : slot.preseekedTo;
        const safe = Math.max(0, Math.min(maxT, slot.preseekedTo));
        if (Math.abs(el.currentTime - safe) > 0.04) {
          try {
            el.currentTime = safe;
          } catch {
            // ignore
          }
        }
        slot.hasInitialSeek = true;
      }
    });

    el.src = src;
    this.slots.set(slotId, slot);
    return slot;
  }

  private acquireAudioSlot(
    clip: TimelineClip,
    targetSourceTime: number,
    claimedSlotIds: Set<string>,
    now: number
  ): AudioSlot | null {
    if (!clip.src) return null;

    // 1. Exact clip match on an unclaimed slot
    for (const slot of this.slots.values()) {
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

    // 2. Reuse an unclaimed warm slot with matching `src` (seamless across split cuts!)
    let bestSlot: AudioSlot | null = null;
    let bestScore = Number.POSITIVE_INFINITY;

    for (const slot of this.slots.values()) {
      if (claimedSlotIds.has(slot.slotId) || slot.src !== clip.src) continue;
      const timeDiff = Math.abs(slot.element.currentTime - targetSourceTime);
      const trackPenalty = slot.assignedTrackId === clip.trackId ? 0 : 1000;
      const playingBonus = !slot.element.paused && timeDiff < 0.2 ? -500 : 0;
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
      const timeDiff = Math.abs(bestSlot.element.currentTime - targetSourceTime);
      bestSlot.hasInitialSeek = bestSlot.element.readyState >= 1 && timeDiff <= 0.1;
      return bestSlot;
    }

    // 3. Allocate a new audio decoder slot
    const created = this.createAudioSlot(clip.src, clip.id, clip.trackId);
    if (created) {
      claimedSlotIds.add(created.slotId);
      created.lastUsedAt = now;
    }
    return created;
  }

  private disposeSlot(slotId: string): void {
    const slot = this.slots.get(slotId);
    if (!slot) return;
    slot.disposed = true;
    try {
      slot.element.pause();
      slot.element.removeAttribute("src");
      slot.element.load();
      slot.sourceNode?.disconnect();
      slot.gainNode?.disconnect();
    } catch {
      // ignore
    }
    this.slots.delete(slotId);
  }

  private applyWebAudioGain(
    node: { gainNode: GainNode; lastGain: number },
    targetGain: number,
    fastMute = false
  ): void {
    if (!this.ctx) return;
    if (Math.abs(node.lastGain - targetGain) < 0.002) return;
    node.lastGain = targetGain;
    const now = this.ctx.currentTime;
    const tc = fastMute || targetGain <= 0.001 ? 0.008 : 0.012;
    node.gainNode.gain.cancelScheduledValues(now);
    node.gainNode.gain.setTargetAtTime(targetGain, now, tc);
  }

  private applyNativeVideoGain(videoEl: HTMLVideoElement, targetGain: number): void {
    this.controlledVideos.add(videoEl);
    const effectiveVol = this.isMasterMuted
      ? 0
      : Math.max(0, Math.min(1, targetGain * this.masterVolume));
    const shouldMute = effectiveVol <= 0.001;

    if (videoEl.muted !== shouldMute) {
      videoEl.muted = shouldMute;
    }
    if (!shouldMute && Math.abs(videoEl.volume - effectiveVol) > 0.01) {
      videoEl.volume = effectiveVol;
    }
  }

  private applySlotGain(slot: AudioSlot, targetGain: number, fastMute = false): void {
    if (slot.gainNode && this.ctx) {
      if (Math.abs(slot.lastVolume - targetGain) < 0.002) return;
      slot.lastVolume = targetGain;
      const now = this.ctx.currentTime;
      const tc = fastMute || targetGain <= 0.001 ? 0.008 : 0.012;
      slot.gainNode.gain.cancelScheduledValues(now);
      slot.gainNode.gain.setTargetAtTime(targetGain, now, tc);
      return;
    }

    const effectiveVol = this.isMasterMuted
      ? 0
      : Math.max(0, Math.min(1, targetGain * this.masterVolume));
    const shouldMute = effectiveVol <= 0.001;

    if (slot.lastMuted !== shouldMute) {
      slot.element.muted = shouldMute;
      slot.lastMuted = shouldMute;
    }
    if (!shouldMute && Math.abs(slot.lastVolume - effectiveVol) > 0.01) {
      slot.element.volume = effectiveVol;
      slot.lastVolume = effectiveVol;
    }
  }

  /**
   * Synchronizes all active & lookahead audio clips to the current timeline playhead.
   * Uses native hardware audio directly during live playback (zero WebAudio stutter).
   */
  public sync(
    tracks: Track[],
    playhead: number,
    isPlaying: boolean,
    forceSeek = false,
    pairedVideoElements?: Map<string, HTMLVideoElement>,
    playbackRate = 1
  ): void {
    const effectivePlaying = isPlaying && playbackRate > 0;
    this.lastSyncPlaying = effectivePlaying;

    const now = performance.now();
    let hasSolo = false;
    for (let i = 0; i < tracks.length; i++) {
      const t = tracks[i];
      if (t.type === "audio" && t.isSolo) {
        hasSolo = true;
        break;
      }
    }

    const visibleVideoClipById = this.scratchVisibleVideos;
    visibleVideoClipById.clear();
    if (pairedVideoElements && pairedVideoElements.size > 0) {
      for (let i = 0; i < tracks.length; i++) {
        const t = tracks[i];
        if (t.type !== "video" || t.isHidden) continue;
        const items = t.items;
        for (let j = 0; j < items.length; j++) {
          const c = items[j];
          if (c.kind === "video") {
            visibleVideoClipById.set(c.id, c);
          }
        }
      }
    }

    const claimedSlotIds = this.scratchClaimedSlotIds;
    const allAudioSrcs = this.scratchAllAudioSrcs;
    const keepAudioSrcs = this.scratchKeepAudioSrcs;
    const upcomingStandaloneClips = this.scratchUpcomingClips;
    const activePairedVideos = this.scratchActivePairedVideos;
    const activeByTrack = this.scratchActiveByTrack;

    claimedSlotIds.clear();
    allAudioSrcs.clear();
    keepAudioSrcs.clear();
    upcomingStandaloneClips.length = 0;
    activePairedVideos.clear();
    activeByTrack.clear();

    let combinedMeterEnergy = 0;

    for (let ti = 0; ti < tracks.length; ti++) {
      const track = tracks[ti];
      if (track.type !== "audio") continue;

      const trackAudible = !track.isMuted && (!hasSolo || track.isSolo);
      const items = track.items;

      for (let ci = 0; ci < items.length; ci++) {
        const clip = items[ci];
        if (!clip.src) continue;
        allAudioSrcs.add(clip.src);

        const clipEnd = clip.start + clip.duration;
        const isActive = playhead >= clip.start && playhead < clipEnd;
        const isUpcoming =
          clip.start >= playhead && clip.start <= playhead + AUDIO_PRELOAD_AHEAD_SEC;
        const isRecentlyPlayed =
          clipEnd <= playhead && clipEnd >= playhead - AUDIO_KEEP_BEHIND_SEC;

        // Reuse linked visible <video> element's native audio stream (1 hardware decoder!)
        const linkedVideoClip = clip.linkedClipId
          ? visibleVideoClipById.get(clip.linkedClipId)
          : undefined;
        const pairedVideoEl =
          linkedVideoClip && isSyncedWithVideo(clip, linkedVideoClip, playhead)
            ? pairedVideoElements?.get(linkedVideoClip.id)
            : undefined;

        if (pairedVideoEl) {
          if (isActive && effectivePlaying) {
            const localTime = playhead - clip.start;
            const fade = computeFadeGain(
              localTime,
              clip.duration,
              clip.transition.fadeIn,
              clip.transition.fadeOut
            );
            const targetGain =
              trackAudible && !clip.muted && !pairedVideoEl.seeking && pairedVideoEl.readyState >= 2
                ? Math.max(0, clip.volume) * fade
                : 0;

            if (this.webAudioExportMode) {
              const node = this.getOrAttachVideoNode(pairedVideoEl);
              if (node) {
                this.applyWebAudioGain(node, targetGain, targetGain <= 0.001);
              }
            } else {
              this.applyNativeVideoGain(pairedVideoEl, targetGain);
            }

            if (targetGain > 0.001 && !this.isMasterMuted) {
              const srcT = clip.trimIn + localTime * clip.speed;
              combinedMeterEnergy +=
                sampleClipWaveformLevel(clip, srcT) *
                Math.min(1.5, targetGain) *
                this.masterVolume;
            }
            activePairedVideos.add(pairedVideoEl);
            continue;
          } else {
            if (this.webAudioExportMode) {
              const existingNode = this.pairedVideoNodes.get(pairedVideoEl);
              if (existingNode) this.applyWebAudioGain(existingNode, 0, true);
            } else {
              this.applyNativeVideoGain(pairedVideoEl, 0);
            }
            continue;
          }
        }

        if (isActive || isUpcoming || isRecentlyPlayed) {
          keepAudioSrcs.add(clip.src);
        }

        if (!isActive) {
          if (isUpcoming && effectivePlaying && trackAudible && !clip.muted) {
            upcomingStandaloneClips.push(clip);
          }
          continue;
        }

        if (!effectivePlaying) {
          continue;
        }

        const localTime = playhead - clip.start;
        const rawSourceTime = clip.trimIn + localTime * clip.speed;
        const slot = this.acquireAudioSlot(clip, rawSourceTime, claimedSlotIds, now);
        if (!slot) continue;

        activeByTrack.set(track.id, {
          src: clip.src,
          endTimeline: clipEnd,
          endSource: clip.trimIn + clip.duration * clip.speed,
        });

        const el = slot.element;
        const targetSourceTime = clampAudioTime(el, clip, rawSourceTime);

        const fade = computeFadeGain(
          localTime,
          clip.duration,
          clip.transition.fadeIn,
          clip.transition.fadeOut
        );
        const rawGain =
          trackAudible && !clip.muted ? Math.max(0, clip.volume) * fade : 0;
        const effectiveRate = Math.max(0.25, Math.min(4, clip.speed * playbackRate));

        if (el.readyState < 1) {
          slot.preseekedTo = targetSourceTime;
          this.applySlotGain(slot, 0, true);
          continue;
        }

        if (el.seeking) {
          this.applySlotGain(slot, 0, true);
          continue;
        }

        // Only update playbackRate when user speed/shuttle actually changed (never micro-nudge!)
        if (Math.abs(slot.lastAppliedRate - effectiveRate) > 0.005) {
          el.playbackRate = effectiveRate;
          slot.lastAppliedRate = effectiveRate;
        }

        const absDrift = Math.abs(el.currentTime - targetSourceTime);
        let didHardSeek = false;

        if (
          forceSeek ||
          (!slot.hasInitialSeek && absDrift > 0.05) ||
          (absDrift > HARD_SEEK_DRIFT_THRESHOLD_SEC &&
            now - slot.lastHardSeekAt > HARD_SEEK_COOLDOWN_MS)
        ) {
          try {
            el.currentTime = targetSourceTime;
            slot.lastHardSeekAt = now;
            slot.hasInitialSeek = true;
            didHardSeek = true;
          } catch {
            // ignore seek race
          }
        }

        slot.hasInitialSeek = true;
        const finalGain = didHardSeek ? 0 : rawGain;
        this.applySlotGain(slot, finalGain, didHardSeek);

        if (finalGain > 0.001 && !this.isMasterMuted) {
          combinedMeterEnergy +=
            sampleClipWaveformLevel(clip, targetSourceTime) *
            Math.min(1.5, finalGain) *
            this.masterVolume;
        }

        if (!didHardSeek && el.paused && !slot.isPlayPending && el.readyState >= 2) {
          slot.isPlayPending = true;
          el.play()
            .catch(() => {})
            .finally(() => {
              slot.isPlayPending = false;
            });
        }
      }
    }

    // Mute any paired video elements that are no longer active
    if (this.webAudioExportMode) {
      for (const [videoEl, node] of this.pairedVideoNodes.entries()) {
        if (!activePairedVideos.has(videoEl)) {
          this.applyWebAudioGain(node, 0, true);
        }
      }
    } else {
      for (const videoEl of this.controlledVideos) {
        if (!activePairedVideos.has(videoEl)) {
          if (!videoEl.muted) videoEl.muted = true;
        }
      }
    }

    // Smooth zero-CPU stereo VU meter levels from waveform envelope
    if (!effectivePlaying || this.isMasterMuted || combinedMeterEnergy <= 0.001) {
      this.meterL *= 0.72;
      this.meterR *= 0.72;
      if (this.meterL < 0.01) this.meterL = 0;
      if (this.meterR < 0.01) this.meterR = 0;
    } else {
      const target = Math.min(1, combinedMeterEnergy * 0.92);
      const jitter = Math.sin(playhead * 23.0) * 0.04;
      const targetL = Math.max(0, Math.min(1, target + jitter));
      const targetR = Math.max(0, Math.min(1, target - jitter * 0.8));
      this.meterL = this.meterL * 0.55 + targetL * 0.45;
      this.meterR = this.meterR * 0.55 + targetR * 0.45;
    }

    // Pre-warm upcoming standalone audio clips within lookahead window
    if (effectivePlaying && upcomingStandaloneClips.length > 0) {
      if (upcomingStandaloneClips.length > 1) {
        upcomingStandaloneClips.sort((a, b) => a.start - b.start);
      }
      for (let i = 0; i < upcomingStandaloneClips.length; i++) {
        const clip = upcomingStandaloneClips[i];
        if (!clip.src) continue;

        // Skip pre-warming contiguous split continuation on the same track
        const activeOnTrack = activeByTrack.get(clip.trackId);
        if (
          activeOnTrack &&
          activeOnTrack.src === clip.src &&
          Math.abs(clip.start - activeOnTrack.endTimeline) < 0.06 &&
          Math.abs(clip.trimIn - activeOnTrack.endSource) < 0.12
        ) {
          continue;
        }

        let slot: AudioSlot | null = null;
        for (const s of this.slots.values()) {
          if (!claimedSlotIds.has(s.slotId) && s.src === clip.src) {
            slot = s;
            break;
          }
        }
        if (!slot) {
          if (this.slots.size >= MAX_AUDIO_SLOTS) break;
          slot = this.createAudioSlot(clip.src, clip.id, clip.trackId);
        }
        if (!slot) continue;

        claimedSlotIds.add(slot.slotId);
        slot.assignedClipId = clip.id;
        slot.assignedTrackId = clip.trackId;
        slot.lastUsedAt = now;

        this.applySlotGain(slot, 0, true);
        const el = slot.element;
        if (!el.paused) el.pause();
        const targetTrim = clampAudioTime(el, clip, clip.trimIn);
        slot.preseekedTo = targetTrim;
        if (
          el.readyState >= 1 &&
          !el.seeking &&
          Math.abs(el.currentTime - targetTrim) > 0.05
        ) {
          try {
            el.currentTime = targetTrim;
            slot.hasInitialSeek = true;
          } catch {
            // ignore
          }
        }
      }
    }

    // Pause unclaimed slots & evict deleted or distant audio sources
    for (const [slotId, slot] of this.slots.entries()) {
      if (claimedSlotIds.has(slotId)) continue;

      if (!allAudioSrcs.has(slot.src) || !keepAudioSrcs.has(slot.src)) {
        this.disposeSlot(slotId);
      } else {
        this.applySlotGain(slot, 0, true);
        if (!slot.element.paused) {
          slot.element.pause();
        }
      }
    }

    // Hard LRU cap on unclaimed standalone slots
    if (this.slots.size > MAX_AUDIO_SLOTS) {
      const inactive = this.scratchInactiveEvict;
      inactive.length = 0;
      for (const slot of this.slots.values()) {
        if (!claimedSlotIds.has(slot.slotId)) {
          inactive.push(slot);
        }
      }
      inactive.sort((a, b) => a.lastUsedAt - b.lastUsedAt);
      let excess = this.slots.size - MAX_AUDIO_SLOTS;
      for (let i = 0; i < inactive.length && excess > 0; i++) {
        this.disposeSlot(inactive[i].slotId);
        excess--;
      }
      inactive.length = 0;
    }
  }

  public pauseAll(): void {
    this.lastSyncPlaying = false;
    this.meterL = 0;
    this.meterR = 0;
    for (const slot of this.slots.values()) {
      this.applySlotGain(slot, 0, true);
      if (!slot.element.paused) {
        slot.element.pause();
      }
    }
    for (const node of this.pairedVideoNodes.values()) {
      this.applyWebAudioGain(node, 0, true);
    }
    for (const videoEl of this.controlledVideos) {
      if (!videoEl.muted) videoEl.muted = true;
    }
  }

  public getMeterLevels(): { left: number; right: number } {
    if (this.isMasterMuted || !this.lastSyncPlaying) {
      return { left: 0, right: 0 };
    }
    if (this.webAudioExportMode && this.analyserL && this.analyserR) {
      this.analyserL.getByteTimeDomainData(this.dataL);
      this.analyserR.getByteTimeDomainData(this.dataR);
      return { left: calcRms(this.dataL), right: calcRms(this.dataR) };
    }
    return { left: this.meterL, right: this.meterR };
  }

  public dispose(): void {
    this.lastSyncPlaying = false;
    this.webAudioExportMode = false;
    this.meterL = 0;
    this.meterR = 0;
    for (const id of Array.from(this.slots.keys())) {
      this.disposeSlot(id);
    }
    for (const videoEl of Array.from(this.pairedVideoNodes.keys())) {
      this.detachVideoElement(videoEl);
    }
    this.controlledVideos.clear();
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
      this.masterGain = null;
      this.limiter = null;
      this.analyserL = null;
      this.analyserR = null;
      this.exportDest = null;
    }
  }
}

export const sharedAudioEngine = new KromaAudioEngine();
