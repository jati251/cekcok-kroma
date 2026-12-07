import React, { useEffect, useMemo, useRef } from "react";
import { Film, Image as ImageIcon, Link2, Music, Type, VolumeX } from "lucide-react";
import { TimelineClip as ClipModel, Tool } from "../../../types/editor";
import { useEditorStore } from "../../../stores/useEditorStore";
import { formatDurationCompact } from "../../../utils/timecode";

interface TimelineClipProps {
  clip: ClipModel;
  trackId: string;
  isTrackLocked: boolean;
  isCompact: boolean;
  zoomLevel: number;
  isSelected: boolean;
  isPrimarySelected: boolean;
  activeTool: Tool;
  onClipPointerDown: (e: React.PointerEvent, clip: ClipModel, trackId: string) => void;
  onClipTrimStart: (
    e: React.PointerEvent,
    clip: ClipModel,
    trackId: string,
    edge: "left" | "right"
  ) => void;
  onClipContextMenu: (e: React.MouseEvent, clip: ClipModel) => void;
}

const BG_STYLES: Record<ClipModel["kind"], string> = {
  video: "bg-[#17223a] border-[#3b60a8]/55",
  audio: "bg-[#0d2720] border-[#1c8a6b]/55",
  image: "bg-[#2f2111] border-[#b47420]/55",
  text: "bg-[#25183b] border-[#7c4cc9]/55",
};

const HEADER_STYLES: Record<ClipModel["kind"], string> = {
  video: "bg-[#254587]/90",
  audio: "bg-[#0f6850]/90",
  image: "bg-[#995c16]/90",
  text: "bg-[#5e34a8]/90",
};

const MAX_WAVEFORM_CANVAS_CSS_W = 4096;

function ClipKindIcon({ kind }: { kind: ClipModel["kind"] }) {
  switch (kind) {
    case "video":
      return <Film size={9} className="shrink-0 opacity-80" aria-hidden="true" />;
    case "audio":
      return <Music size={9} className="shrink-0 opacity-80" aria-hidden="true" />;
    case "image":
      return <ImageIcon size={9} className="shrink-0 opacity-80" aria-hidden="true" />;
    case "text":
      return <Type size={9} className="shrink-0 opacity-80" aria-hidden="true" />;
  }
}

interface ClipWaveformCanvasProps {
  waveform: number[];
  sourceDuration: number;
  speed: number;
  trimIn: number;
  duration: number;
  widthPx: number;
}

/**
 * Lightweight HiDPI `<canvas>` audio waveform renderer.
 * Only redraws when waveform peaks, trim range, width, or track height changes.
 */
const ClipWaveformCanvas = React.memo(function ClipWaveformCanvas({
  waveform,
  sourceDuration,
  speed,
  trimIn,
  duration,
  widthPx,
}: ClipWaveformCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || waveform.length === 0) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const draw = () => {
      const parentH = canvas.parentElement?.clientHeight ?? 28;
      const cssH = Math.max(8, parentH);
      const cssW = Math.max(4, Math.min(MAX_WAVEFORM_CANVAS_CSS_W, Math.ceil(widthPx)));
      const dpr = Math.min(2, window.devicePixelRatio || 1);

      const targetW = Math.ceil(cssW * dpr);
      const targetH = Math.ceil(cssH * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cssW, cssH);

      const srcDur = Math.max(0.1, sourceDuration);
      const startRatio = Math.max(0, Math.min(1, trimIn / srcDur));
      const endRatio = Math.max(
        startRatio + 0.005,
        Math.min(1, (trimIn + duration * speed) / srcDur)
      );
      const startIdx = Math.floor(startRatio * waveform.length);
      const endIdx = Math.max(startIdx + 1, Math.ceil(endRatio * waveform.length));
      const sliceLen = endIdx - startIdx;
      if (sliceLen <= 0) return;

      ctx.fillStyle = "#34d399";

      // Downsample/upsample bars to fit canvas width crisply without overdrawing
      const barStep = cssW / sliceLen;
      if (barStep >= 1.25) {
        const barW = Math.max(1, barStep * 0.76);
        const barOffset = (barStep - barW) * 0.5;
        for (let i = 0; i < sliceLen; i++) {
          const amp = waveform[startIdx + i] ?? 0;
          const h = Math.max(cssH * 0.08, amp * cssH * 0.86);
          const y = (cssH - h) * 0.5;
          ctx.fillRect(i * barStep + barOffset, y, barW, h);
        }
      } else {
        // More peaks than pixels: compute max peak per pixel column
        const cols = Math.max(1, Math.floor(cssW / 2));
        const colW = cssW / cols;
        const barW = Math.max(1, colW * 0.76);
        for (let col = 0; col < cols; col++) {
          const s0 = startIdx + Math.floor((col / cols) * sliceLen);
          const s1 = Math.max(s0 + 1, startIdx + Math.floor(((col + 1) / cols) * sliceLen));
          let maxAmp = 0;
          for (let j = s0; j < s1 && j < waveform.length; j++) {
            const v = waveform[j];
            if (v > maxAmp) maxAmp = v;
          }
          const h = Math.max(cssH * 0.08, maxAmp * cssH * 0.86);
          const y = (cssH - h) * 0.5;
          ctx.fillRect(col * colW, y, barW, h);
        }
      }
    };

    draw();

    const parent = canvas.parentElement;
    if (!parent) return;
    const ro = new ResizeObserver(draw);
    ro.observe(parent);
    return () => ro.disconnect();
  }, [waveform, sourceDuration, speed, trimIn, duration, widthPx]);

  return (
    <canvas
      ref={canvasRef}
      className="absolute inset-0 w-full h-full pointer-events-none opacity-85"
    />
  );
});

export const TimelineClip = React.memo(function TimelineClip({
  clip,
  trackId,
  isTrackLocked,
  isCompact,
  zoomLevel,
  isSelected,
  isPrimarySelected,
  activeTool,
  onClipPointerDown,
  onClipTrimStart,
  onClipContextMenu,
}: TimelineClipProps) {
  const widthPx = Math.max(12, clip.duration * zoomLevel);
  const leftPx = clip.start * zoomLevel;

  const fadeInPx = Math.min(widthPx / 2, clip.transition.fadeIn * zoomLevel);
  const fadeOutPx = Math.min(widthPx / 2, clip.transition.fadeOut * zoomLevel);

  // Slice video thumbnails proportionally to the trimmed range
  const visibleThumbs = useMemo(() => {
    if (clip.kind !== "video" || !clip.thumbnails || clip.thumbnails.length === 0) {
      return null;
    }
    const thumbs = clip.thumbnails;
    const srcDur = Math.max(0.1, clip.sourceDuration);
    const startRatio = Math.max(0, Math.min(1, clip.trimIn / srcDur));
    const endRatio = Math.max(
      startRatio + 0.01,
      Math.min(1, (clip.trimIn + clip.duration * clip.speed) / srcDur)
    );
    const startIdx = Math.min(thumbs.length - 1, Math.floor(startRatio * thumbs.length));
    const endIdx = Math.max(
      startIdx + 1,
      Math.min(thumbs.length, Math.ceil(endRatio * thumbs.length))
    );
    return thumbs.slice(startIdx, endIdx);
  }, [clip.kind, clip.thumbnails, clip.sourceDuration, clip.speed, clip.trimIn, clip.duration]);

  const showDurationLabel = widthPx >= 90;

  return (
    <div
      data-clip-id={clip.id}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onClipContextMenu(e, clip);
      }}
      onPointerDown={(e) => {
        if (e.button === 2) {
          const st = useEditorStore.getState();
          if (!st.selectedClipIds.includes(clip.id)) {
            st.setSelectedClipId(clip.id);
          }
          return;
        }
        onClipPointerDown(e, clip, trackId);
      }}
      style={{
        transform: `translate3d(${leftPx}px, 0, 0)`,
        width: `${widthPx}px`,
      }}
      className={`group absolute left-0 top-[3px] bottom-[3px] rounded-[4px] border overflow-hidden select-none flex flex-col will-change-transform ${
        BG_STYLES[clip.kind]
      } ${
        isPrimarySelected
          ? "ring-1 ring-white border-white/90 z-20"
          : isSelected
          ? "ring-1 ring-[var(--accent-hover)] border-[var(--accent-hover)]/80 z-20"
          : "hover:brightness-110 z-10"
      } ${
        isTrackLocked
          ? "cursor-not-allowed opacity-75"
          : activeTool === "razor"
          ? "cursor-crosshair"
          : activeTool === "hand"
          ? "cursor-grab"
          : "cursor-default"
      }`}
    >
      {/* Compact Top Label Strip */}
      <div
        className={`${
          isCompact ? "h-[14px]" : "h-[16px]"
        } px-1.5 flex items-center justify-between gap-1 text-[9.5px] font-medium text-white/95 shrink-0 ${
          HEADER_STYLES[clip.kind]
        }`}
      >
        <div className="flex items-center gap-1 min-w-0">
          <ClipKindIcon kind={clip.kind} />
          {clip.linkedClipId && (
            <Link2 size={8} className="shrink-0 opacity-75" aria-hidden="true" />
          )}
          <span className="truncate leading-none">{clip.name}</span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {clip.speed !== 1 && (
            <span className="px-1 py-[1px] rounded-[3px] bg-black/40 font-mono text-[8px] leading-none">
              {clip.speed.toFixed(1)}x
            </span>
          )}
          {clip.muted && (
            <VolumeX size={8.5} className="text-red-200 shrink-0" aria-hidden="true" />
          )}
          {showDurationLabel && !isCompact && (
            <span
              data-clip-duration
              className="font-mono text-[8.5px] text-white/65 tabular-nums leading-none"
            >
              {formatDurationCompact(clip.duration)}
            </span>
          )}
        </div>
      </div>

      {/* Media Body */}
      <div className="flex-1 relative overflow-hidden min-h-0">
        {clip.kind === "video" && visibleThumbs && visibleThumbs.length > 0 && (
          <div className="absolute inset-0 flex opacity-75 pointer-events-none">
            {visibleThumbs.map((src, i) => (
              <img
                key={i}
                src={src}
                alt=""
                draggable={false}
                loading="lazy"
                className="h-full flex-1 object-cover min-w-0"
              />
            ))}
          </div>
        )}

        {clip.kind === "video" && (!visibleThumbs || visibleThumbs.length === 0) && clip.thumbnail && (
          <div className="absolute inset-0 flex opacity-65 pointer-events-none">
            <img
              src={clip.thumbnail}
              alt=""
              draggable={false}
              className="h-full w-full object-cover"
            />
          </div>
        )}

        {clip.kind === "image" && (clip.thumbnail || clip.src) && (
          <div className="absolute inset-0 flex opacity-80 pointer-events-none">
            <img
              src={clip.thumbnail || clip.src}
              alt=""
              draggable={false}
              className="h-full w-full object-cover"
            />
          </div>
        )}

        {clip.kind === "audio" && clip.waveform && clip.waveform.length > 0 && (
          <ClipWaveformCanvas
            waveform={clip.waveform}
            sourceDuration={clip.sourceDuration}
            speed={clip.speed}
            trimIn={clip.trimIn}
            duration={clip.duration}
            widthPx={widthPx}
          />
        )}

        {clip.kind === "text" && clip.textStyle && (
          <div className="absolute inset-0 px-1.5 flex items-center text-[9.5px] text-violet-100/90 font-medium truncate pointer-events-none">
            {clip.textStyle.text.replace(/\n/g, " · ")}
          </div>
        )}

        {/* Fade In / Out Visual Wedges */}
        {fadeInPx > 2 && (
          <svg
            className="absolute left-0 top-0 h-full pointer-events-none"
            style={{ width: `${fadeInPx}px` }}
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
          >
            <polygon points="0,0 100,0 0,100" fill="rgba(0,0,0,0.48)" />
            <line
              x1="0"
              y1="100"
              x2="100"
              y2="0"
              stroke="rgba(255,255,255,0.7)"
              strokeWidth="2"
            />
          </svg>
        )}
        {fadeOutPx > 2 && (
          <svg
            className="absolute right-0 top-0 h-full pointer-events-none"
            style={{ width: `${fadeOutPx}px` }}
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
          >
            <polygon points="0,0 100,0 100,100" fill="rgba(0,0,0,0.48)" />
            <line
              x1="0"
              y1="0"
              x2="100"
              y2="100"
              stroke="rgba(255,255,255,0.7)"
              strokeWidth="2"
            />
          </svg>
        )}
      </div>

      {/* Crisp Edge Trim Handles */}
      {activeTool === "selection" && !isTrackLocked && (
        <>
          <div
            onPointerDown={(e) => {
              e.stopPropagation();
              onClipTrimStart(e, clip, trackId, "left");
            }}
            className="absolute left-0 top-0 bottom-0 w-[7px] cursor-ew-resize hover:bg-white/40 active:bg-white/60 transition-colors z-30 flex items-center justify-center"
          >
            <span className="w-[1.5px] h-3 rounded-full bg-white/0 group-hover:bg-white/60 transition-colors" />
          </div>
          <div
            onPointerDown={(e) => {
              e.stopPropagation();
              onClipTrimStart(e, clip, trackId, "right");
            }}
            className="absolute right-0 top-0 bottom-0 w-[7px] cursor-ew-resize hover:bg-white/40 active:bg-white/60 transition-colors z-30 flex items-center justify-center"
          >
            <span className="w-[1.5px] h-3 rounded-full bg-white/0 group-hover:bg-white/60 transition-colors" />
          </div>
        </>
      )}
    </div>
  );
});
