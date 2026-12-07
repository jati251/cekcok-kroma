import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeftToLine,
  ArrowRightToLine,
  ChevronsUpDown,
  Eye,
  EyeOff,
  Hand,
  Link2,
  Lock,
  Magnet,
  Maximize,
  MousePointer2,
  Plus,
  Scissors,
  Trash2,
  Type,
  Unlock,
  Volume2,
  VolumeX,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useEditorStore } from "../../../stores/useEditorStore";
import { formatDurationCompact, formatTimecode } from "../../../utils/timecode";
import { calculateEdgeSnap, calculateSnapPosition } from "../utils/snapHelper";
import { TimelineClip } from "./TimelineClip";
import { TimelineRulerCanvas } from "./TimelineRulerCanvas";
import {
  TimelineClip as ClipModel,
  Tool,
  Track,
  TrackHeight,
} from "../../../types/editor";
import { TRACK_HEIGHT_PX, ZOOM_LIMITS } from "../../../constants/editor";
import { ingestFiles } from "../../../engine/mediaLoader";
import {
  getLivePlayhead,
  seekLivePlayhead,
  subscribePlayhead,
} from "../../../engine/playbackClock";
import { KromaTooltip } from "../../../components/KromaTooltip";

const TRACK_HEADER_WIDTH = 132;
const DRAG_DEADZONE_PX = 4;
const MIN_CLIP_DURATION = 0.1;
const VIRTUAL_OVERSCAN_PX = 250;
const SCROLL_UPDATE_THRESHOLD_PX = 60;

const SPEED_OPTIONS = [0.5, 1, 1.5, 2] as const;

const CTX_ITEM_CLS =
  "w-full flex items-center justify-between gap-4 px-2 py-1 rounded-[4px] outline-none cursor-pointer text-left hover:bg-[var(--accent)] hover:text-white transition-colors";
const CTX_SEP_CLS = "h-[1px] bg-[var(--panel-border)] my-1";

const TOOLS: Array<{ id: Tool; icon: typeof MousePointer2; label: string; shortcut: string }> = [
  { id: "selection", icon: MousePointer2, label: "Select Tool", shortcut: "V" },
  { id: "razor", icon: Scissors, label: "Razor Blade Tool", shortcut: "C / B" },
  { id: "hand", icon: Hand, label: "Hand Pan Tool", shortcut: "H" },
];

const NEXT_HEIGHT: Record<TrackHeight, TrackHeight> = {
  compact: "normal",
  normal: "tall",
  tall: "compact",
};

function isInfiniteKind(kind: ClipModel["kind"]): boolean {
  return kind === "image" || kind === "text";
}

/**
 * Isolated ruler timecode updated via zero-overhead playback clock (zero React re-renders).
 */
function TimelineRulerTimecode({ fps }: { fps: number }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const textNode =
      el.firstChild && el.firstChild.nodeType === Node.TEXT_NODE
        ? (el.firstChild as Text)
        : el.appendChild(document.createTextNode(""));
    let lastText = formatTimecode(getLivePlayhead(), fps);
    textNode.nodeValue = lastText;

    let lastPaint = 0;
    return subscribePlayhead((pos, playing) => {
      const now = performance.now();
      if (playing && now - lastPaint < 66) return;
      lastPaint = now;
      const nextText = formatTimecode(pos, fps);
      if (nextText !== lastText) {
        lastText = nextText;
        textNode.nodeValue = nextText;
      }
    });
  }, [fps]);

  return (
    <div
      ref={ref}
      style={{ width: `${TRACK_HEADER_WIDTH}px` }}
      className="sticky left-0 z-40 shrink-0 bg-[var(--panel-header)] border-r border-[var(--panel-border)] flex items-center justify-center font-mono tabular-nums text-[10px] text-[var(--accent-hover)] font-semibold tracking-tight"
    />
  );
}

/**
 * GPU-composited playhead needle updated via zero-overhead playback clock (zero React re-renders),
 * with page-follow auto-scroll when playing past the visible viewport.
 */
function TimelinePlayhead({
  zoomLevel,
  scrollRef,
}: {
  zoomLevel: number;
  scrollRef: React.RefObject<HTMLDivElement | null>;
}) {
  const needleRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const scroller = scrollRef.current;
    // Cache scroller geometry via passive listeners so 60fps playback NEVER triggers
    // synchronous layout reflows by reading `scrollLeft` / `clientWidth` after style writes!
    let cachedScrollLeft = scroller ? scroller.scrollLeft : 0;
    let cachedClientWidth = scroller ? scroller.clientWidth : 0;

    const onScroll = () => {
      if (scroller) cachedScrollLeft = scroller.scrollLeft;
    };

    let ro: ResizeObserver | null = null;
    if (scroller) {
      scroller.addEventListener("scroll", onScroll, { passive: true });
      ro = new ResizeObserver(() => {
        cachedClientWidth = scroller.clientWidth;
      });
      ro.observe(scroller);
    }

    const updatePos = (pos: number, playing: boolean) => {
      const xPx = TRACK_HEADER_WIDTH + pos * zoomLevel;
      if (needleRef.current) {
        needleRef.current.style.transform = `translate3d(${xPx}px, 0, 0)`;
      }
      if (playing && scroller && cachedClientWidth > 0) {
        const visibleLeft = cachedScrollLeft + TRACK_HEADER_WIDTH;
        const visibleRight = cachedScrollLeft + cachedClientWidth - 32;
        if (xPx > visibleRight || xPx < visibleLeft) {
          const nextScroll = Math.max(0, xPx - TRACK_HEADER_WIDTH - 48);
          cachedScrollLeft = nextScroll;
          scroller.scrollLeft = nextScroll;
        }
      }
    };
    updatePos(getLivePlayhead(), false);

    const unsub = subscribePlayhead((pos, playing) => {
      updatePos(pos, playing);
    });

    return () => {
      unsub();
      if (scroller) scroller.removeEventListener("scroll", onScroll);
      ro?.disconnect();
    };
  }, [zoomLevel, scrollRef]);

  return (
    <div
      ref={needleRef}
      style={{ transform: `translate3d(${TRACK_HEADER_WIDTH}px, 0, 0)` }}
      className="absolute top-0 bottom-0 left-0 pointer-events-none z-40 will-change-transform"
    >
      <div className="-translate-x-1/2 w-[11px] h-[11px] bg-[var(--accent)] [clip-path:polygon(0_0,100%_0,100%_58%,50%_100%,0_58%)]" />
      <div className="-translate-x-1/2 w-[1.5px] h-full bg-[var(--accent)]" />
    </div>
  );
}

interface DropPreviewState {
  trackId: string;
  start: number;
  duration: number;
  name: string;
  kind: "video" | "audio" | "image";
}

interface ContextMenuState {
  clipId: string;
  x: number;
  y: number;
}

export function Timeline() {
  const tracks = useEditorStore((s) => s.tracks);
  const seqDuration = useEditorStore((s) => s.sequenceDuration);
  const project = useEditorStore((s) => s.project);
  const zoomLevel = useEditorStore((s) => s.zoomLevel);
  const setZoomLevel = useEditorStore((s) => s.setZoomLevel);
  const setPlayheadPosition = useEditorStore((s) => s.setPlayheadPosition);
  const selectedClipId = useEditorStore((s) => s.selectedClipId);
  const selectedClipIds = useEditorStore((s) => s.selectedClipIds);
  const setSelectedClipId = useEditorStore((s) => s.setSelectedClipId);
  const toggleClipSelection = useEditorStore((s) => s.toggleClipSelection);
  const activeTool = useEditorStore((s) => s.activeTool);
  const setActiveTool = useEditorStore((s) => s.setActiveTool);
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
  const trimToPlayhead = useEditorStore((s) => s.trimToPlayhead);
  const addTextClip = useEditorStore((s) => s.addTextClip);
  const deleteSelectedClips = useEditorStore((s) => s.deleteSelectedClips);
  const addTrack = useEditorStore((s) => s.addTrack);
  const removeTrack = useEditorStore((s) => s.removeTrack);
  const toggleTrackLock = useEditorStore((s) => s.toggleTrackLock);
  const toggleTrackMute = useEditorStore((s) => s.toggleTrackMute);
  const toggleTrackSolo = useEditorStore((s) => s.toggleTrackSolo);
  const toggleTrackHidden = useEditorStore((s) => s.toggleTrackHidden);
  const setTrackHeight = useEditorStore((s) => s.setTrackHeight);
  const addAssets = useEditorStore((s) => s.addAssets);
  const updateAsset = useEditorStore((s) => s.updateAsset);
  const showToast = useEditorStore((s) => s.showToast);

  const scrollRef = useRef<HTMLDivElement>(null);
  const tracksContainerRef = useRef<HTMLDivElement>(null);
  const snapGuideRef = useRef<HTMLDivElement>(null);
  const razorLineRef = useRef<HTMLDivElement>(null);
  const hudRef = useRef<HTMLDivElement>(null);
  const crossTrackGhostRef = useRef<HTMLDivElement>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);

  // Horizontal viewport window for clip virtualization (updated via passive scroll + ResizeObserver)
  const [viewportWindow, setViewportWindow] = useState<{
    scrollLeft: number;
    clientWidth: number;
  }>({ scrollLeft: 0, clientWidth: 1600 });

  const [hoverTrackId, setHoverTrackId] = useState<string | null>(null);
  const [dropPreview, setDropPreview] = useState<DropPreviewState | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  // Mutable refs for gesture tracking (zero React re-renders during pointermove!)
  const scrubActiveRef = useRef(false);
  const scrubLastTimeRef = useRef(0);

  const dragSessionRef = useRef<{
    clip: ClipModel;
    linkedClip?: ClipModel;
    originTrackId: string;
    startX: number;
    startScrollLeft: number;
    hasMoved: boolean;
    latestStart: number;
    latestTrackId: string;
    primaryEl: HTMLElement | null;
    linkedEl: HTMLElement | null;
    highlightedLaneEl: HTMLElement | null;
  } | null>(null);

  const trimSessionRef = useRef<{
    clip: ClipModel;
    linkedClip?: ClipModel;
    edge: "left" | "right";
    startX: number;
    startScrollLeft: number;
    initialStart: number;
    initialDuration: number;
    initialTrimIn: number;
    hasChanged: boolean;
    latestStart: number;
    latestDuration: number;
    latestTrimIn: number;
    primaryEl: HTMLElement | null;
    primaryDurEl: HTMLElement | null;
    linkedEl: HTMLElement | null;
    linkedDurEl: HTMLElement | null;
  } | null>(null);

  const panSessionRef = useRef<{
    startX: number;
    startScrollLeft: number;
  } | null>(null);

  // Direct DOM overlay helpers (0 React re-renders during drag/trim/razor)
  const setSnapGuideDom = useCallback((timeSec: number | null, zoom: number) => {
    const el = snapGuideRef.current;
    if (!el) return;
    if (timeSec === null) {
      el.style.display = "none";
      return;
    }
    el.style.display = "block";
    el.style.transform = `translate3d(${TRACK_HEADER_WIDTH + timeSec * zoom}px, 0, 0)`;
  }, []);

  const setRazorLineDom = useCallback((timeSec: number | null, zoom: number) => {
    const el = razorLineRef.current;
    if (!el) return;
    if (timeSec === null) {
      el.style.display = "none";
      return;
    }
    el.style.display = "block";
    el.style.transform = `translate3d(${TRACK_HEADER_WIDTH + timeSec * zoom}px, 0, 0)`;
  }, []);

  const setHudDom = useCallback((xPx: number, label: string) => {
    const el = hudRef.current;
    if (!el) return;
    el.style.display = "block";
    el.style.transform = `translate3d(${xPx}px, 4px, 0)`;
    el.textContent = label;
  }, []);

  const hideHudDom = useCallback(() => {
    const el = hudRef.current;
    if (el) el.style.display = "none";
  }, []);

  const hideCrossTrackGhostDom = useCallback(() => {
    const el = crossTrackGhostRef.current;
    if (el) el.style.display = "none";
  }, []);

  // Track horizontal viewport window via passive scroll listener + ResizeObserver (rAF-throttled)
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;

    let rafId: number | null = null;

    const commitWindow = () => {
      rafId = null;
      const nextScroll = scroller.scrollLeft;
      const nextWidth = scroller.clientWidth;
      setViewportWindow((prev) => {
        const scrollDelta = Math.abs(nextScroll - prev.scrollLeft);
        const widthDelta = Math.abs(nextWidth - prev.clientWidth);
        const snappedToZero = nextScroll === 0 && prev.scrollLeft !== 0;
        if (
          scrollDelta < SCROLL_UPDATE_THRESHOLD_PX &&
          widthDelta < 20 &&
          !snappedToZero
        ) {
          return prev;
        }
        return { scrollLeft: nextScroll, clientWidth: nextWidth };
      });
    };

    const scheduleUpdate = () => {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(commitWindow);
    };

    // Initial measurement
    setViewportWindow({
      scrollLeft: scroller.scrollLeft,
      clientWidth: scroller.clientWidth || 1600,
    });

    scroller.addEventListener("scroll", scheduleUpdate, { passive: true });
    const ro = new ResizeObserver(scheduleUpdate);
    ro.observe(scroller);

    return () => {
      scroller.removeEventListener("scroll", scheduleUpdate);
      ro.disconnect();
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, []);

  // Dismiss shared context menu on outside click, Escape, scroll, or window resize
  useEffect(() => {
    if (!contextMenu) return;

    const onPointerDown = (e: PointerEvent) => {
      if (contextMenuRef.current && contextMenuRef.current.contains(e.target as Node)) {
        return;
      }
      setContextMenu(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setContextMenu(null);
    };
    const onDismiss = () => setContextMenu(null);

    const scroller = scrollRef.current;
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onDismiss);
    scroller?.addEventListener("scroll", onDismiss, { passive: true });

    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onDismiss);
      scroller?.removeEventListener("scroll", onDismiss);
    };
  }, [contextMenu]);

  const selectedSet = useMemo(() => {
    const s = new Set(selectedClipIds);
    if (selectedClipId) s.add(selectedClipId);
    return s;
  }, [selectedClipIds, selectedClipId]);

  // Live lookup of the clip currently targeted by the shared context menu
  const contextMenuClip = useMemo<ClipModel | null>(() => {
    if (!contextMenu) return null;
    for (const t of tracks) {
      const found = t.items.find((c) => c.id === contextMenu.clipId);
      if (found) return found;
    }
    return null;
  }, [contextMenu, tracks]);

  const timelineDuration = Math.max(60, seqDuration + 30);
  const contentWidthPx = Math.max(1100, Math.ceil(timelineDuration * zoomLevel));

  // Visible time range for horizontal clip virtualization (with overscan buffer on both sides)
  const laneViewportWidth = Math.max(300, viewportWindow.clientWidth - TRACK_HEADER_WIDTH);
  const visibleStartSec = Math.max(
    0,
    (viewportWindow.scrollLeft - VIRTUAL_OVERSCAN_PX) / zoomLevel
  );
  const visibleEndSec =
    (viewportWindow.scrollLeft + laneViewportWidth + VIRTUAL_OVERSCAN_PX) / zoomLevel;

  const clientXToTime = useCallback((clientX: number, zoom?: number): number => {
    const el = scrollRef.current;
    if (!el) return 0;
    const z = zoom ?? useEditorStore.getState().zoomLevel;
    const rect = el.getBoundingClientRect();
    const x = clientX - rect.left + el.scrollLeft - TRACK_HEADER_WIDTH;
    return Math.max(0, x / z);
  }, []);

  /**
   * Zoom anchored to a viewport X coordinate (cursor position or playhead) so content doesn't jump.
   */
  const zoomAroundClientX = useCallback(
    (nextZoomRaw: number, anchorClientX?: number) => {
      const el = scrollRef.current;
      const oldZoom = useEditorStore.getState().zoomLevel;
      const nextZoom = Math.min(ZOOM_LIMITS.MAX, Math.max(ZOOM_LIMITS.MIN, nextZoomRaw));
      if (Math.abs(nextZoom - oldZoom) < 0.01) return;

      if (!el) {
        setZoomLevel(nextZoom);
        return;
      }

      const rect = el.getBoundingClientRect();
      let anchorOffsetPx: number;
      if (anchorClientX !== undefined) {
        anchorOffsetPx = Math.max(0, anchorClientX - rect.left - TRACK_HEADER_WIDTH);
      } else {
        // Anchor around live playhead if visible, else viewport center
        const playheadScreenOffset = getLivePlayhead() * oldZoom - el.scrollLeft;
        const viewportLaneW = Math.max(100, el.clientWidth - TRACK_HEADER_WIDTH);
        anchorOffsetPx =
          playheadScreenOffset >= 0 && playheadScreenOffset <= viewportLaneW
            ? playheadScreenOffset
            : viewportLaneW * 0.4;
      }

      const timeAtAnchor = Math.max(0, (el.scrollLeft + anchorOffsetPx) / oldZoom);
      setZoomLevel(nextZoom);
      requestAnimationFrame(() => {
        if (scrollRef.current) {
          const nextScroll = Math.max(0, timeAtAnchor * nextZoom - anchorOffsetPx);
          scrollRef.current.scrollLeft = nextScroll;
          setViewportWindow({
            scrollLeft: nextScroll,
            clientWidth: scrollRef.current.clientWidth || 1600,
          });
        }
      });
    },
    [setZoomLevel]
  );

  const handleFitZoom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const curSeqDur = useEditorStore.getState().sequenceDuration;
    const usableW = Math.max(300, el.clientWidth - TRACK_HEADER_WIDTH - 40);
    setZoomLevel(usableW / Math.max(5, curSeqDur));
    el.scrollLeft = 0;
    setViewportWindow({ scrollLeft: 0, clientWidth: el.clientWidth || 1600 });
  }, [setZoomLevel]);

  // Listen for keyboard shortcut Fit-to-View event (Shift+Z / \)
  useEffect(() => {
    const onFit = () => handleFitZoom();
    window.addEventListener("kroma:timeline-fit", onFit);
    return () => window.removeEventListener("kroma:timeline-fit", onFit);
  }, [handleFitZoom]);

  // Non-passive wheel handler for Cmd/Ctrl+scroll zoom-to-cursor & Shift+scroll horizontal pan
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.16 : 0.86;
        const curZoom = useEditorStore.getState().zoomLevel;
        zoomAroundClientX(curZoom * factor, e.clientX);
        return;
      }
      if (e.shiftKey && Math.abs(e.deltaY) > 0 && Math.abs(e.deltaX) === 0) {
        e.preventDefault();
        el.scrollLeft += e.deltaY;
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomAroundClientX]);

  // Helper to resolve the compatible unlocked target track for a dragged asset
  const resolveTargetTrackForAsset = useCallback(
    (hoveredTrackId: string | null, assetKind: "video" | "audio" | "image"): Track | null => {
      const curTracks = useEditorStore.getState().tracks;
      const desiredType: "video" | "audio" = assetKind === "audio" ? "audio" : "video";
      if (hoveredTrackId) {
        const hovered = curTracks.find((t) => t.id === hoveredTrackId);
        if (hovered && !hovered.isLocked && hovered.type === desiredType) {
          return hovered;
        }
      }
      const unlocked = curTracks.filter((t) => t.type === desiredType && !t.isLocked);
      if (unlocked.length === 0) return null;
      return desiredType === "video" ? unlocked[unlocked.length - 1] : unlocked[0];
    },
    []
  );

  // Clear drop preview if dragPayload is cancelled externally
  useEffect(() => {
    if (!dragPayload) {
      setDropPreview(null);
      setHoverTrackId(null);
      setSnapGuideDom(null, useEditorStore.getState().zoomLevel);
    }
  }, [dragPayload, setSnapGuideDom]);

  // Hide razor hover line when switching away from razor tool
  useEffect(() => {
    if (activeTool !== "razor") {
      setRazorLineDom(null, useEditorStore.getState().zoomLevel);
    }
  }, [activeTool, setRazorLineDom]);

  // Single shared context menu handler (stable reference keeps TimelineClip React.memo intact!)
  const handleClipContextMenu = useCallback((e: React.MouseEvent, clip: ClipModel) => {
    const st = useEditorStore.getState();
    if (!st.selectedClipIds.includes(clip.id)) {
      st.setSelectedClipId(clip.id);
    }
    const menuW = 216;
    const menuH = 290;
    const x = Math.max(8, Math.min(e.clientX, window.innerWidth - menuW));
    const y = Math.max(8, Math.min(e.clientY, window.innerHeight - menuH));
    setContextMenu({ clipId: clip.id, x, y });
  }, []);

  // Zero-churn ruler scrubbing (updates playbackClock directly; commits Zustand once on pointerup)
  const startRulerScrub = useCallback(
    (e: React.PointerEvent) => {
      if (useEditorStore.getState().activeTool === "hand") return;
      if (e.button !== 0) return;
      e.preventDefault();

      const t0 = clientXToTime(e.clientX);
      scrubActiveRef.current = true;
      scrubLastTimeRef.current = t0;
      const playing = useEditorStore.getState().isPlaying;
      seekLivePlayhead(t0, playing);

      const onMove = (ev: PointerEvent) => {
        if (!scrubActiveRef.current) return;
        const scroller = scrollRef.current;
        if (scroller) {
          const rect = scroller.getBoundingClientRect();
          if (ev.clientX > rect.right - 24) {
            scroller.scrollLeft += 16;
          } else if (ev.clientX < rect.left + TRACK_HEADER_WIDTH + 16) {
            scroller.scrollLeft = Math.max(0, scroller.scrollLeft - 16);
          }
        }
        const t = clientXToTime(ev.clientX);
        scrubLastTimeRef.current = t;
        seekLivePlayhead(t, useEditorStore.getState().isPlaying);
      };

      const onUp = () => {
        if (!scrubActiveRef.current) return;
        scrubActiveRef.current = false;
        setPlayheadPosition(scrubLastTimeRef.current);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        window.removeEventListener("blur", onUp);
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
      window.addEventListener("blur", onUp);
    },
    [clientXToTime, setPlayheadPosition]
  );

  // Zero-churn Hand Pan gesture
  const startHandPan = useCallback((e: React.PointerEvent) => {
    const el = scrollRef.current;
    if (!el || e.button !== 0) return;
    panSessionRef.current = { startX: e.clientX, startScrollLeft: el.scrollLeft };

    const onMove = (ev: PointerEvent) => {
      const sess = panSessionRef.current;
      if (!sess || !scrollRef.current) return;
      scrollRef.current.scrollLeft = Math.max(
        0,
        sess.startScrollLeft - (ev.clientX - sess.startX)
      );
    };

    const onUp = () => {
      panSessionRef.current = null;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      window.removeEventListener("blur", onUp);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    window.addEventListener("blur", onUp);
  }, []);

  // Zero-re-render clip drag (direct DOM transforms during pointermove; single Zustand commit on pointerup)
  const handleClipPointerDown = useCallback(
    (e: React.PointerEvent, clip: ClipModel, trackId: string) => {
      const st = useEditorStore.getState();
      if (st.activeTool === "hand") return;
      e.stopPropagation();

      if (st.activeTool === "razor") {
        let splitTime = clientXToTime(e.clientX);
        if (st.isSnapping && !e.altKey) {
          const snap = calculateEdgeSnap({
            candidateTime: splitTime,
            tracks: st.tracks,
            playheadPosition: getLivePlayhead(),
            inPoint: st.inPoint,
            outPoint: st.outPoint,
            zoomLevel: st.zoomLevel,
          });
          splitTime = snap.snappedTime;
        }
        splitClipAt(clip.id, splitTime);
        return;
      }

      if (e.metaKey || e.ctrlKey || e.shiftKey) {
        toggleClipSelection(clip.id);
        return;
      }

      setSelectedClipId(clip.id);

      const originTrack = st.tracks.find((t) => t.id === trackId);
      if (!originTrack || originTrack.isLocked) return;

      let linkedClip: ClipModel | undefined;
      if (st.linkedSelection && clip.linkedClipId) {
        for (const t of st.tracks) {
          if (t.isLocked) continue;
          const found = t.items.find((c) => c.id === clip.linkedClipId);
          if (found) {
            linkedClip = found;
            break;
          }
        }
      }

      const container = tracksContainerRef.current;
      const primaryEl =
        container?.querySelector<HTMLElement>(`[data-clip-id="${clip.id}"]`) ?? null;
      const linkedEl = linkedClip
        ? container?.querySelector<HTMLElement>(`[data-clip-id="${linkedClip.id}"]`) ?? null
        : null;

      dragSessionRef.current = {
        clip,
        linkedClip,
        originTrackId: trackId,
        startX: e.clientX,
        startScrollLeft: scrollRef.current?.scrollLeft ?? 0,
        hasMoved: false,
        latestStart: clip.start,
        latestTrackId: trackId,
        primaryEl,
        linkedEl,
        highlightedLaneEl: null,
      };

      const onMove = (ev: PointerEvent) => {
        const sess = dragSessionRef.current;
        if (!sess) return;

        const scrollDelta = (scrollRef.current?.scrollLeft ?? 0) - sess.startScrollLeft;
        const rawDeltaPx = ev.clientX - sess.startX + scrollDelta;
        if (!sess.hasMoved && Math.abs(rawDeltaPx) < DRAG_DEADZONE_PX) {
          // Also allow vertical track movement to activate drag
          const elUnder = document.elementFromPoint(ev.clientX, ev.clientY);
          const row = elUnder?.closest("[data-track-id]") as HTMLElement | null;
          if (!row || row.dataset.trackId === sess.originTrackId) {
            return;
          }
        }
        sess.hasMoved = true;

        const cur = useEditorStore.getState();
        const curZoom = cur.zoomLevel;

        // Clamp raw delta so neither primary nor linked clip crosses 0s
        let deltaSec = rawDeltaPx / curZoom;
        const minClipStart = sess.linkedClip
          ? Math.min(sess.clip.start, sess.linkedClip.start)
          : sess.clip.start;
        if (minClipStart + deltaSec < 0) {
          deltaSec = -minClipStart;
        }
        const rawStart = Math.max(0, sess.clip.start + deltaSec);

        let finalStart = rawStart;
        let guide: number | null = null;
        if (cur.isSnapping && !ev.altKey) {
          const exclude = [sess.clip.id];
          if (sess.linkedClip) exclude.push(sess.linkedClip.id);
          const snap = calculateSnapPosition({
            candidateStart: rawStart,
            duration: sess.clip.duration,
            tracks: cur.tracks,
            playheadPosition: getLivePlayhead(),
            inPoint: cur.inPoint,
            outPoint: cur.outPoint,
            zoomLevel: curZoom,
            excludeClipIds: exclude,
          });
          // Re-check linked lower bound after snap
          const snappedDelta = snap.snappedStart - sess.clip.start;
          if (!sess.linkedClip || sess.linkedClip.start + snappedDelta >= 0) {
            finalStart = snap.snappedStart;
            guide = snap.snapGuideTime;
          }
        }

        let targetTrackId = sess.latestTrackId;
        const elUnder = document.elementFromPoint(ev.clientX, ev.clientY);
        const row = elUnder?.closest("[data-track-id]") as HTMLElement | null;
        if (row?.dataset.trackId) {
          const tid = row.dataset.trackId;
          const destTrack = cur.tracks.find((tr) => tr.id === tid);
          const origTrack = cur.tracks.find((tr) => tr.id === sess.originTrackId);
          if (destTrack && origTrack && destTrack.type === origTrack.type && !destTrack.isLocked) {
            targetTrackId = tid;
          }
        }

        const actualDelta = finalStart - sess.clip.start;
        sess.latestStart = finalStart;
        sess.latestTrackId = targetTrackId;

        const isCrossTrack = targetTrackId !== sess.originTrackId;

        // Update primary clip DOM element directly
        if (sess.primaryEl) {
          if (isCrossTrack) {
            sess.primaryEl.style.transform = `translate3d(${sess.clip.start * curZoom}px, 0, 0)`;
            sess.primaryEl.style.opacity = "0.25";
            sess.primaryEl.style.zIndex = "";
          } else {
            sess.primaryEl.style.transform = `translate3d(${finalStart * curZoom}px, 0, 0)`;
            sess.primaryEl.style.opacity = "0.9";
            sess.primaryEl.style.zIndex = "30";
          }
        }

        // Update linked clip DOM element directly
        if (sess.linkedEl && sess.linkedClip) {
          const linkedStart = Math.max(0, sess.linkedClip.start + actualDelta);
          sess.linkedEl.style.transform = `translate3d(${linkedStart * curZoom}px, 0, 0)`;
          sess.linkedEl.style.opacity = "0.9";
          sess.linkedEl.style.zIndex = "30";
        }

        // Update cross-track landing ghost & target lane highlight directly
        if (sess.highlightedLaneEl) {
          sess.highlightedLaneEl.removeAttribute("data-cross-target");
          sess.highlightedLaneEl = null;
        }
        if (isCrossTrack && tracksContainerRef.current && crossTrackGhostRef.current) {
          const targetRow = tracksContainerRef.current.querySelector<HTMLElement>(
            `[data-track-id="${targetTrackId}"]`
          );
          if (targetRow) {
            const lane = targetRow.querySelector<HTMLElement>("[data-track-lane]");
            if (lane) {
              lane.setAttribute("data-cross-target", "true");
              sess.highlightedLaneEl = lane;
            }
            const ghost = crossTrackGhostRef.current;
            ghost.style.display = "flex";
            ghost.style.transform = `translate3d(${TRACK_HEADER_WIDTH + finalStart * curZoom}px, ${
              targetRow.offsetTop + 3
            }px, 0)`;
            ghost.style.width = `${Math.max(12, sess.clip.duration * curZoom)}px`;
            ghost.style.height = `${Math.max(12, targetRow.offsetHeight - 6)}px`;
            ghost.textContent = sess.clip.name;
          }
        } else {
          hideCrossTrackGhostDom();
        }

        // Update snap guide line & HUD pill directly
        setSnapGuideDom(guide, curZoom);
        const sign = actualDelta >= 0 ? "+" : "-";
        setHudDom(
          TRACK_HEADER_WIDTH + finalStart * curZoom,
          `${formatTimecode(finalStart, cur.project.fps)} (${sign}${formatDurationCompact(
            Math.abs(actualDelta)
          )})`
        );
      };

      const onUp = () => {
        const sess = dragSessionRef.current;
        dragSessionRef.current = null;
        const curZoom = useEditorStore.getState().zoomLevel;

        setSnapGuideDom(null, curZoom);
        hideHudDom();
        hideCrossTrackGhostDom();

        if (sess) {
          if (sess.highlightedLaneEl) {
            sess.highlightedLaneEl.removeAttribute("data-cross-target");
          }
          const willCommit =
            sess.hasMoved &&
            (Math.abs(sess.latestStart - sess.clip.start) >= 0.0001 ||
              sess.latestTrackId !== sess.originTrackId);

          if (sess.primaryEl) {
            sess.primaryEl.style.opacity = "";
            sess.primaryEl.style.zIndex = "";
            if (!willCommit) {
              sess.primaryEl.style.transform = `translate3d(${sess.clip.start * curZoom}px, 0, 0)`;
            }
          }
          if (sess.linkedEl && sess.linkedClip) {
            sess.linkedEl.style.opacity = "";
            sess.linkedEl.style.zIndex = "";
            if (!willCommit) {
              sess.linkedEl.style.transform = `translate3d(${
                sess.linkedClip.start * curZoom
              }px, 0, 0)`;
            }
          }
        }

        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        window.removeEventListener("blur", onUp);

        if (sess && sess.hasMoved) {
          moveClip(sess.clip.id, sess.latestTrackId, sess.latestStart);
        }
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
      window.addEventListener("blur", onUp);
    },
    [
      clientXToTime,
      hideCrossTrackGhostDom,
      hideHudDom,
      moveClip,
      setHudDom,
      setSelectedClipId,
      setSnapGuideDom,
      splitClipAt,
      toggleClipSelection,
    ]
  );

  // Zero-re-render clip trim (direct DOM transforms/widths during pointermove; single Zustand commit on pointerup)
  const handleClipTrimStart = useCallback(
    (e: React.PointerEvent, clip: ClipModel, trackId: string, edge: "left" | "right") => {
      const st = useEditorStore.getState();
      const track = st.tracks.find((t) => t.id === trackId);
      if (!track || track.isLocked) return;

      setSelectedClipId(clip.id);

      let linkedClip: ClipModel | undefined;
      if (st.linkedSelection && clip.linkedClipId) {
        for (const t of st.tracks) {
          if (t.isLocked) continue;
          const found = t.items.find((c) => c.id === clip.linkedClipId);
          if (found) {
            linkedClip = found;
            break;
          }
        }
      }

      const container = tracksContainerRef.current;
      const primaryEl =
        container?.querySelector<HTMLElement>(`[data-clip-id="${clip.id}"]`) ?? null;
      const primaryDurEl =
        primaryEl?.querySelector<HTMLElement>("[data-clip-duration]") ?? null;
      const linkedEl = linkedClip
        ? container?.querySelector<HTMLElement>(`[data-clip-id="${linkedClip.id}"]`) ?? null
        : null;
      const linkedDurEl =
        linkedEl?.querySelector<HTMLElement>("[data-clip-duration]") ?? null;

      trimSessionRef.current = {
        clip,
        linkedClip,
        edge,
        startX: e.clientX,
        startScrollLeft: scrollRef.current?.scrollLeft ?? 0,
        initialStart: clip.start,
        initialDuration: clip.duration,
        initialTrimIn: clip.trimIn,
        hasChanged: false,
        latestStart: clip.start,
        latestDuration: clip.duration,
        latestTrimIn: clip.trimIn,
        primaryEl,
        primaryDurEl,
        linkedEl,
        linkedDurEl,
      };

      const onMove = (ev: PointerEvent) => {
        const sess = trimSessionRef.current;
        if (!sess) return;

        const cur = useEditorStore.getState();
        const curZoom = cur.zoomLevel;
        const scrollDelta = (scrollRef.current?.scrollLeft ?? 0) - sess.startScrollLeft;
        const deltaSec = (ev.clientX - sess.startX + scrollDelta) / curZoom;
        const { clip: c, linkedClip: lc, edge: ed, initialStart, initialDuration, initialTrimIn } =
          sess;
        const speed = Math.max(0.25, Math.min(4, c.speed || 1));
        const infinite = isInfiniteKind(c.kind);

        const exclude = [c.id];
        if (lc) exclude.push(lc.id);

        let nextStart = initialStart;
        let nextDuration = initialDuration;
        let nextTrimIn = initialTrimIn;
        let guide: number | null = null;

        if (ed === "right") {
          const maxDur = infinite
            ? 3600
            : Math.max(MIN_CLIP_DURATION, (c.sourceDuration - initialTrimIn) / speed);
          const minEnd = initialStart + MIN_CLIP_DURATION;
          const maxEnd = initialStart + maxDur;
          const rawEnd = Math.max(
            minEnd,
            Math.min(maxEnd, initialStart + initialDuration + deltaSec)
          );

          let snappedEnd = rawEnd;
          if (cur.isSnapping && !ev.altKey) {
            const snap = calculateEdgeSnap({
              candidateTime: rawEnd,
              tracks: cur.tracks,
              playheadPosition: getLivePlayhead(),
              inPoint: cur.inPoint,
              outPoint: cur.outPoint,
              zoomLevel: curZoom,
              excludeClipIds: exclude,
              minTime: minEnd,
              maxTime: maxEnd,
            });
            snappedEnd = snap.snappedTime;
            guide = snap.snapGuideTime;
          }

          nextStart = initialStart;
          nextDuration = Math.max(MIN_CLIP_DURATION, snappedEnd - initialStart);
          nextTrimIn = initialTrimIn;
        } else {
          const initialEnd = initialStart + initialDuration;
          const maxLeftExtend = infinite ? initialStart : initialTrimIn / speed;
          const minStart = Math.max(0, initialStart - maxLeftExtend);
          const maxStart = initialEnd - MIN_CLIP_DURATION;
          const rawStart = Math.max(minStart, Math.min(maxStart, initialStart + deltaSec));

          let snappedStart = rawStart;
          if (cur.isSnapping && !ev.altKey) {
            const snap = calculateEdgeSnap({
              candidateTime: rawStart,
              tracks: cur.tracks,
              playheadPosition: getLivePlayhead(),
              inPoint: cur.inPoint,
              outPoint: cur.outPoint,
              zoomLevel: curZoom,
              excludeClipIds: exclude,
              minTime: minStart,
              maxTime: maxStart,
            });
            snappedStart = snap.snappedTime;
            guide = snap.snapGuideTime;
          }

          const actualDelta = snappedStart - initialStart;
          nextStart = snappedStart;
          nextDuration = Math.max(MIN_CLIP_DURATION, initialDuration - actualDelta);
          nextTrimIn = infinite ? 0 : Math.max(0, initialTrimIn + actualDelta * speed);
        }

        sess.hasChanged = true;
        sess.latestStart = nextStart;
        sess.latestDuration = nextDuration;
        sess.latestTrimIn = nextTrimIn;

        const dStart = nextStart - initialStart;
        const dDur = nextDuration - initialDuration;

        // Update primary clip DOM directly
        if (sess.primaryEl) {
          sess.primaryEl.style.transform = `translate3d(${nextStart * curZoom}px, 0, 0)`;
          sess.primaryEl.style.width = `${Math.max(12, nextDuration * curZoom)}px`;
          sess.primaryEl.style.opacity = "0.9";
          sess.primaryEl.style.zIndex = "30";
        }
        if (sess.primaryDurEl) {
          sess.primaryDurEl.textContent = formatDurationCompact(nextDuration);
        }

        // Update linked clip DOM symmetrically
        if (sess.linkedEl && lc) {
          const linkedStart = Math.max(0, lc.start + dStart);
          const linkedDur = Math.max(MIN_CLIP_DURATION, lc.duration + dDur);
          sess.linkedEl.style.transform = `translate3d(${linkedStart * curZoom}px, 0, 0)`;
          sess.linkedEl.style.width = `${Math.max(12, linkedDur * curZoom)}px`;
          sess.linkedEl.style.opacity = "0.9";
          sess.linkedEl.style.zIndex = "30";
          if (sess.linkedDurEl) {
            sess.linkedDurEl.textContent = formatDurationCompact(linkedDur);
          }
        }

        // Update snap guide line & HUD pill directly
        setSnapGuideDom(guide, curZoom);
        const edgeTime = ed === "left" ? nextStart : nextStart + nextDuration;
        setHudDom(
          TRACK_HEADER_WIDTH + edgeTime * curZoom,
          `Dur ${formatDurationCompact(nextDuration)} · ${
            ed === "left" ? "In" : "Out"
          } ${formatTimecode(edgeTime, cur.project.fps)}`
        );
      };

      const onUp = () => {
        const sess = trimSessionRef.current;
        trimSessionRef.current = null;
        const curZoom = useEditorStore.getState().zoomLevel;

        setSnapGuideDom(null, curZoom);
        hideHudDom();

        if (sess) {
          const willCommit =
            sess.hasChanged &&
            (Math.abs(sess.latestStart - sess.initialStart) >= 0.0001 ||
              Math.abs(sess.latestDuration - sess.initialDuration) >= 0.0001 ||
              Math.abs(sess.latestTrimIn - sess.initialTrimIn) >= 0.0001);

          if (sess.primaryEl) {
            sess.primaryEl.style.opacity = "";
            sess.primaryEl.style.zIndex = "";
            if (!willCommit) {
              sess.primaryEl.style.transform = `translate3d(${
                sess.initialStart * curZoom
              }px, 0, 0)`;
              sess.primaryEl.style.width = `${Math.max(12, sess.initialDuration * curZoom)}px`;
              if (sess.primaryDurEl) {
                sess.primaryDurEl.textContent = formatDurationCompact(sess.initialDuration);
              }
            }
          }
          if (sess.linkedEl && sess.linkedClip) {
            sess.linkedEl.style.opacity = "";
            sess.linkedEl.style.zIndex = "";
            if (!willCommit) {
              sess.linkedEl.style.transform = `translate3d(${
                sess.linkedClip.start * curZoom
              }px, 0, 0)`;
              sess.linkedEl.style.width = `${Math.max(
                12,
                sess.linkedClip.duration * curZoom
              )}px`;
              if (sess.linkedDurEl) {
                sess.linkedDurEl.textContent = formatDurationCompact(sess.linkedClip.duration);
              }
            }
          }
        }

        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        window.removeEventListener("blur", onUp);

        if (sess && sess.hasChanged) {
          trimClip(
            sess.clip.id,
            sess.edge,
            sess.latestStart,
            sess.latestDuration,
            sess.latestTrimIn,
            true
          );
        }
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
      window.addEventListener("blur", onUp);
    },
    [hideHudDom, setHudDom, setSelectedClipId, setSnapGuideDom, trimClip]
  );

  // Media Bin Drag hover + drop onto Timeline
  const updateMediaDropPreview = useCallback(
    (e: React.PointerEvent, track: Track) => {
      const payload = useEditorStore.getState().dragPayload;
      if (!payload) return;
      const targetTrack = resolveTargetTrackForAsset(track.id, payload.asset.kind);
      if (!targetTrack) {
        setDropPreview(null);
        return;
      }

      const st = useEditorStore.getState();
      let dropTime = clientXToTime(e.clientX, st.zoomLevel);
      let guide: number | null = null;
      if (st.isSnapping && !e.altKey) {
        const snap = calculateSnapPosition({
          candidateStart: dropTime,
          duration: payload.asset.duration,
          tracks: st.tracks,
          playheadPosition: getLivePlayhead(),
          inPoint: st.inPoint,
          outPoint: st.outPoint,
          zoomLevel: st.zoomLevel,
        });
        dropTime = snap.snappedStart;
        guide = snap.snapGuideTime;
      }

      setHoverTrackId(targetTrack.id);
      setSnapGuideDom(guide, st.zoomLevel);
      setDropPreview({
        trackId: targetTrack.id,
        start: dropTime,
        duration: payload.asset.duration,
        name: payload.asset.name,
        kind: payload.asset.kind,
      });
    },
    [clientXToTime, resolveTargetTrackForAsset, setSnapGuideDom]
  );

  const handleTrackPointerUp = useCallback(
    (e: React.PointerEvent, track: Track) => {
      const payload = useEditorStore.getState().dragPayload;
      if (!payload) return;

      const st = useEditorStore.getState();
      const targetTrack = resolveTargetTrackForAsset(track.id, payload.asset.kind);
      if (!targetTrack) {
        showToast(`All ${payload.asset.kind === "audio" ? "audio" : "video"} tracks are locked`);
        setDragPayload(null);
        setDragCursor(null);
        setHoverTrackId(null);
        setDropPreview(null);
        setSnapGuideDom(null, st.zoomLevel);
        return;
      }

      let dropTime = clientXToTime(e.clientX, st.zoomLevel);
      if (st.isSnapping && !e.altKey) {
        const snap = calculateSnapPosition({
          candidateStart: dropTime,
          duration: payload.asset.duration,
          tracks: st.tracks,
          playheadPosition: getLivePlayhead(),
          inPoint: st.inPoint,
          outPoint: st.outPoint,
          zoomLevel: st.zoomLevel,
        });
        dropTime = snap.snappedStart;
      }

      dropAssetToTimeline(payload.asset, targetTrack.id, dropTime);
      setDragPayload(null);
      setDragCursor(null);
      setHoverTrackId(null);
      setDropPreview(null);
      setSnapGuideDom(null, st.zoomLevel);
    },
    [
      clientXToTime,
      dropAssetToTimeline,
      resolveTargetTrackForAsset,
      setDragCursor,
      setDragPayload,
      setSnapGuideDom,
      showToast,
    ]
  );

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

  return (
    <div className="flex-1 flex flex-col h-full overflow-hidden min-w-0 bg-[var(--panel-bg)]">
      {/* Compact Flush Desktop NLE Timeline Toolbar (30px) */}
      <div
        role="toolbar"
        aria-label="Timeline editing toolbar"
        className="h-[30px] px-2 flex items-center justify-between gap-2 bg-[var(--panel-header)] border-b border-[var(--panel-border)] shrink-0"
      >
        {/* Left: Pointer Modes + Fast Cut & Trim Actions */}
        <div className="flex items-center gap-1.5 min-w-0 overflow-x-auto">
          <div
            role="group"
            aria-label="Pointer modes"
            className="flex items-center bg-[var(--panel-input)] border border-[var(--panel-border)] rounded-[5px] p-[2px] shrink-0"
          >
            {TOOLS.map((t) => {
              const Icon = t.icon;
              const active = activeTool === t.id;
              return (
                <KromaTooltip key={t.id} label={t.label} shortcut={t.shortcut}>
                  <button
                    type="button"
                    aria-label={t.label}
                    aria-pressed={active}
                    onClick={() => setActiveTool(t.id)}
                    className={`w-[22px] h-[18px] rounded-[3px] flex items-center justify-center transition-colors cursor-pointer ${
                      active
                        ? "bg-[var(--accent)] text-white"
                        : "text-zinc-400 hover:text-zinc-100 hover:bg-white/5"
                    }`}
                  >
                    <Icon size={11} aria-hidden="true" />
                  </button>
                </KromaTooltip>
              );
            })}
          </div>

          <span
            role="separator"
            aria-orientation="vertical"
            className="h-3.5 w-[1px] bg-[var(--panel-border)] shrink-0"
          />

          {/* Fast Cut & Ripple Trim Strip */}
          <div
            role="group"
            aria-label="Fast clip actions"
            className="flex items-center gap-0.5 shrink-0"
          >
            <KromaTooltip label="Split at Playhead" shortcut="⌘B / ⌘K">
              <button
                type="button"
                onClick={splitAtPlayhead}
                className="flex items-center gap-1 px-2 h-[22px] rounded-[4px] text-[10px] font-medium text-zinc-200 hover:text-white bg-[var(--panel-input)] hover:bg-[var(--panel-elevated)] border border-[var(--panel-border)] transition-colors cursor-pointer"
              >
                <Scissors size={10.5} className="text-[var(--accent-hover)]" aria-hidden="true" />
                <span>Split</span>
              </button>
            </KromaTooltip>

            <KromaTooltip label="Ripple Trim Start to Playhead" shortcut="Q">
              <button
                type="button"
                aria-label="Ripple trim start to playhead"
                onClick={() => trimToPlayhead("left", true)}
                className="w-[22px] h-[22px] rounded-[4px] flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/8 transition-colors cursor-pointer"
              >
                <ArrowLeftToLine size={11} aria-hidden="true" />
              </button>
            </KromaTooltip>

            <KromaTooltip label="Ripple Trim End to Playhead" shortcut="W">
              <button
                type="button"
                aria-label="Ripple trim end to playhead"
                onClick={() => trimToPlayhead("right", true)}
                className="w-[22px] h-[22px] rounded-[4px] flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/8 transition-colors cursor-pointer"
              >
                <ArrowRightToLine size={11} aria-hidden="true" />
              </button>
            </KromaTooltip>

            <KromaTooltip label="Ripple Delete Selected" shortcut="⇧Del">
              <button
                type="button"
                aria-label="Ripple delete selected clip"
                onClick={() => deleteSelectedClips(true)}
                disabled={selectedSet.size === 0}
                className="w-[22px] h-[22px] rounded-[4px] flex items-center justify-center text-zinc-400 hover:text-red-400 hover:bg-red-500/15 disabled:opacity-30 disabled:pointer-events-none transition-colors cursor-pointer"
              >
                <Trash2 size={11} aria-hidden="true" />
              </button>
            </KromaTooltip>

            <KromaTooltip label="Quick Add Title" shortcut="T">
              <button
                type="button"
                aria-label="Insert title overlay"
                onClick={() => {
                  addTextClip();
                  showToast("Inserted Title overlay at playhead");
                }}
                className="flex items-center gap-1 px-1.5 h-[22px] rounded-[4px] text-[10px] font-medium text-violet-300 hover:text-white hover:bg-violet-500/20 transition-colors cursor-pointer"
              >
                <Type size={10.5} aria-hidden="true" />
                <span className="hidden md:inline">Title</span>
              </button>
            </KromaTooltip>
          </div>

          <span
            role="separator"
            aria-orientation="vertical"
            className="h-3.5 w-[1px] bg-[var(--panel-border)] shrink-0"
          />

          {/* Snap / Link / Track Add */}
          <div
            role="group"
            aria-label="Timeline options"
            className="flex items-center gap-0.5 shrink-0"
          >
            <KromaTooltip label="Magnetic Snapping" shortcut="S">
              <button
                type="button"
                aria-label="Toggle magnetic snapping"
                aria-pressed={isSnapping}
                onClick={toggleSnapping}
                className={`w-[22px] h-[22px] rounded-[4px] flex items-center justify-center transition-colors cursor-pointer ${
                  isSnapping
                    ? "bg-[var(--accent-soft)] text-[var(--accent-hover)]"
                    : "text-zinc-500 hover:text-zinc-200 hover:bg-white/5"
                }`}
              >
                <Magnet size={11.5} aria-hidden="true" />
              </button>
            </KromaTooltip>

            <KromaTooltip label="Linked Video/Audio Selection" shortcut="⇧L">
              <button
                type="button"
                aria-label="Toggle linked selection"
                aria-pressed={linkedSelection}
                onClick={toggleLinkedSelection}
                className={`w-[22px] h-[22px] rounded-[4px] flex items-center justify-center transition-colors cursor-pointer ${
                  linkedSelection
                    ? "bg-[var(--accent-soft)] text-[var(--accent-hover)]"
                    : "text-zinc-500 hover:text-zinc-200 hover:bg-white/5"
                }`}
              >
                <Link2 size={11.5} aria-hidden="true" />
              </button>
            </KromaTooltip>

            <KromaTooltip label="Add Video Track">
              <button
                type="button"
                aria-label="Add Video Track"
                onClick={() => addTrack("video")}
                className="flex items-center gap-0.5 px-1.5 h-[22px] rounded-[4px] text-[10px] font-medium text-indigo-300 hover:bg-indigo-500/15 transition-colors cursor-pointer"
              >
                <Plus size={10} aria-hidden="true" />
                <span>V</span>
              </button>
            </KromaTooltip>
            <KromaTooltip label="Add Audio Track">
              <button
                type="button"
                aria-label="Add Audio Track"
                onClick={() => addTrack("audio")}
                className="flex items-center gap-0.5 px-1.5 h-[22px] rounded-[4px] text-[10px] font-medium text-emerald-300 hover:bg-emerald-500/15 transition-colors cursor-pointer"
              >
                <Plus size={10} aria-hidden="true" />
                <span>A</span>
              </button>
            </KromaTooltip>
          </div>
        </div>

        {/* Right: Zoom Controls */}
        <div className="flex items-center gap-1 shrink-0">
          {selectedSet.size > 1 && (
            <span className="px-1.5 py-0.5 rounded-[4px] bg-[var(--accent-soft)] text-[var(--accent-hover)] text-[9.5px] font-mono mr-1">
              {selectedSet.size} selected
            </span>
          )}
          <KromaTooltip label="Fit Sequence to View" shortcut="⇧Z">
            <button
              type="button"
              aria-label="Fit sequence to timeline view"
              onClick={handleFitZoom}
              className="w-[22px] h-[22px] rounded-[4px] flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/8 transition-colors cursor-pointer"
            >
              <Maximize size={11} aria-hidden="true" />
            </button>
          </KromaTooltip>
          <button
            type="button"
            aria-label="Zoom out timeline"
            onClick={() => zoomAroundClientX(zoomLevel / 1.25)}
            className="w-[22px] h-[22px] rounded-[4px] flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/8 transition-colors cursor-pointer"
          >
            <ZoomOut size={11} aria-hidden="true" />
          </button>
          <input
            type="range"
            aria-label="Timeline zoom"
            min={ZOOM_LIMITS.MIN}
            max={ZOOM_LIMITS.MAX}
            value={zoomLevel}
            onChange={(e) => zoomAroundClientX(parseFloat(e.target.value))}
            className="kroma-slider w-20 sm:w-24"
          />
          <button
            type="button"
            aria-label="Zoom in timeline"
            onClick={() => zoomAroundClientX(zoomLevel * 1.25)}
            className="w-[22px] h-[22px] rounded-[4px] flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/8 transition-colors cursor-pointer"
          >
            <ZoomIn size={11} aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Scrollable Multi-Track Grid */}
      <div
        ref={scrollRef}
        onPointerDown={(e) => {
          if (activeTool === "hand") {
            startHandPan(e);
          }
        }}
        className={`flex-1 overflow-auto relative bg-[var(--background)] ${
          activeTool === "hand" ? "cursor-grab active:cursor-grabbing" : ""
        }`}
      >
        <div
          style={{ width: `${TRACK_HEADER_WIDTH + contentWidthPx}px` }}
          className="relative min-h-full"
        >
          {/* Sticky HiDPI Canvas Time Ruler */}
          <div className="sticky top-0 z-30 flex h-[24px] bg-[var(--panel-header)] border-b border-[var(--panel-border)]">
            <TimelineRulerTimecode fps={project.fps} />
            <TimelineRulerCanvas
              scrollRef={scrollRef}
              zoomLevel={zoomLevel}
              timelineDuration={timelineDuration}
              contentWidthPx={contentWidthPx}
              inPoint={inPoint}
              outPoint={outPoint}
              trackHeaderWidth={TRACK_HEADER_WIDTH}
              onPointerDown={startRulerScrub}
            />
          </div>

          {/* Tracks */}
          <div
            ref={tracksContainerRef}
            className="relative"
            onPointerLeave={() => {
              if (dragPayload) {
                setDropPreview(null);
                setHoverTrackId(null);
                setSnapGuideDom(null, useEditorStore.getState().zoomLevel);
              }
            }}
          >
            {tracks.map((track) => {
              const isVideo = track.type === "video";
              const isHovered = hoverTrackId === track.id;
              const heightKey: TrackHeight = track.height ?? "normal";
              const trackHeightPx = TRACK_HEIGHT_PX[heightKey];
              const isCompact = heightKey === "compact";
              const isDropTarget = dropPreview && dropPreview.trackId === track.id;

              return (
                <div
                  key={track.id}
                  data-track-id={track.id}
                  style={{ height: `${trackHeightPx}px` }}
                  className="flex border-b border-[var(--panel-border)] relative"
                >
                  {/* Sticky Desktop NLE Track Header */}
                  <div
                    style={{ width: `${TRACK_HEADER_WIDTH}px` }}
                    className="group/hdr sticky left-0 z-20 shrink-0 bg-[var(--panel-header)] border-r border-[var(--panel-border)] px-2 flex items-center justify-between gap-1"
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className={`w-[3px] h-4 rounded-full shrink-0 ${
                          isVideo ? "bg-indigo-400" : "bg-emerald-400"
                        }`}
                      />
                      <span
                        className={`text-[10px] font-semibold tracking-tight truncate ${
                          track.isHidden || track.isMuted ? "text-zinc-500" : "text-zinc-200"
                        }`}
                      >
                        {track.name}
                      </span>
                    </div>

                    <div className="flex items-center gap-[2px]">
                      <button
                        type="button"
                        onClick={() => toggleTrackLock(track.id)}
                        aria-label={track.isLocked ? `Unlock ${track.name}` : `Lock ${track.name}`}
                        title={track.isLocked ? "Unlock Track" : "Lock Track"}
                        className={`w-[18px] h-[18px] rounded-[3px] flex items-center justify-center cursor-pointer transition-colors ${
                          track.isLocked
                            ? "text-amber-400 bg-amber-500/15"
                            : "text-zinc-500 hover:text-zinc-200 hover:bg-white/5"
                        }`}
                      >
                        {track.isLocked ? <Lock size={10} /> : <Unlock size={10} />}
                      </button>

                      {isVideo ? (
                        <button
                          type="button"
                          onClick={() => toggleTrackHidden(track.id)}
                          aria-label={track.isHidden ? `Show ${track.name}` : `Hide ${track.name}`}
                          title={track.isHidden ? "Show Track" : "Hide Track"}
                          className={`w-[18px] h-[18px] rounded-[3px] flex items-center justify-center cursor-pointer transition-colors ${
                            track.isHidden
                              ? "text-red-400 bg-red-500/15"
                              : "text-zinc-500 hover:text-zinc-200 hover:bg-white/5"
                          }`}
                        >
                          {track.isHidden ? <EyeOff size={10} /> : <Eye size={10} />}
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => toggleTrackMute(track.id)}
                            aria-label={
                              track.isMuted ? `Unmute ${track.name}` : `Mute ${track.name}`
                            }
                            title={track.isMuted ? "Unmute Track" : "Mute Track"}
                            className={`w-[18px] h-[18px] rounded-[3px] flex items-center justify-center cursor-pointer transition-colors ${
                              track.isMuted
                                ? "text-red-400 bg-red-500/15"
                                : "text-zinc-500 hover:text-zinc-200 hover:bg-white/5"
                            }`}
                          >
                            {track.isMuted ? <VolumeX size={10} /> : <Volume2 size={10} />}
                          </button>
                          <button
                            type="button"
                            onClick={() => toggleTrackSolo(track.id)}
                            aria-label={`Solo ${track.name}`}
                            title="Solo Track"
                            className={`w-[18px] h-[18px] rounded-[3px] text-[8.5px] font-bold flex items-center justify-center cursor-pointer transition-colors ${
                              track.isSolo
                                ? "bg-amber-400 text-black"
                                : "text-zinc-500 hover:text-zinc-200 hover:bg-white/5"
                            }`}
                          >
                            S
                          </button>
                        </>
                      )}

                      <button
                        type="button"
                        onClick={() => setTrackHeight(track.id, NEXT_HEIGHT[heightKey])}
                        aria-label={`Cycle ${track.name} height`}
                        title={`Track Height: ${heightKey}`}
                        className="w-[16px] h-[18px] rounded-[3px] flex items-center justify-center text-zinc-600 hover:text-zinc-200 hover:bg-white/5 cursor-pointer transition-colors"
                      >
                        <ChevronsUpDown size={9.5} />
                      </button>

                      <button
                        type="button"
                        onClick={() => removeTrack(track.id)}
                        aria-label={`Remove ${track.name}`}
                        title="Remove Track"
                        className="w-[16px] h-[18px] rounded-[3px] flex items-center justify-center text-zinc-600 opacity-40 group-hover/hdr:opacity-100 hover:text-red-400 hover:bg-red-500/10 cursor-pointer transition-all"
                      >
                        <X size={9} />
                      </button>
                    </div>
                  </div>

                  {/* Track Lane */}
                  <div
                    data-track-lane
                    onPointerEnter={(e) => {
                      if (dragPayload) updateMediaDropPreview(e, track);
                    }}
                    onPointerLeave={() => {
                      if (!dragPayload) setHoverTrackId(null);
                      setRazorLineDom(null, useEditorStore.getState().zoomLevel);
                    }}
                    onPointerMove={(e) => {
                      if (dragPayload) {
                        updateMediaDropPreview(e, track);
                        return;
                      }
                      if (activeTool === "razor") {
                        const curZoom = useEditorStore.getState().zoomLevel;
                        setRazorLineDom(clientXToTime(e.clientX, curZoom), curZoom);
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
                    className={`flex-1 relative transition-colors data-[cross-target=true]:bg-[var(--accent-soft)] ${
                      track.isLocked
                        ? "bg-[#090a0d] opacity-60"
                        : isHovered
                        ? "bg-[var(--accent-soft)]"
                        : isVideo
                        ? "bg-[#0d0f14]"
                        : "bg-[#0b1011]"
                    }`}
                  >
                    {/* Horizontally Virtualized Clips (with overscan + selected/linked pinning) */}
                    {track.items.map((clip) => {
                      const clipEnd = clip.start + clip.duration;
                      const isVisible =
                        clipEnd >= visibleStartSec && clip.start <= visibleEndSec;
                      const isPinned =
                        selectedSet.has(clip.id) ||
                        (clip.linkedClipId !== undefined && selectedSet.has(clip.linkedClipId));

                      if (!isVisible && !isPinned) return null;

                      return (
                        <TimelineClip
                          key={clip.id}
                          clip={clip}
                          trackId={track.id}
                          isTrackLocked={track.isLocked}
                          isCompact={isCompact}
                          zoomLevel={zoomLevel}
                          isSelected={selectedSet.has(clip.id)}
                          isPrimarySelected={selectedClipId === clip.id}
                          activeTool={activeTool}
                          onClipPointerDown={handleClipPointerDown}
                          onClipTrimStart={handleClipTrimStart}
                          onClipContextMenu={handleClipContextMenu}
                        />
                      );
                    })}

                    {/* Media Bin Drop Landing Ghost */}
                    {isDropTarget && dropPreview && (
                      <div
                        style={{
                          transform: `translate3d(${dropPreview.start * zoomLevel}px, 0, 0)`,
                          width: `${Math.max(14, dropPreview.duration * zoomLevel)}px`,
                        }}
                        className="absolute left-0 top-[3px] bottom-[3px] rounded-[4px] border border-dashed border-[var(--accent-hover)] bg-[var(--accent)]/25 pointer-events-none z-30 flex items-center justify-between px-1.5 text-[9.5px] font-medium text-white"
                      >
                        <span className="truncate">{dropPreview.name}</span>
                        <span className="font-mono text-[8.5px] opacity-80 ml-1 shrink-0">
                          {formatDurationCompact(dropPreview.duration)}
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

            {/* Zero-Re-render Cross-Track Move Landing Ghost */}
            <div
              ref={crossTrackGhostRef}
              style={{ display: "none" }}
              className="absolute left-0 top-0 rounded-[4px] border border-white/80 bg-[var(--accent)]/30 pointer-events-none z-30 items-center px-1.5 text-[9.5px] font-medium text-white truncate will-change-transform"
            />

            {/* Zero-Re-render Crisp Snap Guide Line */}
            <div
              ref={snapGuideRef}
              style={{ display: "none" }}
              className="absolute top-0 bottom-0 left-0 w-[1.5px] bg-amber-400 pointer-events-none z-30 will-change-transform"
            />

            {/* Zero-Re-render Razor Blade Hover Cut Line */}
            <div
              ref={razorLineRef}
              style={{ display: "none" }}
              className="absolute top-0 bottom-0 left-0 w-[1.5px] bg-rose-500 pointer-events-none z-30 will-change-transform"
            />

            {/* Zero-Re-render Live Drag / Trim Timecode HUD Pill */}
            <div
              ref={hudRef}
              style={{ display: "none" }}
              className="absolute top-0 left-0 z-50 pointer-events-none px-1.5 py-0.5 rounded-[4px] bg-black/90 border border-white/20 text-[9.5px] font-mono tabular-nums text-white whitespace-nowrap shadow-md will-change-transform"
            />
          </div>

          {/* Crisp Accent Playhead Needle */}
          <TimelinePlayhead zoomLevel={zoomLevel} scrollRef={scrollRef} />
        </div>
      </div>

      {/* Single Shared Pro NLE Clip Context Menu */}
      {contextMenu && contextMenuClip && (
        <div
          ref={contextMenuRef}
          role="menu"
          aria-label="Clip actions"
          style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
          className="fixed z-50 min-w-[204px] bg-[var(--panel-elevated)] border border-[var(--panel-border-strong)] rounded-md p-1 shadow-xl text-[11px] text-zinc-200 select-none"
        >
          <button
            type="button"
            role="menuitem"
            className={CTX_ITEM_CLS}
            onClick={() => {
              useEditorStore.getState().splitAtPlayhead();
              setContextMenu(null);
            }}
          >
            <span>Split at Playhead</span>
            <span className="text-[10px] text-zinc-400 font-mono">⌘B</span>
          </button>

          <button
            type="button"
            role="menuitem"
            className={CTX_ITEM_CLS}
            onClick={() => {
              useEditorStore.getState().duplicateClip(contextMenuClip.id);
              setContextMenu(null);
            }}
          >
            <span>Duplicate</span>
            <span className="text-[10px] text-zinc-400 font-mono">⌘D</span>
          </button>

          {contextMenuClip.linkedClipId && (
            <button
              type="button"
              role="menuitem"
              className={CTX_ITEM_CLS}
              onClick={() => {
                useEditorStore.getState().unlinkClip(contextMenuClip.id);
                setContextMenu(null);
              }}
            >
              <span>Unlink Audio / Video</span>
            </button>
          )}

          <div role="separator" className={CTX_SEP_CLS} />

          {/* Quick Speed Presets */}
          {(contextMenuClip.kind === "video" || contextMenuClip.kind === "audio") && (
            <div className="px-2 py-1 flex items-center justify-between gap-2">
              <span className="text-[10px] text-zinc-400">Speed</span>
              <div className="flex items-center gap-0.5">
                {SPEED_OPTIONS.map((spd) => {
                  const active = Math.abs(contextMenuClip.speed - spd) < 0.05;
                  return (
                    <button
                      key={spd}
                      type="button"
                      onClick={() => {
                        useEditorStore
                          .getState()
                          .updateClip(contextMenuClip.id, { speed: spd }, true);
                        setContextMenu(null);
                      }}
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

          {(contextMenuClip.kind === "audio" || contextMenuClip.kind === "video") && (
            <button
              type="button"
              role="menuitem"
              className={CTX_ITEM_CLS}
              onClick={() => {
                useEditorStore
                  .getState()
                  .updateClip(contextMenuClip.id, { muted: !contextMenuClip.muted }, true);
                setContextMenu(null);
              }}
            >
              <span>{contextMenuClip.muted ? "Unmute Clip" : "Mute Clip"}</span>
            </button>
          )}

          <button
            type="button"
            role="menuitem"
            className={CTX_ITEM_CLS}
            onClick={() => {
              useEditorStore.getState().resetClipEffects(contextMenuClip.id);
              setContextMenu(null);
            }}
          >
            <span>Reset Effects &amp; Speed</span>
          </button>

          <div role="separator" className={CTX_SEP_CLS} />

          <button
            type="button"
            role="menuitem"
            className={CTX_ITEM_CLS}
            onClick={() => {
              useEditorStore.getState().deleteClip(contextMenuClip.id);
              setContextMenu(null);
            }}
          >
            <span>Delete</span>
            <span className="text-[10px] text-zinc-400 font-mono">Del</span>
          </button>

          <button
            type="button"
            role="menuitem"
            className="w-full flex items-center justify-between gap-4 px-2 py-1 rounded-[4px] outline-none cursor-pointer text-left text-red-400 hover:bg-red-600 hover:text-white transition-colors"
            onClick={() => {
              useEditorStore.getState().rippleDeleteClip(contextMenuClip.id);
              setContextMenu(null);
            }}
          >
            <span>Ripple Delete</span>
            <span className="text-[10px] opacity-75 font-mono">⇧Del</span>
          </button>
        </div>
      )}
    </div>
  );
}
