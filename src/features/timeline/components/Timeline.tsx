import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Eye,
  EyeOff,
  Link2,
  Lock,
  Magnet,
  Maximize,
  Plus,
  Scissors,
  Trash2,
  Unlock,
  Volume2,
  VolumeX,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { getSequenceDuration, useEditorStore } from "../../../stores/useEditorStore";
import { formatTimecode } from "../../../utils/timecode";
import { calculateSnapPosition } from "../utils/snapHelper";
import { TimelineClip } from "./TimelineClip";
import { TimelineClip as ClipModel, Track } from "../../../types/editor";
import { ZOOM_LIMITS } from "../../../constants/editor";
import { ingestFiles } from "../../../engine/mediaLoader";
import { KromaTooltip } from "../../../components/KromaTooltip";

const TRACK_HEADER_WIDTH = 122;
const TRACK_HEIGHT = 48;

export function Timeline() {
  const tracks = useEditorStore((s) => s.tracks);
  const project = useEditorStore((s) => s.project);
  const zoomLevel = useEditorStore((s) => s.zoomLevel);
  const setZoomLevel = useEditorStore((s) => s.setZoomLevel);
  const playheadPosition = useEditorStore((s) => s.playheadPosition);
  const setPlayheadPosition = useEditorStore((s) => s.setPlayheadPosition);
  const selectedClipId = useEditorStore((s) => s.selectedClipId);
  const setSelectedClipId = useEditorStore((s) => s.setSelectedClipId);
  const activeTool = useEditorStore((s) => s.activeTool);
  const isSnapping = useEditorStore((s) => s.isSnapping);
  const toggleSnapping = useEditorStore((s) => s.toggleSnapping);
  const linkedSelection = useEditorStore((s) => s.linkedSelection);
  const toggleLinkedSelection = useEditorStore((s) => s.toggleLinkedSelection);
  const inPoint = useEditorStore((s) => s.inPoint);
  const outPoint = useEditorStore((s) => s.outPoint);
  const dragPayload = useEditorStore((s) => s.dragPayload);
  const setDragPayload = useEditorStore((s) => s.setDragPayload);
  const setDragCursor = useEditorStore((s) => s.setDragCursor);

  const dropAssetToTimeline = useEditorStore((s) => s.dropAssetToTimeline);
  const moveClip = useEditorStore((s) => s.moveClip);
  const trimClip = useEditorStore((s) => s.trimClip);
  const splitClipAt = useEditorStore((s) => s.splitClipAt);
  const splitAtPlayhead = useEditorStore((s) => s.splitAtPlayhead);
  const rippleDeleteClip = useEditorStore((s) => s.rippleDeleteClip);
  const addTrack = useEditorStore((s) => s.addTrack);
  const removeTrack = useEditorStore((s) => s.removeTrack);
  const toggleTrackLock = useEditorStore((s) => s.toggleTrackLock);
  const toggleTrackMute = useEditorStore((s) => s.toggleTrackMute);
  const toggleTrackSolo = useEditorStore((s) => s.toggleTrackSolo);
  const toggleTrackHidden = useEditorStore((s) => s.toggleTrackHidden);
  const addAssets = useEditorStore((s) => s.addAssets);
  const updateAsset = useEditorStore((s) => s.updateAsset);
  const showToast = useEditorStore((s) => s.showToast);

  const scrollRef = useRef<HTMLDivElement>(null);

  const [isScrubbing, setIsScrubbing] = useState(false);
  const [snapGuideTime, setSnapGuideTime] = useState<number | null>(null);
  const [razorHoverTime, setRazorHoverTime] = useState<number | null>(null);
  const [hoverTrackId, setHoverTrackId] = useState<string | null>(null);

  const [dragState, setDragState] = useState<{
    clip: ClipModel;
    originTrackId: string;
    startX: number;
    deltaPx: number;
    targetTrackId: string;
  } | null>(null);

  const [trimState, setTrimState] = useState<{
    clip: ClipModel;
    edge: "left" | "right";
    startX: number;
    initialStart: number;
    initialDuration: number;
    initialTrimIn: number;
  } | null>(null);

  const [panState, setPanState] = useState<{
    startX: number;
    startScrollLeft: number;
  } | null>(null);

  const seqDuration = getSequenceDuration(tracks);
  const timelineDuration = Math.max(60, seqDuration + 25);
  const contentWidthPx = Math.max(1200, Math.ceil(timelineDuration * zoomLevel));

  const tickStep = useMemo(() => {
    if (zoomLevel >= 160) return 1;
    if (zoomLevel >= 70) return 2;
    if (zoomLevel >= 35) return 5;
    if (zoomLevel >= 18) return 10;
    return 15;
  }, [zoomLevel]);

  const ticks = useMemo(() => {
    const arr: number[] = [];
    for (let t = 0; t <= timelineDuration; t += tickStep) arr.push(t);
    return arr;
  }, [timelineDuration, tickStep]);

  const clientXToTime = (clientX: number): number => {
    const el = scrollRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const x = clientX - rect.left + el.scrollLeft - TRACK_HEADER_WIDTH;
    return Math.max(0, x / zoomLevel);
  };

  useEffect(() => {
    if (!isScrubbing) return;
    const onMove = (e: PointerEvent) => setPlayheadPosition(clientXToTime(e.clientX));
    const onUp = () => setIsScrubbing(false);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [isScrubbing, zoomLevel]);

  useEffect(() => {
    if (!dragState) return;
    const onMove = (e: PointerEvent) => {
      const rawDeltaPx = e.clientX - dragState.startX;
      const rawStart = Math.max(0, dragState.clip.start + rawDeltaPx / zoomLevel);

      let finalStart = rawStart;
      let guide: number | null = null;
      if (isSnapping) {
        const exclude = [dragState.clip.id];
        if (linkedSelection && dragState.clip.linkedClipId) {
          exclude.push(dragState.clip.linkedClipId);
        }
        const snap = calculateSnapPosition({
          candidateStart: rawStart,
          duration: dragState.clip.duration,
          tracks,
          playheadPosition: useEditorStore.getState().playheadPosition,
          inPoint,
          outPoint,
          zoomLevel,
          excludeClipIds: exclude,
        });
        finalStart = snap.snappedStart;
        guide = snap.snapGuideTime;
      }

      setSnapGuideTime(guide);
      const snappedDeltaPx = (finalStart - dragState.clip.start) * zoomLevel;

      let targetTrackId = dragState.targetTrackId;
      const elUnder = document.elementFromPoint(e.clientX, e.clientY);
      const row = elUnder?.closest("[data-track-id]") as HTMLElement | null;
      if (row) {
        const tid = row.dataset.trackId!;
        const t = tracks.find((tr) => tr.id === tid);
        const originTrack = tracks.find((tr) => tr.id === dragState.originTrackId);
        if (t && originTrack && t.type === originTrack.type && !t.isLocked) {
          targetTrackId = tid;
        }
      }

      setDragState((prev) =>
        prev ? { ...prev, deltaPx: snappedDeltaPx, targetTrackId } : null
      );
    };

    const onUp = () => {
      const finalStart = Math.max(0, dragState.clip.start + dragState.deltaPx / zoomLevel);
      moveClip(dragState.clip.id, dragState.targetTrackId, finalStart);
      setDragState(null);
      setSnapGuideTime(null);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [dragState, zoomLevel, isSnapping, linkedSelection, tracks, inPoint, outPoint, moveClip]);

  useEffect(() => {
    if (!trimState) return;
    const onMove = (e: PointerEvent) => {
      const deltaSec = (e.clientX - trimState.startX) / zoomLevel;
      const { clip, edge, initialStart, initialDuration, initialTrimIn } = trimState;

      if (edge === "right") {
        const newDur = Math.max(0.15, initialDuration + deltaSec);
        trimClip(clip.id, "right", initialStart, newDur, initialTrimIn);
      } else {
        const maxShift = initialDuration - 0.15;
        const minShift = -initialTrimIn / clip.speed;
        const clampedDelta = Math.max(minShift, Math.min(maxShift, deltaSec));
        const newStart = Math.max(0, initialStart + clampedDelta);
        const actualDelta = newStart - initialStart;
        const newDur = Math.max(0.15, initialDuration - actualDelta);
        const newTrimIn = Math.max(0, initialTrimIn + actualDelta * clip.speed);
        trimClip(clip.id, "left", newStart, newDur, newTrimIn);
      }
    };
    const onUp = () => setTrimState(null);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [trimState, zoomLevel, trimClip]);

  useEffect(() => {
    if (!panState) return;
    const onMove = (e: PointerEvent) => {
      if (scrollRef.current) {
        scrollRef.current.scrollLeft =
          panState.startScrollLeft - (e.clientX - panState.startX);
      }
    };
    const onUp = () => setPanState(null);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [panState]);

  const handleTrackPointerUp = (e: React.PointerEvent, track: Track) => {
    if (!dragPayload) return;
    if (track.isLocked) {
      showToast(`Track ${track.name} is locked`);
      return;
    }
    let dropTime = clientXToTime(e.clientX);
    if (isSnapping) {
      const snap = calculateSnapPosition({
        candidateStart: dropTime,
        duration: dragPayload.asset.duration,
        tracks,
        playheadPosition,
        inPoint,
        outPoint,
        zoomLevel,
      });
      dropTime = snap.snappedStart;
    }
    dropAssetToTimeline(dragPayload.asset, track.id, dropTime);
    setDragPayload(null);
    setDragCursor(null);
    setHoverTrackId(null);
  };

  const handleNativeFileDropOnTrack = async (e: React.DragEvent, track: Track) => {
    e.preventDefault();
    setHoverTrackId(null);
    if (track.isLocked || !e.dataTransfer.files?.length) return;
    const dropTime = clientXToTime(e.clientX);
    const loaded = await ingestFiles(e.dataTransfer.files, (id, patch) =>
      updateAsset(id, patch)
    );
    if (loaded.length > 0) {
      addAssets(loaded);
      let cursor = dropTime;
      for (const asset of loaded) {
        dropAssetToTimeline(asset, track.id, cursor);
        cursor += asset.duration;
      }
      showToast(`Dropped ${loaded.length} clip(s) to ${track.name}`);
    }
  };

  const handleFitZoom = () => {
    const el = scrollRef.current;
    if (!el) return;
    const usableW = Math.max(300, el.clientWidth - TRACK_HEADER_WIDTH - 40);
    setZoomLevel(usableW / Math.max(5, seqDuration));
    el.scrollLeft = 0;
  };

  return (
    <div className="flex-1 flex flex-col bg-[var(--panel-bg)] h-full overflow-hidden min-w-0">
      {/* Docked Timeline Header Tab + Compact Action Strip */}
      <div className="h-[26px] flex items-center justify-between bg-[var(--panel-header)] border-b border-[var(--panel-border)] shrink-0">
        <div className="flex items-center h-full">
          <div className="h-full px-3 flex items-center text-[11px] font-medium text-zinc-100 bg-[var(--panel-bg)] border-r border-[var(--panel-border)] border-t-2 border-t-[#3b82f6]">
            Timeline: {project.name}
          </div>

          <div className="flex items-center gap-0.5 px-2">
            <KromaTooltip label="Split at Playhead" shortcut="Ctrl+K">
              <button
                onClick={splitAtPlayhead}
                className="flex items-center gap-1 px-1.5 h-[19px] rounded-[2px] text-[10px] text-zinc-300 hover:text-white hover:bg-[#2a2a32]"
              >
                <Scissors size={11} className="text-blue-400" />
                <span>Split</span>
              </button>
            </KromaTooltip>

            <KromaTooltip label="Ripple Delete" shortcut="Shift+Del">
              <button
                onClick={() => selectedClipId && rippleDeleteClip(selectedClipId)}
                disabled={!selectedClipId}
                className="flex items-center gap-1 px-1.5 h-[19px] rounded-[2px] text-[10px] text-zinc-300 hover:text-red-300 hover:bg-red-500/15 disabled:opacity-30 disabled:pointer-events-none"
              >
                <Trash2 size={11} />
                <span className="hidden md:inline">Ripple</span>
              </button>
            </KromaTooltip>

            <div className="h-3.5 w-[1px] bg-[#2c2c34] mx-1" />

            <KromaTooltip label="Magnetic Snapping" shortcut="S">
              <button
                onClick={toggleSnapping}
                className={`p-1 rounded-[2px] ${
                  isSnapping
                    ? "bg-[#2563eb]/25 text-blue-400"
                    : "text-zinc-500 hover:text-zinc-200"
                }`}
              >
                <Magnet size={12} />
              </button>
            </KromaTooltip>

            <KromaTooltip label="Linked Selection" shortcut="L">
              <button
                onClick={toggleLinkedSelection}
                className={`p-1 rounded-[2px] ${
                  linkedSelection
                    ? "bg-[#2563eb]/25 text-blue-400"
                    : "text-zinc-500 hover:text-zinc-200"
                }`}
              >
                <Link2 size={12} />
              </button>
            </KromaTooltip>

            <div className="h-3.5 w-[1px] bg-[#2c2c34] mx-1" />

            <KromaTooltip label="Add Video Track">
              <button
                onClick={() => addTrack("video")}
                className="flex items-center gap-0.5 px-1.5 h-[19px] rounded-[2px] text-[10px] text-blue-400 hover:bg-[#2a2a32]"
              >
                <Plus size={10} />
                <span>V</span>
              </button>
            </KromaTooltip>
            <KromaTooltip label="Add Audio Track">
              <button
                onClick={() => addTrack("audio")}
                className="flex items-center gap-0.5 px-1.5 h-[19px] rounded-[2px] text-[10px] text-emerald-400 hover:bg-[#2a2a32]"
              >
                <Plus size={10} />
                <span>A</span>
              </button>
            </KromaTooltip>
          </div>
        </div>

        {/* Right: Zoom Strip */}
        <div className="flex items-center gap-1 px-2">
          <KromaTooltip label="Fit Sequence to View">
            <button
              onClick={handleFitZoom}
              className="p-1 rounded-[2px] text-zinc-400 hover:text-white hover:bg-[#2a2a32]"
            >
              <Maximize size={11} />
            </button>
          </KromaTooltip>
          <button
            onClick={() => setZoomLevel(zoomLevel / 1.25)}
            className="p-1 rounded-[2px] text-zinc-400 hover:text-white hover:bg-[#2a2a32]"
          >
            <ZoomOut size={11} />
          </button>
          <input
            type="range"
            min={ZOOM_LIMITS.MIN}
            max={ZOOM_LIMITS.MAX}
            value={zoomLevel}
            onChange={(e) => setZoomLevel(parseFloat(e.target.value))}
            className="kroma-slider w-20"
          />
          <button
            onClick={() => setZoomLevel(zoomLevel * 1.25)}
            className="p-1 rounded-[2px] text-zinc-400 hover:text-white hover:bg-[#2a2a32]"
          >
            <ZoomIn size={11} />
          </button>
        </div>
      </div>

      {/* Scrollable Multi-Track Grid */}
      <div
        ref={scrollRef}
        onWheel={(e) => {
          if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
            setZoomLevel(zoomLevel * (e.deltaY < 0 ? 1.15 : 0.87));
          }
        }}
        onPointerDown={(e) => {
          if (activeTool === "hand" && scrollRef.current) {
            setPanState({
              startX: e.clientX,
              startScrollLeft: scrollRef.current.scrollLeft,
            });
          }
        }}
        className={`flex-1 overflow-auto relative bg-[#121215] ${
          activeTool === "hand" ? "cursor-grab active:cursor-grabbing" : ""
        }`}
      >
        <div
          style={{ width: `${TRACK_HEADER_WIDTH + contentWidthPx}px` }}
          className="relative min-h-full"
        >
          {/* Sticky Time Ruler */}
          <div className="sticky top-0 z-30 flex h-6 bg-[#1a1a1f] border-b border-[#27272e]">
            <div
              style={{ width: `${TRACK_HEADER_WIDTH}px` }}
              className="sticky left-0 z-40 shrink-0 bg-[#1a1a1f] border-r border-[#27272e] flex items-center justify-center font-mono text-[10px] text-[#60a5fa] font-semibold"
            >
              {formatTimecode(playheadPosition, project.fps)}
            </div>

            <div
              className="flex-1 relative cursor-pointer"
              onPointerDown={(e) => {
                if (activeTool === "hand") return;
                setPlayheadPosition(clientXToTime(e.clientX));
                setIsScrubbing(true);
              }}
            >
              {inPoint !== null && outPoint !== null && outPoint > inPoint && (
                <div
                  className="absolute top-0 bottom-0 bg-[#2563eb]/20 border-x border-[#3b82f6]/70 pointer-events-none"
                  style={{
                    left: `${inPoint * zoomLevel}px`,
                    width: `${(outPoint - inPoint) * zoomLevel}px`,
                  }}
                />
              )}

              {ticks.map((t) => (
                <div
                  key={t}
                  style={{ left: `${t * zoomLevel}px` }}
                  className="absolute top-0 bottom-0 flex flex-col justify-between pointer-events-none"
                >
                  <span className="text-[9px] font-mono text-zinc-500 pl-1 pt-[2px] leading-none">
                    {formatTimecode(t, project.fps).slice(3, 8)}
                  </span>
                  <div className="h-1.5 w-[1px] bg-[#34343f]" />
                </div>
              ))}
            </div>
          </div>

          {/* Tracks */}
          <div className="relative">
            {tracks.map((track) => {
              const isVideo = track.type === "video";
              const isHovered = hoverTrackId === track.id;

              return (
                <div
                  key={track.id}
                  data-track-id={track.id}
                  style={{ height: `${TRACK_HEIGHT}px` }}
                  className="flex border-b border-[#202026] relative"
                >
                  {/* Sticky Track Header */}
                  <div
                    style={{ width: `${TRACK_HEADER_WIDTH}px` }}
                    className="sticky left-0 z-20 shrink-0 bg-[#1a1a1e] border-r border-[#27272e] px-1.5 flex items-center justify-between gap-1"
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className={`w-[3px] h-5 rounded-[1px] shrink-0 ${
                          isVideo ? "bg-blue-500" : "bg-emerald-500"
                        }`}
                      />
                      <span className="text-[10px] font-semibold text-zinc-200 truncate">
                        {track.name}
                      </span>
                    </div>

                    <div className="flex items-center gap-0.5">
                      <button
                        onClick={() => toggleTrackLock(track.id)}
                        title={track.isLocked ? "Unlock Track" : "Lock Track"}
                        className={`p-0.5 rounded-[2px] ${
                          track.isLocked
                            ? "text-amber-400 bg-amber-500/15"
                            : "text-zinc-500 hover:text-zinc-200"
                        }`}
                      >
                        {track.isLocked ? <Lock size={10} /> : <Unlock size={10} />}
                      </button>

                      {isVideo ? (
                        <button
                          onClick={() => toggleTrackHidden(track.id)}
                          title={track.isHidden ? "Show Track" : "Hide Track"}
                          className={`p-0.5 rounded-[2px] ${
                            track.isHidden
                              ? "text-red-400 bg-red-500/15"
                              : "text-zinc-500 hover:text-zinc-200"
                          }`}
                        >
                          {track.isHidden ? <EyeOff size={10} /> : <Eye size={10} />}
                        </button>
                      ) : (
                        <>
                          <button
                            onClick={() => toggleTrackMute(track.id)}
                            title={track.isMuted ? "Unmute Track" : "Mute Track"}
                            className={`p-0.5 rounded-[2px] ${
                              track.isMuted
                                ? "text-red-400 bg-red-500/15"
                                : "text-zinc-500 hover:text-zinc-200"
                            }`}
                          >
                            {track.isMuted ? <VolumeX size={10} /> : <Volume2 size={10} />}
                          </button>
                          <button
                            onClick={() => toggleTrackSolo(track.id)}
                            title="Solo Track"
                            className={`w-3.5 h-3.5 rounded-[2px] text-[8px] font-bold flex items-center justify-center ${
                              track.isSolo
                                ? "bg-amber-500 text-black"
                                : "text-zinc-500 hover:text-zinc-200"
                            }`}
                          >
                            S
                          </button>
                        </>
                      )}

                      <button
                        onClick={() => removeTrack(track.id)}
                        title="Remove Track"
                        className="p-0.5 rounded-[2px] text-zinc-600 hover:text-red-400"
                      >
                        <X size={9} />
                      </button>
                    </div>
                  </div>

                  {/* Track Lane */}
                  <div
                    onPointerEnter={() => dragPayload && setHoverTrackId(track.id)}
                    onPointerLeave={() => {
                      setHoverTrackId(null);
                      setRazorHoverTime(null);
                    }}
                    onPointerMove={(e) => {
                      if (activeTool === "razor") {
                        setRazorHoverTime(clientXToTime(e.clientX));
                      } else if (razorHoverTime !== null) {
                        setRazorHoverTime(null);
                      }
                    }}
                    onPointerUp={(e) => handleTrackPointerUp(e, track)}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setHoverTrackId(track.id);
                    }}
                    onDragLeave={() => setHoverTrackId(null)}
                    onDrop={(e) => handleNativeFileDropOnTrack(e, track)}
                    onClick={(e) => {
                      if (e.target === e.currentTarget && activeTool === "selection") {
                        setSelectedClipId(null);
                      }
                    }}
                    className={`flex-1 relative ${
                      track.isLocked
                        ? "bg-[#101013] opacity-60"
                        : isHovered
                        ? "bg-[#2563eb]/10"
                        : isVideo
                        ? "bg-[#141418]"
                        : "bg-[#111516]"
                    }`}
                  >
                    {track.items.map((clip) => {
                      const isDraggingThis = dragState?.clip.id === clip.id;
                      const isLinkedDragging =
                        linkedSelection && dragState?.clip.linkedClipId === clip.id;
                      const deltaPx =
                        isDraggingThis || isLinkedDragging ? dragState!.deltaPx : 0;

                      return (
                        <TimelineClip
                          key={clip.id}
                          clip={clip}
                          zoomLevel={zoomLevel}
                          isSelected={selectedClipId === clip.id}
                          isDragging={isDraggingThis || isLinkedDragging}
                          dragDeltaPx={deltaPx}
                          activeTool={activeTool}
                          onPointerDown={(e) => {
                            if (activeTool === "hand") return;
                            e.stopPropagation();

                            if (activeTool === "razor") {
                              splitClipAt(clip.id, clientXToTime(e.clientX));
                              return;
                            }

                            setSelectedClipId(clip.id);
                            if (track.isLocked) return;

                            setDragState({
                              clip,
                              originTrackId: track.id,
                              startX: e.clientX,
                              deltaPx: 0,
                              targetTrackId: track.id,
                            });
                          }}
                          onTrimStart={(e, edge) => {
                            if (track.isLocked) return;
                            setSelectedClipId(clip.id);
                            setTrimState({
                              clip,
                              edge,
                              startX: e.clientX,
                              initialStart: clip.start,
                              initialDuration: clip.duration,
                              initialTrimIn: clip.trimIn,
                            });
                          }}
                        />
                      );
                    })}
                  </div>
                </div>
              );
            })}

            {snapGuideTime !== null && (
              <div
                style={{ left: `${TRACK_HEADER_WIDTH + snapGuideTime * zoomLevel}px` }}
                className="absolute top-0 bottom-0 w-[1px] bg-amber-400/90 pointer-events-none z-30"
              />
            )}

            {activeTool === "razor" && razorHoverTime !== null && (
              <div
                style={{ left: `${TRACK_HEADER_WIDTH + razorHoverTime * zoomLevel}px` }}
                className="absolute top-0 bottom-0 w-[1px] bg-red-500/80 pointer-events-none z-30"
              />
            )}
          </div>

          {/* Precision Playhead Needle */}
          <div
            style={{ left: `${TRACK_HEADER_WIDTH + playheadPosition * zoomLevel}px` }}
            className="absolute top-0 bottom-0 pointer-events-none z-40"
          >
            <div className="-translate-x-1/2 w-2.5 h-3 bg-[#3b82f6] [clip-path:polygon(0_0,100%_0,100%_65%,50%_100%,0_65%)]" />
            <div className="-translate-x-1/2 w-[1px] h-full bg-[#3b82f6]" />
          </div>
        </div>
      </div>
    </div>
  );
}
