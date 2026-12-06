/**
 * High-frequency, zero-React-overhead playback clock & playhead pub/sub.
 *
 * During active playback or rapid ruler scrubbing, high-frequency playhead updates
 * publish here rather than calling Zustand `set({ playheadPosition })` 60-120 times
 * per second (which would trigger useSyncExternalStore fan-out across every panel).
 *
 * Only lightweight DOM-ref subscribers (playhead needles, timecode labels, scrub bar,
 * and the GPU preview engine) listen here. Zustand's `playheadPosition` is synced on
 * pause, scrub commit, jump, loop, and stop.
 */

export type PlayheadListener = (pos: number, isPlaying: boolean) => void;

let livePlayhead = 0;
let livePlaying = false;
let livePlaybackRate = 1;
let liveScrubbing = false;
let seekGeneration = 0;
const listeners = new Set<PlayheadListener>();

export function getLivePlayhead(): number {
  return livePlayhead;
}

export function isLivePlaying(): boolean {
  return livePlaying;
}

export function getLivePlaybackRate(): number {
  return livePlaybackRate;
}

export function setLivePlaybackRate(rate: number): void {
  if (!Number.isFinite(rate) || rate === 0) return;
  livePlaybackRate = Math.max(-8, Math.min(8, rate));
}

export function isLiveScrubbing(): boolean {
  return liveScrubbing;
}

export function setLiveScrubbing(scrubbing: boolean): void {
  liveScrubbing = scrubbing;
}

export function getSeekGeneration(): number {
  return seekGeneration;
}

/**
 * Called by the rAF playback loop on every frame tick.
 */
export function setLivePlayhead(pos: number, isPlaying?: boolean): void {
  const safe = Number.isFinite(pos) ? Math.max(0, pos) : 0;
  livePlayhead = safe;
  if (typeof isPlaying === "boolean") {
    livePlaying = isPlaying;
  }
  for (const listener of listeners) {
    listener(livePlayhead, livePlaying);
  }
}

/**
 * Called for external user/store seeks (ruler scrub, jump, frame step, card click)
 * so an active rAF playback loop immediately picks up the new playhead & force-seeks media.
 */
export function seekLivePlayhead(pos: number, isPlaying?: boolean): void {
  seekGeneration++;
  setLivePlayhead(pos, isPlaying);
}

export function setLivePlaying(isPlaying: boolean): void {
  livePlaying = isPlaying;
  for (const listener of listeners) {
    listener(livePlayhead, livePlaying);
  }
}

export function subscribePlayhead(listener: PlayheadListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
