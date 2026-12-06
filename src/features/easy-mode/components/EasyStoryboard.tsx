import { useEffect, useMemo, useRef, useState } from "react";
import { Film, GripVertical, Image as ImageIcon, Music, Plus, Type } from "lucide-react";
import { useEditorStore } from "../../../stores/useEditorStore";
import { getLivePlayhead, subscribePlayhead } from "../../../engine/playbackClock";
import {
  ACCEPT_MEDIA_STRING,
  importMediaWithNativeDialog,
  ingestFiles,
  isTauriEnv,
} from "../../../engine/mediaLoader";

/**
 * Clean desktop storyboard strip for Easy Mode:
 * - Visual scene cards with fixed WebKit/Tauri HTML5 drag-to-reorder (`dataTransfer.setData`)
 * - Zero-rerender live playhead highlight on the active scene card via DOM data-attribute
 * - Clicking a card seeks cleanly inside the clip so Split works immediately
 * - Compact Text & Audio overlay pills above the main scene strip
 */
export function EasyStoryboard() {
  const tracks = useEditorStore((s) => s.tracks);
  const selectedClipId = useEditorStore((s) => s.selectedClipId);
  const setSelectedClipId = useEditorStore((s) => s.setSelectedClipId);
  const setPlayheadPosition = useEditorStore((s) => s.setPlayheadPosition);
  const reorderTrackClip = useEditorStore((s) => s.reorderTrackClip);
  const lowResProxyMode = useEditorStore((s) => s.lowResProxyMode);
  const addAssets = useEditorStore((s) => s.addAssets);
  const updateAsset = useEditorStore((s) => s.updateAsset);
  const appendAssetToTimeline = useEditorStore((s) => s.appendAssetToTimeline);
  const showToast = useEditorStore((s) => s.showToast);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const cardRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [isFileDragOver, setIsFileDragOver] = useState(false);

  // Main storyboard track = bottom-most video track (V1)
  const mainVideoTrack = useMemo(() => {
    const vTracks = tracks.filter((t) => t.type === "video");
    return vTracks[vTracks.length - 1] ?? null;
  }, [tracks]);

  const sceneClips = useMemo(() => {
    if (!mainVideoTrack) return [];
    return [...mainVideoTrack.items].sort((a, b) => a.start - b.start);
  }, [mainVideoTrack]);

  const sceneClipsRef = useRef(sceneClips);
  sceneClipsRef.current = sceneClips;

  // Highlight active scene card under playhead via direct DOM attribute (zero 60fps React re-renders)
  useEffect(() => {
    const updateActiveCard = (pos: number) => {
      const clips = sceneClipsRef.current;
      let activeId: string | null = null;
      for (const c of clips) {
        if (pos >= c.start && pos < c.start + c.duration) {
          activeId = c.id;
          break;
        }
      }
      for (const [id, el] of cardRefs.current.entries()) {
        if (id === activeId) {
          el.dataset.active = "true";
        } else {
          delete el.dataset.active;
        }
      }
    };

    updateActiveCard(getLivePlayhead());
    let lastPaint = 0;
    return subscribePlayhead((pos, playing) => {
      const now = performance.now();
      if (playing && now - lastPaint < 80) return;
      lastPaint = now;
      updateActiveCard(pos);
    });
  }, [sceneClips]);

  // Overlay text & extra video/audio clips shown as compact clickable chips above the scenes
  const overlayChips = useMemo(() => {
    const chips: Array<{
      id: string;
      name: string;
      kind: "text" | "audio" | "video" | "image";
      start: number;
      duration: number;
    }> = [];
    for (const t of tracks) {
      if (mainVideoTrack && t.id === mainVideoTrack.id) continue;
      for (const c of t.items) {
        chips.push({
          id: c.id,
          name: c.kind === "text" && c.textStyle?.text ? c.textStyle.text.split("\n")[0] : c.name,
          kind: c.kind,
          start: c.start,
          duration: c.duration,
        });
      }
    }
    return chips.sort((a, b) => a.start - b.start);
  }, [tracks, mainVideoTrack]);

  const handleAddMedia = async () => {
    if (isTauriEnv()) {
      const loaded = await importMediaWithNativeDialog(
        (id, patch) => updateAsset(id, patch),
        (msg) => msg && showToast(msg),
        lowResProxyMode
      );
      if (loaded && loaded.length > 0) {
        addAssets(loaded);
        for (const asset of loaded) appendAssetToTimeline(asset);
        showToast(`Added ${loaded.length} scene${loaded.length > 1 ? "s" : ""}`);
      }
      return;
    }
    fileInputRef.current?.click();
  };

  const handleBrowserFiles = async (files: FileList | File[]) => {
    const loaded = await ingestFiles(files, (id, patch) => updateAsset(id, patch));
    if (loaded.length > 0) {
      addAssets(loaded);
      for (const asset of loaded) appendAssetToTimeline(asset);
      showToast(`Added ${loaded.length} scene${loaded.length > 1 ? "s" : ""}`);
    } else {
      showToast("Unsupported file format");
    }
  };

  const handleCardDrop = (targetId: string, draggedFallbackId?: string) => {
    const sourceId = draggingId || draggedFallbackId || null;
    if (sourceId && mainVideoTrack && sourceId !== targetId) {
      reorderTrackClip(mainVideoTrack.id, sourceId, targetId);
      showToast("Reordered scenes");
    }
    setDraggingId(null);
    setDropTargetId(null);
  };

  const focusClipSafely = (clipId: string, start: number, duration: number) => {
    setSelectedClipId(clipId);
    // Land safely inside the clip so immediate Split / preview works cleanly
    const safeOffset = Math.min(0.25, duration * 0.5);
    setPlayheadPosition(start + safeOffset);
  };

  return (
    <section
      aria-label="Storyboard scenes"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setIsFileDragOver(true);
        }
      }}
      onDragLeave={() => setIsFileDragOver(false)}
      onDrop={(e) => {
        if (e.dataTransfer.files?.length) {
          e.preventDefault();
          setIsFileDragOver(false);
          void handleBrowserFiles(e.dataTransfer.files);
        }
      }}
      className={`shrink-0 flex flex-col gap-1.5 px-3 py-2 border-t transition-colors ${
        isFileDragOver
          ? "border-[var(--accent)] bg-[var(--accent-soft)]"
          : "border-[var(--panel-border)] bg-[var(--panel-bg)]"
      }`}
    >
      {/* Compact Overlay Text & Audio Chips */}
      {overlayChips.length > 0 && (
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
          {overlayChips.map((chip) => {
            const selected = selectedClipId === chip.id;
            const isText = chip.kind === "text";
            const isAudio = chip.kind === "audio";
            return (
              <button
                key={chip.id}
                type="button"
                onClick={() => focusClipSafely(chip.id, chip.start, chip.duration)}
                className={`h-[22px] px-2 rounded-[4px] border text-[10px] font-medium flex items-center gap-1.5 shrink-0 max-w-[180px] transition-colors cursor-pointer ${
                  selected
                    ? "bg-[var(--accent)] border-[var(--accent)] text-white"
                    : isText
                    ? "bg-violet-500/15 border-violet-400/30 text-violet-200 hover:bg-violet-500/25"
                    : isAudio
                    ? "bg-emerald-500/15 border-emerald-400/30 text-emerald-200 hover:bg-emerald-500/25"
                    : "bg-[var(--panel-elevated)] border-[var(--panel-border)] text-zinc-200 hover:border-[var(--panel-border-strong)]"
                }`}
              >
                {isText ? (
                  <Type size={10} className="shrink-0" aria-hidden="true" />
                ) : isAudio ? (
                  <Music size={10} className="shrink-0" aria-hidden="true" />
                ) : (
                  <Film size={10} className="shrink-0" aria-hidden="true" />
                )}
                <span className="truncate">{chip.name}</span>
                <span className="font-mono text-[9px] opacity-70 shrink-0">
                  {chip.duration.toFixed(1)}s
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Horizontal Storyboard Scene Cards */}
      <div
        className="flex items-center gap-2 overflow-x-auto py-0.5"
        onClick={(e) => {
          if (e.target === e.currentTarget) setSelectedClipId(null);
        }}
      >
        {sceneClips.map((clip, index) => {
          const isSelected = selectedClipId === clip.id;
          const isDropTarget = dropTargetId === clip.id && draggingId !== clip.id;
          const thumb = clip.thumbnail || clip.thumbnails?.[0];

          return (
            <div
              key={clip.id}
              ref={(el) => {
                if (el) cardRefs.current.set(clip.id, el);
                else cardRefs.current.delete(clip.id);
              }}
              draggable
              onDragStart={(e) => {
                setDraggingId(clip.id);
                // Required for macOS WebKit / Tauri WKWebView drag initiation
                e.dataTransfer.setData("text/plain", clip.id);
                e.dataTransfer.effectAllowed = "move";
              }}
              onDragOver={(e) => {
                if (!draggingId) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                setDropTargetId(clip.id);
              }}
              onDragLeave={() => {
                if (dropTargetId === clip.id) setDropTargetId(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                const fallbackId = e.dataTransfer.getData("text/plain");
                handleCardDrop(clip.id, fallbackId);
              }}
              onDragEnd={() => {
                setDraggingId(null);
                setDropTargetId(null);
              }}
              onClick={() => focusClipSafely(clip.id, clip.start, clip.duration)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  focusClipSafely(clip.id, clip.start, clip.duration);
                }
              }}
              className={`group relative w-[124px] sm:w-[136px] h-[72px] rounded-[6px] overflow-hidden shrink-0 cursor-pointer transition-all data-[active=true]:ring-1 data-[active=true]:ring-white/60 ${
                isSelected
                  ? "ring-2 ring-[var(--accent)]"
                  : "border border-[var(--panel-border-strong)] hover:border-white/30"
              } ${draggingId === clip.id ? "opacity-40 scale-95" : ""} ${
                isDropTarget ? "ring-2 ring-amber-400 translate-x-0.5" : ""
              }`}
            >
              {/* Full-bleed Visual Preview */}
              <div className="absolute inset-0 bg-[var(--panel-input)] flex items-center justify-center">
                {thumb ? (
                  <img
                    src={thumb}
                    alt={clip.name}
                    draggable={false}
                    className="w-full h-full object-cover"
                  />
                ) : clip.kind === "image" ? (
                  <ImageIcon size={18} className="text-zinc-600" aria-hidden="true" />
                ) : (
                  <Film size={18} className="text-zinc-600" aria-hidden="true" />
                )}
              </div>

              {/* Subtle Top & Bottom Scrim */}
              <div className="absolute inset-0 bg-gradient-to-b from-black/55 via-transparent to-black/75 pointer-events-none" />

              {/* Top-left Scene Number + Speed Badge */}
              <div className="absolute top-1 left-1 flex items-center gap-1 pointer-events-none">
                <span className="px-1.5 h-[15px] rounded-[3px] bg-black/75 text-[9px] font-mono font-semibold text-white flex items-center">
                  {index + 1}
                </span>
                {clip.speed !== 1 && (
                  <span className="px-1 h-[15px] rounded-[3px] bg-amber-500/90 text-[8.5px] font-mono font-bold text-black flex items-center">
                    {clip.speed}×
                  </span>
                )}
              </div>

              {/* Drag Handle */}
              <div className="absolute top-1 right-1 opacity-0 group-hover:opacity-90 transition-opacity pointer-events-none text-white/80">
                <GripVertical size={11} aria-hidden="true" />
              </div>

              {/* Bottom Title & Duration */}
              <div className="absolute inset-x-1.5 bottom-1 flex items-center justify-between gap-1 pointer-events-none">
                <span className="text-[9.5px] font-medium text-white truncate drop-shadow">
                  {clip.name}
                </span>
                <span className="px-1 py-[1px] rounded-[3px] bg-black/75 font-mono text-[8.5px] text-zinc-200 shrink-0 leading-none">
                  {clip.duration.toFixed(1)}s
                </span>
              </div>
            </div>
          );
        })}

        {/* Clean `+ Add Scene` Card */}
        <button
          type="button"
          onClick={() => void handleAddMedia()}
          className="w-[88px] h-[72px] rounded-[6px] border border-dashed border-[var(--panel-border-strong)] hover:border-[var(--accent)] bg-[var(--panel-input)] hover:bg-[var(--accent-soft)] text-zinc-400 hover:text-white flex flex-col items-center justify-center gap-1 shrink-0 transition-colors cursor-pointer"
        >
          <Plus size={15} aria-hidden="true" />
          <span className="text-[10px] font-medium">Add Scene</span>
        </button>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={ACCEPT_MEDIA_STRING}
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) void handleBrowserFiles(e.target.files);
          e.target.value = "";
        }}
      />
    </section>
  );
}
