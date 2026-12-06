import React from "react";
import * as ContextMenu from "@radix-ui/react-context-menu";
import { Link2, VolumeX } from "lucide-react";
import { TimelineClip as ClipModel, Tool } from "../../../types/editor";
import { useEditorStore } from "../../../stores/useEditorStore";

interface TimelineClipProps {
  clip: ClipModel;
  zoomLevel: number;
  isSelected: boolean;
  isDragging: boolean;
  dragDeltaPx: number;
  activeTool: Tool;
  onPointerDown: (e: React.PointerEvent) => void;
  onTrimStart: (e: React.PointerEvent, edge: "left" | "right") => void;
}

const ctxContentCls =
  "z-50 min-w-[180px] bg-[#1e1e23] border border-[#32323a] rounded-[3px] p-1 shadow-2xl text-[11px] text-zinc-200 select-none";
const ctxItemCls =
  "flex items-center justify-between gap-4 px-2 py-1 rounded-[2px] outline-none cursor-default hover:bg-[#2d5da8] hover:text-white";
const ctxSepCls = "h-[1px] bg-[#2c2c34] my-1";

export const TimelineClip = React.memo(function TimelineClip({
  clip,
  zoomLevel,
  isSelected,
  isDragging,
  dragDeltaPx,
  activeTool,
  onPointerDown,
  onTrimStart,
}: TimelineClipProps) {
  const splitAtPlayhead = useEditorStore((s) => s.splitAtPlayhead);
  const duplicateClip = useEditorStore((s) => s.duplicateClip);
  const updateClip = useEditorStore((s) => s.updateClip);
  const resetClipEffects = useEditorStore((s) => s.resetClipEffects);
  const deleteClip = useEditorStore((s) => s.deleteClip);
  const rippleDeleteClip = useEditorStore((s) => s.rippleDeleteClip);
  const setSelectedClipId = useEditorStore((s) => s.setSelectedClipId);

  const widthPx = Math.max(12, clip.duration * zoomLevel);
  const leftPx = clip.start * zoomLevel + (isDragging ? dragDeltaPx : 0);

  const fadeInPx = Math.min(widthPx / 2, clip.transition.fadeIn * zoomLevel);
  const fadeOutPx = Math.min(widthPx / 2, clip.transition.fadeOut * zoomLevel);

  const bgStyles: Record<ClipModel["kind"], string> = {
    video: "bg-[#1c3454] border-[#3b82f6]/55",
    audio: "bg-[#0d352a] border-[#10b981]/55",
    image: "bg-[#422a10] border-[#f59e0b]/55",
    text: "bg-[#311b54] border-[#8b5cf6]/55",
  };

  const headerStyles: Record<ClipModel["kind"], string> = {
    video: "bg-[#255499]",
    audio: "bg-[#0e7052]",
    image: "bg-[#9c5a12]",
    text: "bg-[#5f34a6]",
  };

  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>
        <div
          onPointerDown={(e) => {
            if (e.button === 2) {
              setSelectedClipId(clip.id);
              return;
            }
            onPointerDown(e);
          }}
          style={{
            left: `${leftPx}px`,
            width: `${widthPx}px`,
          }}
          className={`absolute top-[3px] bottom-[3px] rounded-[2px] border overflow-hidden select-none flex flex-col ${
            bgStyles[clip.kind]
          } ${
            isSelected
              ? "ring-1 ring-white border-white z-20"
              : "hover:brightness-110 z-10"
          } ${isDragging ? "opacity-80 z-30" : ""} ${
            activeTool === "razor"
              ? "cursor-crosshair"
              : activeTool === "hand"
              ? "cursor-grab"
              : "cursor-default"
          }`}
        >
          {/* Top Label Strip */}
          <div
            className={`h-[15px] px-1 flex items-center justify-between gap-1 text-[9px] font-medium text-zinc-100 shrink-0 ${
              headerStyles[clip.kind]
            }`}
          >
            <div className="flex items-center gap-1 min-w-0">
              {clip.linkedClipId && <Link2 size={8} className="shrink-0 opacity-75" />}
              <span className="truncate">{clip.name}</span>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              {clip.speed !== 1 && (
                <span className="px-0.5 bg-black/35 font-mono text-[8px]">
                  {clip.speed.toFixed(1)}x
                </span>
              )}
              {clip.muted && <VolumeX size={8} className="text-red-200" />}
            </div>
          </div>

          {/* Body */}
          <div className="flex-1 relative overflow-hidden">
            {clip.kind === "video" && clip.thumbnails && clip.thumbnails.length > 0 && (
              <div className="absolute inset-0 flex opacity-65 pointer-events-none">
                {clip.thumbnails.map((src, i) => (
                  <img
                    key={i}
                    src={src}
                    alt=""
                    draggable={false}
                    className="h-full flex-1 object-cover min-w-0"
                  />
                ))}
              </div>
            )}

            {clip.kind === "image" && clip.thumbnail && (
              <div className="absolute inset-0 flex opacity-70 pointer-events-none">
                <img
                  src={clip.thumbnail}
                  alt=""
                  draggable={false}
                  className="h-full w-full object-cover"
                />
              </div>
            )}

            {clip.kind === "audio" && clip.waveform && clip.waveform.length > 0 && (
              <svg
                viewBox={`0 0 ${clip.waveform.length} 100`}
                preserveAspectRatio="none"
                className="absolute inset-0 w-full h-full pointer-events-none opacity-80"
              >
                {clip.waveform.map((amp, i) => {
                  const h = Math.max(8, amp * 88);
                  return (
                    <rect
                      key={i}
                      x={i + 0.15}
                      y={50 - h / 2}
                      width={0.7}
                      height={h}
                      fill="#34d399"
                    />
                  );
                })}
              </svg>
            )}

            {clip.kind === "text" && clip.textStyle && (
              <div className="absolute inset-0 px-1.5 flex items-center text-[9px] text-violet-100/90 truncate pointer-events-none">
                {clip.textStyle.text}
              </div>
            )}

            {fadeInPx > 2 && (
              <svg
                className="absolute left-0 top-0 h-full pointer-events-none"
                style={{ width: `${fadeInPx}px` }}
                viewBox="0 0 100 100"
                preserveAspectRatio="none"
              >
                <polygon points="0,0 100,0 0,100" fill="rgba(0,0,0,0.45)" />
                <line
                  x1="0"
                  y1="100"
                  x2="100"
                  y2="0"
                  stroke="rgba(255,255,255,0.65)"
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
                <polygon points="0,0 100,0 100,100" fill="rgba(0,0,0,0.45)" />
                <line
                  x1="0"
                  y1="0"
                  x2="100"
                  y2="100"
                  stroke="rgba(255,255,255,0.65)"
                  strokeWidth="2"
                />
              </svg>
            )}
          </div>

          {/* Edge Trim Handles */}
          {activeTool === "selection" && (
            <>
              <div
                onPointerDown={(e) => {
                  e.stopPropagation();
                  onTrimStart(e, "left");
                }}
                className="absolute left-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-white/40 z-30"
              />
              <div
                onPointerDown={(e) => {
                  e.stopPropagation();
                  onTrimStart(e, "right");
                }}
                className="absolute right-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-white/40 z-30"
              />
            </>
          )}
        </div>
      </ContextMenu.Trigger>

      {/* Native Right-Click Clip Context Menu */}
      <ContextMenu.Portal>
        <ContextMenu.Content className={ctxContentCls}>
          <ContextMenu.Item className={ctxItemCls} onSelect={() => splitAtPlayhead()}>
            <span>Split at Playhead</span>
            <span className="text-[10px] text-zinc-500 font-mono">Ctrl+K</span>
          </ContextMenu.Item>
          <ContextMenu.Item
            className={ctxItemCls}
            onSelect={() => duplicateClip(clip.id)}
          >
            <span>Duplicate</span>
            <span className="text-[10px] text-zinc-500 font-mono">Ctrl+D</span>
          </ContextMenu.Item>
          <ContextMenu.Separator className={ctxSepCls} />
          {(clip.kind === "audio" || clip.kind === "video") && (
            <ContextMenu.Item
              className={ctxItemCls}
              onSelect={() => updateClip(clip.id, { muted: !clip.muted }, true)}
            >
              <span>{clip.muted ? "Unmute Clip" : "Mute Clip"}</span>
            </ContextMenu.Item>
          )}
          <ContextMenu.Item
            className={ctxItemCls}
            onSelect={() => resetClipEffects(clip.id)}
          >
            <span>Reset Effects</span>
          </ContextMenu.Item>
          <ContextMenu.Separator className={ctxSepCls} />
          <ContextMenu.Item
            className={ctxItemCls}
            onSelect={() => deleteClip(clip.id)}
          >
            <span>Delete</span>
            <span className="text-[10px] text-zinc-500 font-mono">Del</span>
          </ContextMenu.Item>
          <ContextMenu.Item
            className="flex items-center justify-between gap-4 px-2 py-1 rounded-[2px] outline-none cursor-default text-red-400 hover:bg-red-600 hover:text-white"
            onSelect={() => rippleDeleteClip(clip.id)}
          >
            <span>Ripple Delete</span>
            <span className="text-[10px] opacity-75 font-mono">Shift+Del</span>
          </ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
});
