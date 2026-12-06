import { TimelineClip, Track } from "../types/editor";

interface AudioSlot {
  clipId: string;
  src: string;
  element: HTMLAudioElement;
  sourceNode: MediaElementAudioSourceNode;
  gainNode: GainNode;
}

function computeFadeGain(localTime: number, duration: number, fadeIn: number, fadeOut: number): number {
  let factor = 1;
  if (fadeIn > 0 && localTime < fadeIn) {
    factor = Math.min(factor, Math.max(0, localTime / fadeIn));
  }
  if (fadeOut > 0 && localTime > duration - fadeOut) {
    factor = Math.min(factor, Math.max(0, (duration - localTime) / fadeOut));
  }
  return factor;
}

export class KromaAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private analyserL: AnalyserNode | null = null;
  private analyserR: AnalyserNode | null = null;
  private exportDest: MediaStreamAudioDestinationNode | null = null;
  private dataL: Uint8Array<ArrayBuffer> = new Uint8Array(256);
  private dataR: Uint8Array<ArrayBuffer> = new Uint8Array(256);

  private slots: Map<string, AudioSlot> = new Map();
  private masterVolume = 1;
  private isMasterMuted = false;

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.isMasterMuted ? 0 : this.masterVolume;

      const splitter = this.ctx.createChannelSplitter(2);
      this.analyserL = this.ctx.createAnalyser();
      this.analyserR = this.ctx.createAnalyser();
      this.analyserL.fftSize = 256;
      this.analyserR.fftSize = 256;
      this.analyserL.smoothingTimeConstant = 0.72;
      this.analyserR.smoothingTimeConstant = 0.72;

      this.dataL = new Uint8Array(this.analyserL.frequencyBinCount);
      this.dataR = new Uint8Array(this.analyserR.frequencyBinCount);

      this.masterGain.connect(this.ctx.destination);
      this.masterGain.connect(splitter);
      splitter.connect(this.analyserL, 0);
      splitter.connect(this.analyserR, 1);

      this.exportDest = this.ctx.createMediaStreamDestination();
      this.masterGain.connect(this.exportDest);
    }
    return this.ctx;
  }

  public resume(): void {
    const ctx = this.ensureContext();
    if (ctx.state === "suspended") {
      ctx.resume().catch(() => {});
    }
  }

  public setMasterVolume(vol: number): void {
    this.masterVolume = Math.max(0, Math.min(1, vol));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(
        this.isMasterMuted ? 0 : this.masterVolume,
        this.ctx.currentTime,
        0.015
      );
    }
  }

  public setMasterMute(muted: boolean): void {
    this.isMasterMuted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(
        muted ? 0 : this.masterVolume,
        this.ctx.currentTime,
        0.015
      );
    }
  }

  public getExportStream(): MediaStream | null {
    this.ensureContext();
    return this.exportDest ? this.exportDest.stream : null;
  }

  private getOrCreateSlot(clip: TimelineClip): AudioSlot | null {
    if (!clip.src) return null;
    const existing = this.slots.get(clip.id);
    if (existing && existing.src === clip.src) return existing;

    if (existing) {
      this.disposeSlot(clip.id);
    }

    const ctx = this.ensureContext();
    const el = document.createElement("audio");
    el.src = clip.src;
    el.preload = "auto";
    el.crossOrigin = "anonymous";

    const sourceNode = ctx.createMediaElementSource(el);
    const gainNode = ctx.createGain();
    sourceNode.connect(gainNode);
    gainNode.connect(this.masterGain!);

    const slot: AudioSlot = {
      clipId: clip.id,
      src: clip.src,
      element: el,
      sourceNode,
      gainNode,
    };
    this.slots.set(clip.id, slot);
    return slot;
  }

  private disposeSlot(clipId: string): void {
    const slot = this.slots.get(clipId);
    if (!slot) return;
    try {
      slot.element.pause();
      slot.element.src = "";
      slot.sourceNode.disconnect();
      slot.gainNode.disconnect();
    } catch {
      // ignore
    }
    this.slots.delete(clipId);
  }

  /**
   * Synchronizes all active audio clips to the current timeline playhead.
   */
  public sync(
    tracks: Track[],
    playhead: number,
    isPlaying: boolean,
    forceSeek = false
  ): void {
    const audioTracks = tracks.filter((t) => t.type === "audio");
    const hasSolo = audioTracks.some((t) => t.isSolo);

    const activeIds = new Set<string>();
    const allAudioClipIds = new Set<string>();

    for (const track of audioTracks) {
      const trackAudible = !track.isMuted && (!hasSolo || track.isSolo);

      for (const clip of track.items) {
        if (!clip.src) continue;
        allAudioClipIds.add(clip.id);

        const isActive =
          playhead >= clip.start && playhead < clip.start + clip.duration;

        if (!isActive) continue;
        activeIds.add(clip.id);

        // Only initialize AudioContext / slots when actually playing or seeking with active audio
        if (!isPlaying && !this.slots.has(clip.id)) continue;

        const slot = this.getOrCreateSlot(clip);
        if (!slot || !this.ctx) continue;

        const localTime = playhead - clip.start;
        const targetSourceTime = clip.trimIn + localTime * clip.speed;
        const fade = computeFadeGain(
          localTime,
          clip.duration,
          clip.transition.fadeIn,
          clip.transition.fadeOut
        );
        const targetGain =
          trackAudible && !clip.muted ? Math.max(0, clip.volume) * fade : 0;

        slot.gainNode.gain.setTargetAtTime(targetGain, this.ctx.currentTime, 0.015);

        const clampedRate = Math.max(0.25, Math.min(4, clip.speed));
        if (Math.abs(slot.element.playbackRate - clampedRate) > 0.01) {
          slot.element.playbackRate = clampedRate;
        }

        const drift = Math.abs(slot.element.currentTime - targetSourceTime);
        if (forceSeek || drift > 0.14) {
          if (slot.element.readyState >= 1) {
            try {
              slot.element.currentTime = Math.max(0, targetSourceTime);
            } catch {
              // ignore seek race
            }
          }
        }

        if (isPlaying) {
          if (slot.element.paused && slot.element.readyState >= 2) {
            slot.element.play().catch(() => {});
          }
        } else if (!slot.element.paused) {
          slot.element.pause();
        }
      }
    }

    // Pause inactive slots & prune deleted clips
    for (const [id, slot] of this.slots.entries()) {
      if (!allAudioClipIds.has(id)) {
        this.disposeSlot(id);
      } else if (!activeIds.has(id) && !slot.element.paused) {
        slot.element.pause();
      }
    }
  }

  public pauseAll(): void {
    for (const slot of this.slots.values()) {
      if (!slot.element.paused) {
        slot.element.pause();
      }
    }
  }

  public getMeterLevels(): { left: number; right: number } {
    if (!this.analyserL || !this.analyserR || this.isMasterMuted) {
      return { left: 0, right: 0 };
    }
    this.analyserL.getByteTimeDomainData(this.dataL);
    this.analyserR.getByteTimeDomainData(this.dataR);

    const calcRms = (arr: Uint8Array) => {
      let sum = 0;
      for (let i = 0; i < arr.length; i++) {
        const v = (arr[i] - 128) / 128;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / arr.length);
      return Math.min(1, rms * 2.8);
    };

    return { left: calcRms(this.dataL), right: calcRms(this.dataR) };
  }

  public dispose(): void {
    for (const id of Array.from(this.slots.keys())) {
      this.disposeSlot(id);
    }
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}

export const sharedAudioEngine = new KromaAudioEngine();
