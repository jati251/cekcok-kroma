import { ClipTextStyle, ClipTransform, ProjectSettings, TimelineClip } from "../types/editor";
import { hexToRgba } from "./mediaUtils";

export interface DrawTextStyleOptions {
  /** Optional clip transform applied around the canvas center before drawing */
  transform?: ClipTransform;
  /** Logical stage width (used with `transform`) */
  canvasWidth?: number;
  /** Logical stage height (used with `transform`) */
  canvasHeight?: number;
  /** Optional layer opacity 0..1 */
  opacity?: number;
  /** Override whether drop shadow is rendered (defaults to `style.shadow`) */
  enableShadow?: boolean;
}

export interface RasterizeTextCanvasOptions {
  /** Whether to draw the drop shadow (defaults to `style.shadow`) */
  enableShadow?: boolean;
  /** Desired pixel rasterization scale (clamped to maxTextureSize) */
  pixelScale?: number;
  /** Maximum GPU texture dimension in pixels (defaults to 4096) */
  maxTextureSize?: number;
  /** Optional existing canvas to reuse in-place */
  existingCanvas?: HTMLCanvasElement;
  /** Optional pre-created Canvas2D context used for text measurement */
  measureCtx?: CanvasRenderingContext2D | null;
}

export interface RasterizedTextCanvas {
  canvas: HTMLCanvasElement;
  logicalW: number;
  logicalH: number;
  anchorOffsetX: number;
  anchorOffsetY: number;
}

interface TextLayoutMetrics {
  fontSpec: string;
  lines: string[];
  lineHeight: number;
  totalH: number;
  maxLineW: number;
  hasBg: boolean;
  padX: number;
  padY: number;
  boxW: number;
  boxH: number;
}

function measureTextLayout(
  ctx: CanvasRenderingContext2D,
  style: ClipTextStyle
): TextLayoutMetrics {
  const fontSpec = `${style.fontWeight} ${style.fontSize}px ${style.fontFamily}`;
  ctx.font = fontSpec;

  const lines = style.text.split("\n");
  const lineHeight = style.fontSize * 1.24;
  const totalH = Math.max(lineHeight, lines.length * lineHeight);

  let maxLineW = 0;
  for (let i = 0; i < lines.length; i++) {
    const w = ctx.measureText(lines[i]).width;
    if (w > maxLineW) maxLineW = w;
  }

  const hasBg = style.backgroundOpacity > 0;
  const padX = hasBg ? style.fontSize * 0.45 : 0;
  const padY = hasBg ? style.fontSize * 0.25 : 0;
  const boxW = Math.max(2, maxLineW + padX * 2);
  const boxH = Math.max(2, totalH + padY * 2);

  return {
    fontSpec,
    lines,
    lineHeight,
    totalH,
    maxLineW,
    hasBg,
    padX,
    padY,
    boxW,
    boxH,
  };
}

function drawMeasuredTextAtOrigin(
  ctx: CanvasRenderingContext2D,
  style: ClipTextStyle,
  metrics: TextLayoutMetrics,
  useShadow: boolean
): void {
  const { fontSpec, lines, lineHeight, totalH, hasBg, padX, boxW, boxH } = metrics;

  if (hasBg) {
    let boxX = -boxW / 2;
    if (style.align === "left") boxX = -padX;
    else if (style.align === "right") boxX = -boxW + padX;

    const radius = Math.min(24, style.fontSize * 0.25);
    ctx.fillStyle = hexToRgba(style.backgroundColor, style.backgroundOpacity);
    ctx.beginPath();
    if (typeof ctx.roundRect === "function") {
      ctx.roundRect(boxX, -boxH / 2, boxW, boxH, radius);
    } else {
      ctx.rect(boxX, -boxH / 2, boxW, boxH);
    }
    ctx.fill();
  }

  if (useShadow) {
    ctx.shadowColor = "rgba(0, 0, 0, 0.72)";
    ctx.shadowBlur = Math.max(4, style.fontSize * 0.14);
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = Math.max(2, style.fontSize * 0.05);
  }

  ctx.font = fontSpec;
  ctx.fillStyle = style.color;
  ctx.textBaseline = "middle";
  ctx.textAlign = style.align;

  for (let i = 0; i < lines.length; i++) {
    const ly = -totalH / 2 + lineHeight * (i + 0.5);
    ctx.fillText(lines[i], 0, ly);
  }
}

/**
 * Draws a styled multiline text layer (with optional background pill, drop shadow,
 * opacity, and clip transform) directly onto a Canvas2D context.
 */
export function drawTextStyleToContext(
  ctx: CanvasRenderingContext2D,
  style: ClipTextStyle,
  options?: DrawTextStyleOptions
): void {
  if (!style.text.trim()) return;

  const useShadow = options?.enableShadow ?? style.shadow;

  ctx.save();
  if (options?.opacity !== undefined) {
    ctx.globalAlpha = options.opacity;
  }

  if (options?.transform) {
    const { x, y, scale, rotation, flipH, flipV } = options.transform;
    const scaleFactor = scale / 100;
    const stageW = options.canvasWidth ?? 0;
    const stageH = options.canvasHeight ?? 0;

    ctx.translate(stageW / 2 + x, stageH / 2 + y);
    if (rotation !== 0) ctx.rotate((rotation * Math.PI) / 180);
    ctx.scale(scaleFactor * (flipH ? -1 : 1), scaleFactor * (flipV ? -1 : 1));
  }

  const metrics = measureTextLayout(ctx, style);
  drawMeasuredTextAtOrigin(ctx, style, metrics, useShadow);
  ctx.restore();
}

/**
 * Rasterizes a styled text clip into a tightly-bounded transparent offscreen canvas
 * suitable for WebGL texture upload or cached Canvas2D blitting.
 */
export function rasterizeTextClipToCanvas(
  style: ClipTextStyle,
  options?: RasterizeTextCanvasOptions
): RasterizedTextCanvas | null {
  if (!style.text.trim()) return null;

  const useShadow = options?.enableShadow ?? style.shadow;
  const pixelScale = options?.pixelScale ?? 1;
  const maxTextureSize = options?.maxTextureSize ?? 4096;

  let mCtx = options?.measureCtx ?? null;
  if (!mCtx) {
    const tmp = document.createElement("canvas");
    tmp.width = 4;
    tmp.height = 4;
    mCtx = tmp.getContext("2d");
  }
  if (!mCtx) return null;

  const metrics = measureTextLayout(mCtx, style);
  const shadowMargin = useShadow ? Math.ceil(Math.max(8, style.fontSize * 0.35)) : 4;

  const logicalW = metrics.boxW + shadowMargin * 2;
  const logicalH = metrics.boxH + shadowMargin * 2;

  const maxDim = Math.max(logicalW, logicalH);
  const clampedPixelScale =
    maxDim * pixelScale > maxTextureSize ? maxTextureSize / maxDim : pixelScale;

  const pixelW = Math.max(2, Math.ceil(logicalW * clampedPixelScale));
  const pixelH = Math.max(2, Math.ceil(logicalH * clampedPixelScale));

  const canvas = options?.existingCanvas ?? document.createElement("canvas");
  if (canvas.width !== pixelW || canvas.height !== pixelH) {
    canvas.width = pixelW;
    canvas.height = pixelH;
  }

  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  let originX = shadowMargin + metrics.boxW / 2;
  if (style.align === "left") {
    originX = shadowMargin + metrics.padX;
  } else if (style.align === "right") {
    originX = shadowMargin + metrics.boxW - metrics.padX;
  }
  const originY = shadowMargin + metrics.boxH / 2;

  ctx.clearRect(0, 0, pixelW, pixelH);
  ctx.save();
  ctx.scale(clampedPixelScale, clampedPixelScale);
  ctx.translate(originX, originY);
  drawMeasuredTextAtOrigin(ctx, style, metrics, useShadow);
  ctx.restore();

  let anchorOffsetX = 0;
  if (style.align === "left") {
    anchorOffsetX = metrics.maxLineW / 2;
  } else if (style.align === "right") {
    anchorOffsetX = -metrics.maxLineW / 2;
  }

  return {
    canvas,
    logicalW,
    logicalH,
    anchorOffsetX,
    anchorOffsetY: 0,
  };
}

/**
 * Rasterizes a text clip to a pixel-exact full-canvas transparent PNG matching the compositor.
 * Used by native FFmpeg export so exact fonts, emoji, multiline alignment, rounded pill box,
 * drop shadow, scale, and rotation match preview identically across every FFmpeg build.
 */
export async function rasterizeTextClipToPng(
  clip: TimelineClip,
  project: ProjectSettings,
  exportWidth: number,
  exportHeight: number
): Promise<Uint8Array | null> {
  const style = clip.textStyle;
  if (!style || !style.text.trim()) return null;

  const canvas = document.createElement("canvas");
  canvas.width = exportWidth;
  canvas.height = exportHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const scaleX = exportWidth / Math.max(1, project.width);
  const scaleY = exportHeight / Math.max(1, project.height);

  ctx.save();
  ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
  drawTextStyleToContext(ctx, style, {
    transform: clip.transform,
    canvasWidth: project.width,
    canvasHeight: project.height,
  });
  ctx.restore();

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((b) => resolve(b), "image/png")
  );
  if (!blob) return null;
  return new Uint8Array(await blob.arrayBuffer());
}
