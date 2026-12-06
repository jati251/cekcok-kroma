import React, { useMemo } from "react";
import * as ContextMenu from "@radix-ui/react-context-menu";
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
  isDragging: boolean;
  isTrimming: boolean;
  isHiddenByCrossTrackDrag: boolean;
  previewStart?: number;
  previewDuration?: number;
  previewTrimIn?: number;
  activeTool: Tool;
  onClipPointerDown: (e: React.PointerEvent, clip: ClipModel, trackId: string) => void;
  onClipTrimStart: (
    e: React.PointerEvent,
    clip: ClipModel,
    trackId: string,
    edge: "left" | "right"
  ) => void;
}

const ctxContentCls =
  "z-50 min-w-[204px] bg-[var(--panel-elevated)] border border-[var(--panel-border-strong)] rounded-md p-1 shadow-xl text-[11px] text-zinc-200 select-none";
const ctxItemCls =
  "flex items-center justify-between gap-4 px-2 py-1 rounded-[4px] outline-none cursor-pointer hover:bg-[var(--accent)] hover:text-white transition-colors";
const ctxSepCls = "h-[1px] bg-[var(--panel-border)] my-1";

const SPEED_OPTIONS = [0.5, 1, 1.5, 2] as const;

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

export const TimelineClip = React.memo(function TimelineClip({
  clip,
  trackId,
  isTrackLocked,
  isCompact,
  zoomLevel,
  isSelected,
  isPrimarySelected,
  isDragging,
  isTrimming,
  isHiddenByCrossTrackDrag,
  previewStart,
  previewDuration,
  previewTrimIn,
  activeTool,
  onClipPointerDown,
  onClipTrimStart,
}: TimelineClipProps) {
  const effectiveStart = previewStart ?? clip.start;
  const effectiveDuration = previewDuration ?? clip.duration;
  const effectiveTrimIn = previewTrimIn ?? clip.trimIn;

  const widthPx = Math.max(12, effectiveDuration * zoomLevel);
  const leftPx = effectiveStart * zoomLevel;

  const fadeInPx = Math.min(widthPx / 2, clip.transition.fadeIn * zoomLevel);
  const fadeOutPx = Math.min(widthPx / 2, clip.transition.fadeOut * zoomLevel);

  // Slice audio waveform to match [effectiveTrimIn, effectiveTrimIn + effectiveDuration * speed]
  const waveformData = useMemo(() => {
    if (clip.kind !== "audio" || !clip.waveform || clip.waveform.length === 0) {
      return null;
    }
    const full = clip.waveform;
    const srcDur = Math.max(0.1, clip.sourceDuration);
    const startRatio = Math.max(0, Math.min(1, effectiveTrimIn / srcDur));
    const endRatio = Math.max(
      startRatio + 0.01,
      Math.min(1, (effectiveTrimIn + effectiveDuration * clip.speed) / srcDur)
    );
    const startIdx = Math.floor(startRatio * full.length);
    const endIdx = Math.max(startIdx + 1, Math.ceil(endRatio * full.length));
    const slice = full.slice(startIdx, endIdx);

    let d = "";
    for (let i = 0; i < slice.length; i++) {
      const h = Math.max(8, slice[i] * 86);
      const y = (50 - h / 2).toFixed(1);
      const x = (i + 0.12).toFixed(2);
      d += `M${x},${y}h0.76v${h.toFixed(1)}h-0.76z`;
    }
    return { path: d, count: slice.length };
  }, [clip.kind, clip.waveform, clip.sourceDuration, clip.speed, effectiveTrimIn, effectiveDuration]);

  // Slice video thumbnails proportionally to the trimmed range
  const visibleThumbs = useMemo(() => {
    if (clip.kind !== "video" || !clip.thumbnails || clip.thumbnails.length === 0) {
      return null;
    }
    const thumbs = clip.thumbnails;
    const srcDur = Math.max(0.1, clip.sourceDuration);
    const startRatio = Math.max(0, Math.min(1, effectiveTrimIn / srcDur));
    const endRatio = Math.max(
      startRatio + 0.01,
      Math.min(1, (effectiveTrimIn + effectiveDuration * clip.speed) / srcDur)
    );
    const startIdx = Math.min(thumbs.length - 1, Math.floor(startRatio * thumbs.length));
    const endIdx = Math.max(startIdx + 1, Math.min(thumbs.length, Math.ceil(endRatio * thumbs.length)));
    return thumbs.slice(startIdx, endIdx);
  }, [clip.kind, clip.thumbnails, clip.sourceDuration, clip.speed, effectiveTrimIn, effectiveDuration]);

  const showDurationLabel = widthPx >= 90;

  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>
        <div
          data-clip-id={clip.id}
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
          } ${isHiddenByCrossTrackDrag ? "opacity-25 border-dashed" : isDragging || isTrimming ? "opacity-90 z-30 shadow-lg" : ""} ${
            isTrackLocked ? "cursor-not-allowed opacity-75" : activeTool === "razor" ? "cursor-crosshair" : activeTool === "hand" ? "cursor-grab" : "cursor-default"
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
              {clip.linkedClipId && <Link2 size={8} className="shrink-0 opacity-75" aria-hidden="true" />}
              <span className="truncate leading-none">{clip.name}</span>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              {clip.speed !== 1 && (
                <span className="px-1 py-[1px] rounded-[3px] bg-black/40 font-mono text-[8px] leading-none">
                  {clip.speed.toFixed(1)}x
                </span>
              )}
              {clip.muted && <VolumeX size={8.5} className="text-red-200 shrink-0" aria-hidden="true" />}
              {showDurationLabel && !isCompact && (
                <span className="font-mono text-[8.5px] text-white/65 tabular-nums leading-none">
                  {formatDurationCompact(effectiveDuration)}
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

            {clip.kind === "audio" && waveformData && (
              <svg
                viewBox={`0 0 ${waveformData.count} 100`}
                preserveAspectRatio="none"
                className="absolute inset-0 w-full h-full pointer-events-none opacity-85"
              >
                <path d={waveformData.path} fill="#34d399" />
              </svg>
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
      </ContextMenu.Trigger>

      {/* Pro NLE Clip Context Menu */}
      <ContextMenu.Portal>
        <ContextMenu.Content className={ctxContentCls}>
          <ContextMenu.Item
            className={ctxItemCls}
            onSelect={() => useEditorStore.getState().splitAtPlayhead()}
          >
            <span>Split at Playhead</span>
            <span className="text-[10px] text-zinc-400 font-mono">⌘B</span>
          </ContextMenu.Item>
          <ContextMenu.Item
            className={ctxItemCls}
            onSelect={() => useEditorStore.getState().duplicateClip(clip.id)}
          >
            <span>Duplicate</span>
            <span className="text-[10px] text-zinc-400 font-mono">⌘D</span>
          </ContextMenu.Item>

          {clip.linkedClipId && (
            <ContextMenu.Item
              className={ctxItemCls}
              onSelect={() => useEditorStore.getState().unlinkClip(clip.id)}
            >
              <span>Unlink Audio / Video</span>
            </ContextMenu.Item>
          )}

          <ContextMenu.Separator className={ctxSepCls} />

          {/* Quick Speed Presets */}
          {(clip.kind === "video" || clip.kind === "audio") && (
            <div className="px-2 py-1 flex items-center justify-between gap-2">
              <span className="text-[10px] text-zinc-400">Speed</span>
              <div className="flex items-center gap-0.5">
                {SPEED_OPTIONS.map((spd) => {
                  const active = Math.abs(clip.speed - spd) < 0.05;
                  return (
                    <button
                      key={spd}
                      type="button"
                      onClick={() =>
                        useEditorStore.getState().updateClip(clip.id, { speed: spd }, true)
                      }
                      className={`px-1.5 py-0.5 rounded-[3px] font-mono text-[9.5px] cursor-pointer transition-colors ${
                        active
                          ? "bg-[var(--accent)] text-white"
                          : "bg-[var(--panel-input)] text-zinc-300 hover:bg-white/10"
                      }`}
                    >
                      {spd}x
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {(clip.kind === "audio" || clip.kind === "video") && (
            <ContextMenu.Item
              className={ctxItemCls}
              onSelect={() =>
                useEditorStore.getState().updateClip(clip.id, { muted: !clip.muted }, true)
              }
            >
              <span>{clip.muted ? "Unmute Clip" : "Mute Clip"}</span>
            </ContextMenu.Item>
          )}

          <ContextMenu.Item
            className={ctxItemCls}
            onSelect={() => useEditorStore.getState().resetClipEffects(clip.id)}
          >
            <span>Reset Effects &amp; Speed</span>
          </ContextMenu.Item>

          <ContextMenu.Separator className={ctxSepCls} />

          <ContextMenu.Item
            className={ctxItemCls}
            onSelect={() => useEditorStore.getState().deleteClip(clip.id)}
          >
            <span>Delete</span>
            <span className="text-[10px] text-zinc-400 font-mono">Del</span>
          </ContextMenu.Item>
          <ContextMenu.Item
            className="flex items-center justify-between gap-4 px-2 py-1 rounded-[4px] outline-none cursor-pointer text-red-400 hover:bg-red-600 hover:text-white transition-colors"
            onSelect={() => useEditorStore.getState().rippleDeleteClip(clip.id)}
          >
            <span>Ripple Delete</span>
            <span className="text-[10px] opacity-75 font-mono">⇧Del</span>
          </ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
});
