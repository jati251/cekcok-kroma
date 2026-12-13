import React, { useCallback, useEffect, useRef } from "react";
import { computeRulerStep } from "../utils/snapHelper";
import { formatRulerLabel } from "../../../utils/timecode";
import { useEditorStore } from "../../../stores/useEditorStore";

interface TimelineRulerCanvasProps {
  scrollRef: React.RefObject<HTMLDivElement | null>;
  zoomLevel: number;
  timelineDuration: number;
  contentWidthPx: number;
  inPoint: number | null;
  outPoint: number | null;
  trackHeaderWidth: number;
  onPointerDown: (e: React.PointerEvent) => void;
}

const RULER_HEIGHT_PX = 24;
const MONO_FONT =
  '9px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace';

/**
 * Sticky HiDPI Canvas time ruler that only paints ticks and In/Out highlights
 * inside the visible horizontal viewport `[scrollLeft, scrollLeft + viewportWidth]`.
 * Zero DOM tick nodes and zero React re-renders while scrolling.
 */
export const TimelineRulerCanvas = React.memo(function TimelineRulerCanvas({
  scrollRef,
  zoomLevel,
  timelineDuration,
  contentWidthPx,
  inPoint,
  outPoint,
  trackHeaderWidth,
  onPointerDown,
}: TimelineRulerCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cachedSizeRef = useRef({ width: 0, dpr: 0 });
  const studioTheme = useEditorStore((s) => s.studioTheme);
  const themeColorsRef = useRef({
    accent: "#6366f1",
    accentSoft: "rgba(99, 102, 241, 0.18)",
  });

  const propsRef = useRef({
    zoomLevel,
    timelineDuration,
    contentWidthPx,
    inPoint,
    outPoint,
    trackHeaderWidth,
  });
  propsRef.current = {
    zoomLevel,
    timelineDuration,
    contentWidthPx,
    inPoint,
    outPoint,
    trackHeaderWidth,
  };

  const paint = useCallback(() => {
    const canvas = canvasRef.current;
    const scroller = scrollRef.current;
    if (!canvas || !scroller) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const {
      zoomLevel: z,
      timelineDuration: dur,
      contentWidthPx: contentW,
      inPoint: inPt,
      outPoint: outPt,
      trackHeaderWidth: hdrW,
    } = propsRef.current;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const laneW = Math.max(1, scroller.clientWidth - hdrW);
    const cssW = Math.max(1, Math.min(contentW, laneW));
    const cssH = RULER_HEIGHT_PX;

    if (cssW !== cachedSizeRef.current.width || dpr !== cachedSizeRef.current.dpr) {
      cachedSizeRef.current = { width: cssW, dpr };
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;
      canvas.width = Math.ceil(cssW * dpr);
      canvas.height = Math.ceil(cssH * dpr);
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    const scrollLeft = scroller.scrollLeft;

    // Use cached theme accent colors (avoids synchronous getComputedStyle on every scroll frame)
    const { accent: accentColor, accentSoft: accentSoftColor } = themeColorsRef.current;

    // 1. In/Out Range Highlight
    if (inPt !== null && outPt !== null && outPt > inPt) {
      const rawX1 = inPt * z - scrollLeft;
      const rawX2 = outPt * z - scrollLeft;
      const x1 = Math.max(0, rawX1);
      const x2 = Math.min(cssW, rawX2);
      if (x2 > x1) {
        ctx.fillStyle = accentSoftColor;
        ctx.fillRect(x1, 0, x2 - x1, cssH);
      }
    }
    if (inPt !== null) {
      const ix = inPt * z - scrollLeft;
      if (ix >= -2 && ix <= cssW + 2) {
        ctx.fillStyle = accentColor;
        ctx.fillRect(Math.round(ix), 0, 2, cssH);
      }
    }
    if (outPt !== null) {
      const ox = outPt * z - scrollLeft;
      if (ox >= -2 && ox <= cssW + 2) {
        ctx.fillStyle = accentColor;
        ctx.fillRect(Math.round(ox), 0, 2, cssH);
      }
    }

    // 2. Adaptive Major & Minor Ticks (only within visible viewport)
    const { major: majorStep, minor: minorStep } = computeRulerStep(z);
    const subCount = Math.max(1, Math.round(majorStep / minorStep));

    // Include a small left buffer so labels starting just off-screen still paint smoothly
    const visibleStartSec = Math.max(0, (scrollLeft - 80) / z);
    const visibleEndSec = Math.min(dur, (scrollLeft + cssW + 40) / z);

    const firstMajorIdx = Math.max(0, Math.floor(visibleStartSec / majorStep));
    const lastMajorIdx = Math.ceil(visibleEndSec / majorStep);

    // Batch minor ticks
    ctx.fillStyle = "rgba(255, 255, 255, 0.10)";
    for (let k = firstMajorIdx; k <= lastMajorIdx; k++) {
      const majorT = Math.round(k * majorStep * 1000) / 1000;
      if (majorT > dur + 0.0001) break;
      for (let i = 1; i < subCount; i++) {
        const mt = Math.round((majorT + i * minorStep) * 1000) / 1000;
        if (mt > dur) break;
        const mx = mt * z - scrollLeft;
        if (mx >= -1 && mx <= cssW + 1) {
          ctx.fillRect(Math.round(mx), cssH - 4, 1, 4);
        }
      }
    }

    // Batch major ticks + labels
    ctx.font = MONO_FONT;
    ctx.textBaseline = "top";
    for (let k = firstMajorIdx; k <= lastMajorIdx; k++) {
      const majorT = Math.round(k * majorStep * 1000) / 1000;
      if (majorT > dur + 0.0001) break;
      const x = majorT * z - scrollLeft;
      if (x < -80 || x > cssW + 20) continue;

      ctx.fillStyle = "rgba(255, 255, 255, 0.20)";
      ctx.fillRect(Math.round(x), cssH - 7, 1, 7);

      ctx.fillStyle = "#71717a";
      ctx.fillText(formatRulerLabel(majorT, majorStep), Math.round(x) + 4, 3);
    }
  }, [scrollRef]);

  // Attach scroll & resize listeners once per scrollRef
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;

    let rafId: number | null = null;
    const schedulePaint = () => {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        paint();
      });
    };

    paint();
    scroller.addEventListener("scroll", schedulePaint, { passive: true });
    const ro = new ResizeObserver(schedulePaint);
    ro.observe(scroller);

    return () => {
      scroller.removeEventListener("scroll", schedulePaint);
      ro.disconnect();
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [scrollRef, paint]);

  // Refresh cached CSS theme variables only when studioTheme changes
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const computed = getComputedStyle(canvas);
    themeColorsRef.current = {
      accent: computed.getPropertyValue("--accent").trim() || "#6366f1",
      accentSoft:
        computed.getPropertyValue("--accent-soft").trim() || "rgba(99, 102, 241, 0.18)",
    };
    paint();
  }, [studioTheme, paint]);

  // Repaint immediately when zoom, duration, or In/Out points change
  useEffect(() => {
    paint();
  }, [paint, zoomLevel, timelineDuration, contentWidthPx, inPoint, outPoint, trackHeaderWidth]);

  return (
    <div
      className="flex-1 relative cursor-pointer select-none"
      onPointerDown={onPointerDown}
    >
      <canvas
        ref={canvasRef}
        style={{ left: `${trackHeaderWidth}px` }}
        className="sticky top-0 block h-[24px] pointer-events-none"
      />
    </div>
  );
});
