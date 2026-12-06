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
import { getSequenceDuration, useEditorStore } from "../../../stores/useEditorStore";
import {
  formatDurationCompact,
  formatRulerLabel,
  formatTimecode,
} from "../../../utils/timecode";
import {
  calculateEdgeSnap,
  calculateSnapPosition,
  computeRulerStep,
} from "../utils/snapHelper";
import { TimelineClip } from "./TimelineClip";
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

interface DragPreviewState {
  clipId: string;
  linkedClipId?: string;
  originTrackId: string;
  targetTrackId: string;
  previewStart: number;
  linkedPreviewStart?: number;
  duration: number;
  clipName: string;
  clipKind: ClipModel["kind"];
  deltaSec: number;
}

interface TrimPreviewState {
  clipId: string;
  linkedClipId?: string;
  edge: "left" | "right";
  start: number;
  duration: number;
  trimIn: number;
  linkedStart?: number;
  linkedDuration?: number;
  linkedTrimIn?: number;
}

interface DropPreviewState {
  trackId: string;
  start: number;
  duration: number;
  name: string;
  kind: "video" | "audio" | "image";
}

export function Timeline() {
  const tracks = useEditorStore((s) => s.tracks);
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

  const [snapGuideTime, setSnapGuideTime] = useState<number | null>(null);
  const [razorHoverTime, setRazorHoverTime] = useState<number | null>(null);
  const [hoverTrackId, setHoverTrackId] = useState<string | null>(null);
  const [dragPreview, setDragPreview] = useState<DragPreviewState | null>(null);
  const [trimPreview, setTrimPreview] = useState<TrimPreviewState | null>(null);
  const [dropPreview, setDropPreview] = useState<DropPreviewState | null>(null);

  // Mutable refs for gesture tracking (zero listener churn during pointermove!)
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
  } | null>(null);

  const panSessionRef = useRef<{
    startX: number;
    startScrollLeft: number;
  } | null>(null);

  const selectedSet = useMemo(() => {
    const s = new Set(selectedClipIds);
    if (selectedClipId) s.add(selectedClipId);
    return s;
  }, [selectedClipIds, selectedClipId]);

  const seqDuration = useMemo(() => getSequenceDuration(tracks), [tracks]);
  const timelineDuration = Math.max(60, seqDuration + 30);
  const contentWidthPx = Math.max(1100, Math.ceil(timelineDuration * zoomLevel));

  // Adaptive major & minor ticks so labels never overlap at any zoom level
  const { major: majorStep, minor: minorStep } = useMemo(
    () => computeRulerStep(zoomLevel),
    [zoomLevel]
  );

  const rulerTicks = useMemo(() => {
    const majors: number[] = [];
    const minors: number[] = [];
    const subCount = Math.max(1, Math.round(majorStep / minorStep));
    for (let t = 0; t <= timelineDuration + 0.0001; t += majorStep) {
      const majorT = Math.round(t * 1000) / 1000;
      majors.push(majorT);
      for (let i = 1; i < subCount; i++) {
        const mt = Math.round((majorT + i * minorStep) * 1000) / 1000;
        if (mt <= timelineDuration) minors.push(mt);
      }
    }
    return { majors, minors };
  }, [timelineDuration, majorStep, minorStep]);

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
          scrollRef.current.scrollLeft = Math.max(0, timeAtAnchor * nextZoom - anchorOffsetPx);
        }
      });
    },
    [setZoomLevel]
  );

  const handleFitZoom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const curSeqDur = getSequenceDuration(useEditorStore.getState().tracks);
    const usableW = Math.max(300, el.clientWidth - TRACK_HEADER_WIDTH - 40);
    setZoomLevel(usableW / Math.max(5, curSeqDur));
    el.scrollLeft = 0;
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
      setSnapGuideTime(null);
    }
  }, [dragPayload]);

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

  // Stable callback for TimelineClip pointerDown (keeps React.memo intact!)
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

      dragSessionRef.current = {
        clip,
        linkedClip,
        originTrackId: trackId,
        startX: e.clientX,
        startScrollLeft: scrollRef.current?.scrollLeft ?? 0,
        hasMoved: false,
        latestStart: clip.start,
        latestTrackId: trackId,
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

        setSnapGuideTime(guide);
        setDragPreview({
          clipId: sess.clip.id,
          linkedClipId: sess.linkedClip?.id,
          originTrackId: sess.originTrackId,
          targetTrackId,
          previewStart: finalStart,
          linkedPreviewStart: sess.linkedClip
            ? Math.max(0, sess.linkedClip.start + actualDelta)
            : undefined,
          duration: sess.clip.duration,
          clipName: sess.clip.name,
          clipKind: sess.clip.kind,
          deltaSec: actualDelta,
        });
      };

      const onUp = () => {
        const sess = dragSessionRef.current;
        dragSessionRef.current = null;
        setDragPreview(null);
        setSnapGuideTime(null);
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
    [clientXToTime, moveClip, setSelectedClipId, splitClipAt, toggleClipSelection]
  );

  // Stable callback for TimelineClip trim handles (zero store mutations mid-drag!)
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
          const rawEnd = Math.max(minEnd, Math.min(maxEnd, initialStart + initialDuration + deltaSec));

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
        const dTrim = nextTrimIn - initialTrimIn;

        setSnapGuideTime(guide);
        setTrimPreview({
          clipId: c.id,
          linkedClipId: lc?.id,
          edge: ed,
          start: nextStart,
          duration: nextDuration,
          trimIn: nextTrimIn,
          linkedStart: lc ? Math.max(0, lc.start + dStart) : undefined,
          linkedDuration: lc ? Math.max(MIN_CLIP_DURATION, lc.duration + dDur) : undefined,
          linkedTrimIn: lc
            ? isInfiniteKind(lc.kind)
              ? 0
              : Math.max(0, lc.trimIn + dTrim)
            : undefined,
        });
      };

      const onUp = () => {
        const sess = trimSessionRef.current;
        trimSessionRef.current = null;
        setTrimPreview(null);
        setSnapGuideTime(null);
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
    [setSelectedClipId, trimClip]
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
      setSnapGuideTime(guide);
      setDropPreview({
        trackId: targetTrack.id,
        start: dropTime,
        duration: payload.asset.duration,
        name: payload.asset.name,
        kind: payload.asset.kind,
      });
    },
    [clientXToTime, resolveTargetTrackForAsset]
  );

  const handleTrackPointerUp = useCallback(
    (e: React.PointerEvent, track: Track) => {
      const payload = useEditorStore.getState().dragPayload;
      if (!payload) return;

      const targetTrack = resolveTargetTrackForAsset(track.id, payload.asset.kind);
      if (!targetTrack) {
        showToast(`All ${payload.asset.kind === "audio" ? "audio" : "video"} tracks are locked`);
        setDragPayload(null);
        setDragCursor(null);
        setHoverTrackId(null);
        setDropPreview(null);
        setSnapGuideTime(null);
        return;
      }

      const st = useEditorStore.getState();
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
      setSnapGuideTime(null);
    },
    [
      clientXToTime,
      dropAssetToTimeline,
      resolveTargetTrackForAsset,
      setDragCursor,
      setDragPayload,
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

  // Compute active HUD readout for drag or trim
  const activeHud = useMemo(() => {
    if (dragPreview) {
      const sign = dragPreview.deltaSec >= 0 ? "+" : "-";
      return {
        xPx: TRACK_HEADER_WIDTH + dragPreview.previewStart * zoomLevel,
        label: `${formatTimecode(dragPreview.previewStart, project.fps)} (${sign}${formatDurationCompact(
          Math.abs(dragPreview.deltaSec)
        )})`,
      };
    }
    if (trimPreview) {
      const edgeTime =
        trimPreview.edge === "left"
          ? trimPreview.start
          : trimPreview.start + trimPreview.duration;
      return {
        xPx: TRACK_HEADER_WIDTH + edgeTime * zoomLevel,
        label: `Dur ${formatDurationCompact(trimPreview.duration)} · ${
          trimPreview.edge === "left" ? "In" : "Out"
        } ${formatTimecode(edgeTime, project.fps)}`,
      };
    }
    return null;
  }, [dragPreview, trimPreview, zoomLevel, project.fps]);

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

          <span role="separator" aria-orientation="vertical" className="h-3.5 w-[1px] bg-[var(--panel-border)] shrink-0" />

          {/* Fast Cut & Ripple Trim Strip */}
          <div role="group" aria-label="Fast clip actions" className="flex items-center gap-0.5 shrink-0">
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

          <span role="separator" aria-orientation="vertical" className="h-3.5 w-[1px] bg-[var(--panel-border)] shrink-0" />

          {/* Snap / Link / Track Add */}
          <div role="group" aria-label="Timeline options" className="flex items-center gap-0.5 shrink-0">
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
          {/* Sticky Time Ruler */}
          <div className="sticky top-0 z-30 flex h-[24px] bg-[var(--panel-header)] border-b border-[var(--panel-border)]">
            <TimelineRulerTimecode fps={project.fps} />

            <div
              className="flex-1 relative cursor-pointer select-none overflow-hidden"
              onPointerDown={startRulerScrub}
            >
              {/* In/Out Range Highlight */}
              {inPoint !== null && outPoint !== null && outPoint > inPoint && (
                <div
                  className="absolute top-0 bottom-0 bg-[var(--accent-soft)] border-x border-[var(--accent)] pointer-events-none"
                  style={{
                    left: `${inPoint * zoomLevel}px`,
                    width: `${(outPoint - inPoint) * zoomLevel}px`,
                  }}
                />
              )}
              {inPoint !== null && (
                <div
                  style={{ left: `${inPoint * zoomLevel}px` }}
                  className="absolute top-0 bottom-0 w-[2px] bg-[var(--accent)] pointer-events-none"
                />
              )}
              {outPoint !== null && (
                <div
                  style={{ left: `${outPoint * zoomLevel}px` }}
                  className="absolute top-0 bottom-0 w-[2px] bg-[var(--accent)] pointer-events-none"
                />
              )}

              {/* Minor Sub-Ticks */}
              {rulerTicks.minors.map((t) => (
                <div
                  key={`m-${t}`}
                  style={{ left: `${t * zoomLevel}px` }}
                  className="absolute bottom-0 h-[4px] w-[1px] bg-white/10 pointer-events-none"
                />
              ))}

              {/* Major Ticks + Adaptive Non-Overlapping Labels */}
              {rulerTicks.majors.map((t) => (
                <div
                  key={`M-${t}`}
                  style={{ left: `${t * zoomLevel}px` }}
                  className="absolute top-0 bottom-0 flex flex-col justify-between pointer-events-none"
                >
                  <span className="text-[9px] font-mono tabular-nums text-zinc-500 pl-1 pt-[2px] leading-none whitespace-nowrap">
                    {formatRulerLabel(t, majorStep)}
                  </span>
                  <div className="h-[7px] w-[1px] bg-white/20" />
                </div>
              ))}
            </div>
          </div>

          {/* Tracks */}
          <div
            className="relative"
            onPointerLeave={() => {
              if (dragPayload) {
                setDropPreview(null);
                setHoverTrackId(null);
                setSnapGuideTime(null);
              }
            }}
          >
            {tracks.map((track) => {
              const isVideo = track.type === "video";
              const isHovered = hoverTrackId === track.id;
              const heightKey: TrackHeight = track.height ?? "normal";
              const trackHeightPx = TRACK_HEIGHT_PX[heightKey];
              const isCompact = heightKey === "compact";
              const isCrossTrackTarget =
                dragPreview &&
                dragPreview.targetTrackId === track.id &&
                dragPreview.originTrackId !== track.id;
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
                            aria-label={track.isMuted ? `Unmute ${track.name}` : `Mute ${track.name}`}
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
                    onPointerEnter={(e) => {
                      if (dragPayload) updateMediaDropPreview(e, track);
                    }}
                    onPointerLeave={() => {
                      if (!dragPayload) setHoverTrackId(null);
                      setRazorHoverTime(null);
                    }}
                    onPointerMove={(e) => {
                      if (dragPayload) {
                        updateMediaDropPreview(e, track);
                        return;
                      }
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
                    className={`flex-1 relative transition-colors ${
                      track.isLocked
                        ? "bg-[#090a0d] opacity-60"
                        : isHovered || isCrossTrackTarget
                        ? "bg-[var(--accent-soft)]"
                        : isVideo
                        ? "bg-[#0d0f14]"
                        : "bg-[#0b1011]"
                    }`}
                  >
                    {track.items.map((clip) => {
                      const isDraggingMain = dragPreview?.clipId === clip.id;
                      const isDraggingLinked = dragPreview?.linkedClipId === clip.id;
                      const isHiddenByCrossTrackDrag = Boolean(
                        isDraggingMain &&
                          dragPreview &&
                          dragPreview.targetTrackId !== dragPreview.originTrackId
                      );

                      const isTrimMain = trimPreview?.clipId === clip.id;
                      const isTrimLinked = trimPreview?.linkedClipId === clip.id;

                      let previewStart: number | undefined;
                      let previewDuration: number | undefined;
                      let previewTrimIn: number | undefined;

                      if (isDraggingMain && dragPreview && !isHiddenByCrossTrackDrag) {
                        previewStart = dragPreview.previewStart;
                      } else if (isDraggingLinked && dragPreview) {
                        previewStart = dragPreview.linkedPreviewStart;
                      } else if (isTrimMain && trimPreview) {
                        previewStart = trimPreview.start;
                        previewDuration = trimPreview.duration;
                        previewTrimIn = trimPreview.trimIn;
                      } else if (isTrimLinked && trimPreview) {
                        previewStart = trimPreview.linkedStart;
                        previewDuration = trimPreview.linkedDuration;
                        previewTrimIn = trimPreview.linkedTrimIn;
                      }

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
                          isDragging={isDraggingMain || isDraggingLinked}
                          isTrimming={isTrimMain || isTrimLinked}
                          isHiddenByCrossTrackDrag={isHiddenByCrossTrackDrag}
                          previewStart={previewStart}
                          previewDuration={previewDuration}
                          previewTrimIn={previewTrimIn}
                          activeTool={activeTool}
                          onClipPointerDown={handleClipPointerDown}
                          onClipTrimStart={handleClipTrimStart}
                        />
                      );
                    })}

                    {/* Cross-Track Move Landing Ghost */}
                    {isCrossTrackTarget && dragPreview && (
                      <div
                        style={{
                          transform: `translate3d(${dragPreview.previewStart * zoomLevel}px, 0, 0)`,
                          width: `${Math.max(12, dragPreview.duration * zoomLevel)}px`,
                        }}
                        className="absolute left-0 top-[3px] bottom-[3px] rounded-[4px] border border-white/80 bg-[var(--accent)]/30 pointer-events-none z-30 flex items-center px-1.5 text-[9.5px] font-medium text-white truncate"
                      >
                        {dragPreview.clipName}
                      </div>
                    )}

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

            {/* Crisp Snap Guide Line */}
            {snapGuideTime !== null && (
              <div
                style={{ transform: `translate3d(${TRACK_HEADER_WIDTH + snapGuideTime * zoomLevel}px, 0, 0)` }}
                className="absolute top-0 bottom-0 left-0 w-[1.5px] bg-amber-400 pointer-events-none z-30 will-change-transform"
              />
            )}

            {/* Razor Blade Hover Cut Line */}
            {activeTool === "razor" && razorHoverTime !== null && (
              <div
                style={{ transform: `translate3d(${TRACK_HEADER_WIDTH + razorHoverTime * zoomLevel}px, 0, 0)` }}
                className="absolute top-0 bottom-0 left-0 w-[1.5px] bg-rose-500 pointer-events-none z-30 will-change-transform"
              />
            )}

            {/* Live Drag / Trim Timecode HUD Pill */}
            {activeHud && (
              <div
                style={{ transform: `translate3d(${activeHud.xPx}px, 4px, 0)` }}
                className="absolute top-0 left-0 z-50 pointer-events-none px-1.5 py-0.5 rounded-[4px] bg-black/90 border border-white/20 text-[9.5px] font-mono tabular-nums text-white whitespace-nowrap shadow-md"
              >
                {activeHud.label}
              </div>
            )}
          </div>

          {/* Crisp Accent Playhead Needle */}
          <TimelinePlayhead zoomLevel={zoomLevel} scrollRef={scrollRef} />
        </div>
      </div>
    </div>
  );
}
