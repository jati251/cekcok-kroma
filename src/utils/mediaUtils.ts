import { ClipColorGrade } from "../types/editor";

/**
 * Parses a 3-digit or 6-digit hex color string into normalized [r, g, b] channels in [0, 1].
 */
export function parseHexColorRgb(hex: string): [number, number, number] {
  const clean = (hex || "#000000").replace("#", "").trim();
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    return [
      Number.isFinite(r) ? r / 255 : 0,
      Number.isFinite(g) ? g / 255 : 0,
      Number.isFinite(b) ? b / 255 : 0,
    ];
  }
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return [
    Number.isFinite(r) ? r / 255 : 0,
    Number.isFinite(g) ? g / 255 : 0,
    Number.isFinite(b) ? b / 255 : 0,
  ];
}

/**
 * Converts a hex color string and 0..100 alpha percentage into a CSS `rgba(...)` string.
 */
export function hexToRgba(hex: string, alphaPercent: number): string {
  const [r, g, b] = parseHexColorRgb(hex);
  const a = Math.max(0, Math.min(1, alphaPercent / 100));
  return `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${a})`;
}

/**
 * Computes a linear 0..1 fade multiplier for a clip's fade-in and fade-out transitions.
 */
export function computeFadeFactor(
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

/**
 * Clamps a target seek timestamp safely inside the playable bounds of an HTMLMediaElement.
 */
export function clampMediaTime(
  el: HTMLMediaElement,
  sourceDuration: number,
  rawTarget: number,
  margin = 0.03
): number {
  const mediaDur =
    Number.isFinite(el.duration) && el.duration > 0
      ? Math.min(sourceDuration, el.duration)
      : sourceDuration;
  const maxTime = Math.max(0, mediaDur - margin);
  return Math.max(0, Math.min(maxTime, rawTarget));
}

/**
 * Enables pitch preservation on an HTMLMediaElement across standard and WebKit engines.
 */
export function setPreservesPitch(el: HTMLMediaElement): void {
  const media = el as HTMLMediaElement & {
    preservesPitch?: boolean;
    webkitPreservesPitch?: boolean;
  };
  if ("preservesPitch" in media) {
    media.preservesPitch = true;
  }
  if ("webkitPreservesPitch" in media) {
    media.webkitPreservesPitch = true;
  }
}

export interface ColorGradeCssFilterOptions {
  bypassEffects?: boolean;
  disableBlur?: boolean;
  blurScale?: number;
}

/**
 * Builds a Canvas2D / CSS `filter` string from a clip's color grade settings.
 */
export function buildColorGradeCssFilter(
  grade: ClipColorGrade,
  options?: ColorGradeCssFilterOptions
): string {
  if (options?.bypassEffects) return "none";

  const hasBrightness = grade.brightness !== 100;
  const hasContrast = grade.contrast !== 100;
  const hasSaturate = grade.saturate !== 100;
  const hasHue = grade.hue !== 0;
  const hasBlur = grade.blur > 0 && !options?.disableBlur;

  if (!hasBrightness && !hasContrast && !hasSaturate && !hasHue && !hasBlur) {
    return "none";
  }

  const parts: string[] = [];
  if (hasBrightness) parts.push(`brightness(${grade.brightness}%)`);
  if (hasContrast) parts.push(`contrast(${grade.contrast}%)`);
  if (hasSaturate) parts.push(`saturate(${grade.saturate}%)`);
  if (hasHue) parts.push(`hue-rotate(${grade.hue}deg)`);
  if (hasBlur) {
    const blurScale = options?.blurScale;
    const radius =
      blurScale !== undefined ? Math.max(0.5, grade.blur * blurScale) : grade.blur;
    parts.push(`blur(${radius.toFixed(2)}px)`);
  }
  return parts.join(" ");
}
