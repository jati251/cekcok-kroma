import { DEFAULT_FPS } from "../constants/editor";

/**
 * Formats seconds into SMPTE timecode (HH:MM:SS:FF)
 */
export function formatTimecode(seconds: number, fps: number = DEFAULT_FPS): string {
  const safeSeconds = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : DEFAULT_FPS;
  const h = Math.floor(safeSeconds / 3600);
  const m = Math.floor((safeSeconds % 3600) / 60);
  const s = Math.floor(safeSeconds % 60);
  const f = Math.min(Math.floor(safeFps) - 1, Math.floor((safeSeconds % 1) * safeFps));

  return [
    h.toString().padStart(2, "0"),
    m.toString().padStart(2, "0"),
    s.toString().padStart(2, "0"),
    Math.max(0, f).toString().padStart(2, "0"),
  ].join(":");
}

/**
 * Calculates time offset from pixel movement and zoom level
 */
export function pixelsToSeconds(pixels: number, zoomLevel: number): number {
  if (!Number.isFinite(pixels) || !Number.isFinite(zoomLevel) || zoomLevel <= 0) return 0;
  return pixels / zoomLevel;
}

/**
 * Converts seconds to timeline pixel width or position
 */
export function secondsToPixels(seconds: number, zoomLevel: number): number {
  if (!Number.isFinite(seconds) || !Number.isFinite(zoomLevel)) return 0;
  return Math.max(0, seconds) * zoomLevel;
}

/**
 * Formats a ruler major tick label cleanly without overlapping digits.
 */
export function formatRulerLabel(seconds: number, stepSeconds: number): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = Math.floor(safe % 60);

  if (stepSeconds < 1) {
    const tenths = Math.round((safe - Math.floor(safe)) * 10);
    if (tenths > 0 && tenths < 10) {
      return `${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}.${tenths}`;
    }
  }
  if (h > 0) {
    return `${h}:${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
  }
  return `${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
}

/**
 * Formats a short human-readable duration for clip badges & trim HUDs.
 */
export function formatDurationCompact(seconds: number): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  if (safe < 60) {
    return `${safe.toFixed(safe < 10 ? 2 : 1)}s`;
  }
  const m = Math.floor(safe / 60);
  const s = Math.floor(safe % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

/**
 * Formats seconds into simple M:SS format (e.g. "0:05", "12:34").
 */
export function formatMinutesSeconds(sec: number): string {
  const safe = Number.isFinite(sec) ? Math.max(0, sec) : 0;
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}
