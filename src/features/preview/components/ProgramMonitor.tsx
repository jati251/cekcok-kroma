import React, { useEffect, useRef, useState } from "react";
import {
  Camera,
  ChevronLeft,
  ChevronRight,
  LayoutTemplate,
  Loader2,
  Maximize2,
  Pause,
  Play,
  Repeat,
  RotateCw,
  SkipBack,
  SkipForward,
  Sparkles,
  Upload,
  Volume2,
  VolumeX,
  Zap,
} from "lucide-react";
import { getSequenceDuration, useEditorStore } from "../../../stores/useEditorStore";
import { sharedAudioEngine } from "../../../engine/audioEngine";
import { sharedStageEngine } from "../../../engine/stageEngine";
import { getLivePlayhead, subscribePlayhead } from "../../../engine/playbackClock";
import { GpuPreviewStage, PreviewStageStats } from "./GpuPreviewStage";
import {
  generateDemoAssets,
  importMediaWithNativeDialog,
  ingestFiles,
  isTauriEnv,
} from "../../../engine/mediaLoader";
import { formatTimecode } from "../../../utils/timecode";
import { PreviewQuality, TimelineClip, ZoomMode } from "../../../types/editor";
import { KromaTooltip } from "../../../components/KromaTooltip";
import { VIDEO_TEMPLATES } from "../../templates";

const QUALITY_LABELS: Record<PreviewQuality, string> = {
  auto: "Auto",
  full: "Full",
  half: "1/2",
  quarter: "1/4",
};

function formatScaleFraction(scale: number): string {
  if (scale >= 0.95) return "Full";
  if (scale >= 0.7) return "3/4";
  if (scale >= 0.45) return "1/2";
  if (scale >= 0.32) return "3/8";
  return "1/4";
}

function estimateClipBaseSize(
  clip: TimelineClip,
  projectW: number,
  projectH: number
): { w: number; h: number } {
  if (clip.kind === "text" && clip.textStyle) {
    const lines = (clip.textStyle.text || "Title").split("\n");
    const maxChars = Math.max(4, ...lines.map((l) => l.length));
    const fs = Math.max(12, clip.textStyle.fontSize);
    const padX = clip.textStyle.backgroundOpacity > 0 ? fs * 0.9 : fs * 0.4;
    const padY = clip.textStyle.backgroundOpacity > 0 ? fs * 0.5 : fs * 0.3;
    const estW = Math.min(projectW * 0.96, Math.max(fs * 3, maxChars * fs * 0.62 + padX));
    const estH = Math.max(fs * 1.4, lines.length * fs * 1.24 + padY);
    return { w: estW, h: estH };
  }

  const srcW = clip.width && clip.width > 0 ? clip.width : projectW;
  const srcH = clip.height && clip.height > 0 ? clip.height : projectH;
  const srcRatio = srcW / srcH;
  const dstRatio = projectW / projectH;
  if (srcRatio > dstRatio) {
    return { w: projectW, h: projectW / srcRatio };
  }
  return { w: projectH * srcRatio, h: projectH };
}

/**
 * Isolated timecode display driven by zero-overhead playback clock subscription.
 * Updates DOM text directly so playback & scrubbing never trigger React re-renders.
 */
function MonitorTimecode({ fps }: { fps: number }) {
  const spanRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const el = spanRef.current;
    if (!el) return;
    let lastText = formatTimecode(getLivePlayhead(), fps);
    el.textContent = lastText;
    const textNode = el.firstChild;

    let lastPaint = 0;
    return subscribePlayhead((pos, playing) => {
      const now = performance.now();
      if (playing && now - lastPaint < 66) return;
      lastPaint = now;
      const nextText = formatTimecode(pos, fps);
      if (nextText === lastText) return;
      lastText = nextText;
      if (textNode && textNode.nodeType === Node.TEXT_NODE) {
        textNode.nodeValue = nextText;
      } else if (spanRef.current) {
        spanRef.current.textContent = nextText;
      }
    });
  }, [fps]);

  return (
    <span
      ref={spanRef}
      className="font-mono tabular-nums text-[11px] font-semibold text-[var(--accent-hover)]"
    />
  );
}

type TransformInteraction =
  | {
      mode: "move";
      clipId: string;
      startClientX: number;
      startClientY: number;
      origX: number;
      origY: number;
      invScale: number;
      hasPushedHistory: boolean;
    }
  | {
      mode: "scale";
      clipId: string;
      centerClientX: number;
      centerClientY: number;
      startDist: number;
      origScale: number;
      hasPushedHistory: boolean;
    }
  | {
      mode: "rotate";
      clipId: string;
      centerClientX: number;
      centerClientY: number;
      startAngleDeg: number;
      origRotation: number;
      hasPushedHistory: boolean;
    };

interface ProgramMonitorProps {
  simplified?: boolean;
}

export function ProgramMonitor({ simplified = false }: ProgramMonitorProps) {
  // Primitive / fine-grained selectors only — never subscribe to full `tracks` reference!
  const totalDuration = useEditorStore((s) => getSequenceDuration(s.tracks));
  const project = useEditorStore((s) => s.project);
  const lowResProxyMode = useEditorStore((s) => s.lowResProxyMode);
  const previewQuality = useEditorStore((s) => s.previewQuality);
  const setPreviewQuality = useEditorStore((s) => s.setPreviewQuality);
  const setPlayheadPosition = useEditorStore((s) => s.setPlayheadPosition);
  const updateClipTransform = useEditorStore((s) => s.updateClipTransform);
  const pushHistory = useEditorStore((s) => s.pushHistory);
  const isPlaying = useEditorStore((s) => s.isPlaying);
  const setIsPlaying = useEditorStore((s) => s.setIsPlaying);
  const playbackRate = useEditorStore((s) => s.playbackRate);
  const setPlaybackRate = useEditorStore((s) => s.setPlaybackRate);
  const isLooping = useEditorStore((s) => s.isLooping);
  const toggleLooping = useEditorStore((s) => s.toggleLooping);
  const stepFrame = useEditorStore((s) => s.stepFrame);
  const inPoint = useEditorStore((s) => s.inPoint);
  const outPoint = useEditorStore((s) => s.outPoint);
  const setInPoint = useEditorStore((s) => s.setInPoint);
  const setOutPoint = useEditorStore((s) => s.setOutPoint);
  const masterVolume = useEditorStore((s) => s.masterVolume);
  const setMasterVolume = useEditorStore((s) => s.setMasterVolume);
  const isMasterMuted = useEditorStore((s) => s.isMasterMuted);
  const toggleMasterMute = useEditorStore((s) => s.toggleMasterMute);
  const addAssets = useEditorStore((s) => s.addAssets);
  const updateAsset = useEditorStore((s) => s.updateAsset);
  const addAssetAtPlayhead = useEditorStore((s) => s.addAssetAtPlayhead);
  const appendAssetToTimeline = useEditorStore((s) => s.appendAssetToTimeline);
  const applyTemplate = useEditorStore((s) => s.applyTemplate);
  const setLeftDrawerTab = useEditorStore((s) => s.setLeftDrawerTab);
  const showToast = useEditorStore((s) => s.showToast);

  // Selector returns null while playing (and skips locked/hidden tracks) so ProgramMonitor never re-renders on playhead ticks
  const draggableClip = useEditorStore<TimelineClip | null>((s) => {
    if (s.isPlaying || !s.selectedClipId) return null;
    const pos = s.playheadPosition;
    for (const t of s.tracks) {
      if (t.type !== "video" || t.isHidden || t.isLocked) continue;
      const found = t.items.find((c) => c.id === s.selectedClipId);
      if (found && pos >= found.start && pos < found.start + found.duration) {
        return found;
      }
    }
    return null;
  });

  const wellRef = useRef<HTMLDivElement>(null);
  const frameBoxRef = useRef<HTMLDivElement>(null);
  const meterLeftRef = useRef<HTMLDivElement>(null);
  const meterRightRef = useRef<HTMLDivElement>(null);
  const lastMeterRef = useRef({ left: -1, right: -1 });
  const statsBadgeRef = useRef<HTMLSpanElement>(null);
  const lastStatsTextRef = useRef("");
  const quickImportRef = useRef<HTMLInputElement>(null);
  const interactionRef = useRef<TransformInteraction | null>(null);

  const [wellSize, setWellSize] = useState({ w: 0, h: 0 });
  const [zoomMode, setZoomMode] = useState<ZoomMode>("fit");
  const [bypassEffects, setBypassEffects] = useState(false);
  const [showSafeMargins, setShowSafeMargins] = useState(false);
  const [snapshotFlash, setSnapshotFlash] = useState(false);
  const [activeTransformMode, setActiveTransformMode] = useState<
    "move" | "scale" | "rotate" | null
  >(null);
  const [snapGuides, setSnapGuides] = useState<{ x: boolean; y: boolean }>({
    x: false,
    y: false,
  });
  const [isLoadingDemo, setIsLoadingDemo] = useState(false);

  const hasClips = totalDuration > 0;

  // Measure the monitor recess container so aspect-ratio framing & true 25%-150% zoom are exact
  useEffect(() => {
    const well = wellRef.current;
    if (!well) return;
    const update = () => {
      const w = well.clientWidth;
      const h = well.clientHeight;
      setWellSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(well);
    return () => ro.disconnect();
  }, []);

  // Sync external Web Audio engine master bus with store state
  useEffect(() => {
    sharedAudioEngine.setMasterVolume(masterVolume);
    sharedAudioEngine.setMasterMute(isMasterMuted);
  }, [masterVolume, isMasterMuted]);

  const handleMeterUpdate = (levels: { left: number; right: number }) => {
    const l = Math.round(Math.min(1, levels.left) * 100) / 100;
    const r = Math.round(Math.min(1, levels.right) * 100) / 100;
    if (meterLeftRef.current && Math.abs(lastMeterRef.current.left - l) >= 0.01) {
      lastMeterRef.current.left = l;
      meterLeftRef.current.style.transform = `scaleY(${l})`;
    }
    if (meterRightRef.current && Math.abs(lastMeterRef.current.right - r) >= 0.01) {
      lastMeterRef.current.right = r;
      meterRightRef.current.style.transform = `scaleY(${r})`;
    }
  };

  const handleStatsUpdate = (stats: PreviewStageStats) => {
    const el = statsBadgeRef.current;
    if (!el) return;
    const nextText =
      stats.fps > 0
        ? `${stats.fps}fps · ${formatScaleFraction(stats.renderScale)}${
            stats.activeVideos > 1 ? ` · ${stats.activeVideos}L` : ""
          }`
        : "";
    if (nextText === lastStatsTextRef.current) return;
    lastStatsTextRef.current = nextText;
    el.textContent = nextText;
    el.style.opacity = nextText ? "1" : "0";
  };

  // Compute exact canvas display dimensions in CSS pixels (leave room for rotation/corner handles)
  const availW = Math.max(120, wellSize.w - 36);
  const availH = Math.max(80, wellSize.h - 60);
  const fitScale = Math.min(
    availW / Math.max(1, project.width),
    availH / Math.max(1, project.height)
  );
  const displayScale =
    zoomMode === "150%"
      ? 1.5
      : zoomMode === "100%"
        ? 1.0
        : zoomMode === "50%"
          ? 0.5
          : zoomMode === "25%"
            ? 0.25
            : fitScale;

  const boxW =
    wellSize.w > 0 ? Math.max(48, Math.round(project.width * displayScale)) : 0;
  const boxH =
    wellSize.h > 0 ? Math.max(48, Math.round(project.height * displayScale)) : 0;

  const handleTogglePlay = () => {
    if (!isPlaying && !hasClips) {
      showToast("Add media or choose a template first");
      return;
    }
    sharedAudioEngine.resume();
    const pos = getLivePlayhead();
    if (!isPlaying && hasClips && pos >= totalDuration - 0.05) {
      setPlayheadPosition(inPoint ?? 0);
    }
    if (!isPlaying && playbackRate !== 1) {
      setPlaybackRate(1);
    }
    setIsPlaying(!isPlaying);
  };

  const handleSnapshot = () => {
    try {
      const st = useEditorStore.getState();
      const pos = getLivePlayhead();
      const url = sharedStageEngine.captureSnapshot(st.tracks, st.project, pos, bypassEffects);
      if (!url) {
        showToast("Snapshot failed");
        return;
      }
      const a = document.createElement("a");
      a.href = url;
      a.download = `frame_${formatTimecode(pos, project.fps).replace(/:/g, "-")}.png`;
      a.click();
      setSnapshotFlash(true);
      setTimeout(() => setSnapshotFlash(false), 160);
      showToast("Exported frame PNG");
    } catch {
      showToast("Snapshot failed");
    }
  };

  // Interactive canvas transform handlers (move / corner resize / rotation; lazy 1-undo push)
  const beginMove = (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || !draggableClip || !frameBoxRef.current) return;
    const rect = frameBoxRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    interactionRef.current = {
      mode: "move",
      clipId: draggableClip.id,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origX: draggableClip.transform.x,
      origY: draggableClip.transform.y,
      invScale: project.width / rect.width,
      hasPushedHistory: false,
    };
  };

  const beginScale = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 || !draggableClip || !frameBoxRef.current) return;
    const rect = frameBoxRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const scaleToScreen = rect.width / project.width;
    const centerClientX = rect.left + rect.width / 2 + draggableClip.transform.x * scaleToScreen;
    const centerClientY = rect.top + rect.height / 2 + draggableClip.transform.y * scaleToScreen;
    const startDist = Math.max(
      12,
      Math.hypot(e.clientX - centerClientX, e.clientY - centerClientY)
    );

    interactionRef.current = {
      mode: "scale",
      clipId: draggableClip.id,
      centerClientX,
      centerClientY,
      startDist,
      origScale: draggableClip.transform.scale,
      hasPushedHistory: false,
    };
  };

  const beginRotate = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 || !draggableClip || !frameBoxRef.current) return;
    const rect = frameBoxRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const scaleToScreen = rect.width / project.width;
    const centerClientX = rect.left + rect.width / 2 + draggableClip.transform.x * scaleToScreen;
    const centerClientY = rect.top + rect.height / 2 + draggableClip.transform.y * scaleToScreen;
    const startAngleDeg =
      (Math.atan2(e.clientY - centerClientY, e.clientX - centerClientX) * 180) / Math.PI;

    interactionRef.current = {
      mode: "rotate",
      clipId: draggableClip.id,
      centerClientX,
      centerClientY,
      startAngleDeg,
      origRotation: draggableClip.transform.rotation,
      hasPushedHistory: false,
    };
  };

  const handleTransformPointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const active = interactionRef.current;
    if (!active) return;

    if (active.mode === "move") {
      if (
        !active.hasPushedHistory &&
        Math.hypot(e.clientX - active.startClientX, e.clientY - active.startClientY) < 2.5
      ) {
        return;
      }
      if (!active.hasPushedHistory) {
        active.hasPushedHistory = true;
        pushHistory();
        setActiveTransformMode("move");
      }
      let dx = Math.round((e.clientX - active.startClientX) * active.invScale);
      let dy = Math.round((e.clientY - active.startClientY) * active.invScale);
      if (e.shiftKey) {
        if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
        else dx = 0;
      }
      const rawX = active.origX + dx;
      const rawY = active.origY + dy;
      const snapX = Math.abs(rawX) < 10;
      const snapY = Math.abs(rawY) < 10;
      setSnapGuides((prev) =>
        prev.x === snapX && prev.y === snapY ? prev : { x: snapX, y: snapY }
      );
      updateClipTransform(active.clipId, {
        x: snapX ? 0 : rawX,
        y: snapY ? 0 : rawY,
      });
    } else if (active.mode === "scale") {
      const dist = Math.max(
        6,
        Math.hypot(e.clientX - active.centerClientX, e.clientY - active.centerClientY)
      );
      let nextScale = Math.round(active.origScale * (dist / active.startDist));
      if (Math.abs(nextScale - 100) <= 2) nextScale = 100;
      nextScale = Math.max(5, Math.min(500, nextScale));
      if (!active.hasPushedHistory) {
        if (nextScale === active.origScale) return;
        active.hasPushedHistory = true;
        pushHistory();
        setActiveTransformMode("scale");
      }
      updateClipTransform(active.clipId, { scale: nextScale });
    } else if (active.mode === "rotate") {
      const curAngle =
        (Math.atan2(e.clientY - active.centerClientY, e.clientX - active.centerClientX) * 180) /
        Math.PI;
      let nextRot = active.origRotation + (curAngle - active.startAngleDeg);
      // Normalize to [-180, 180]
      while (nextRot > 180) nextRot -= 360;
      while (nextRot < -180) nextRot += 360;
      if (e.shiftKey) {
        nextRot = Math.round(nextRot / 15) * 15;
      } else {
        // Gentle magnetic snap to cardinal angles (0, ±90, ±180)
        for (const cardinal of [-180, -90, 0, 90, 180]) {
          if (Math.abs(nextRot - cardinal) <= 2.5) {
            nextRot = cardinal === -180 ? 180 : cardinal;
            break;
          }
        }
        nextRot = Math.round(nextRot);
      }
      if (!active.hasPushedHistory) {
        if (nextRot === active.origRotation) return;
        active.hasPushedHistory = true;
        pushHistory();
        setActiveTransformMode("rotate");
      }
      updateClipTransform(active.clipId, { rotation: nextRot });
    }
  };

  const endTransform = () => {
    if (!interactionRef.current) return;
    interactionRef.current = null;
    setActiveTransformMode(null);
    setSnapGuides({ x: false, y: false });
  };

  const handleCanvasDoubleClick = () => {
    if (!draggableClip) return;
    const isCentered = draggableClip.transform.x === 0 && draggableClip.transform.y === 0;
    if (isCentered) {
      updateClipTransform(draggableClip.id, { scale: 100, rotation: 0 }, true);
      showToast(`Reset scale & rotation for "${draggableClip.name}"`);
    } else {
      updateClipTransform(draggableClip.id, { x: 0, y: 0 }, true);
      showToast(`Centered "${draggableClip.name}"`);
    }
  };

  const handleQuickImportTrigger = async () => {
    if (isTauriEnv()) {
      const loaded = await importMediaWithNativeDialog(
        (id, patch) => updateAsset(id, patch),
        (msg) => msg && showToast(msg),
        lowResProxyMode
      );
      if (loaded && loaded.length > 0) {
        addAssets(loaded);
        for (const asset of loaded) appendAssetToTimeline(asset);
        setLeftDrawerTab("media");
        showToast(`Imported & placed "${loaded[0].name}" on timeline`);
      }
      return;
    }
    quickImportRef.current?.click();
  };

  const handleQuickImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files?.length) return;
    const loaded = await ingestFiles(e.target.files, (id, patch) => updateAsset(id, patch));
    if (loaded.length > 0) {
      addAssets(loaded);
      addAssetAtPlayhead(loaded[0]);
      setLeftDrawerTab("media");
      showToast(`Imported & placed "${loaded[0].name}" on timeline`);
    } else {
      showToast("Unsupported file format");
    }
    e.target.value = "";
  };

  const handleQuickDemo = async () => {
    if (isLoadingDemo) return;
    setIsLoadingDemo(true);
    try {
      const demo = await generateDemoAssets((id, patch) => updateAsset(id, patch));
      if (demo.length > 0) {
        addAssets(demo);
        const st = useEditorStore.getState();
        const v1 = st.tracks.find((t) => t.id === "v1") || st.tracks.find((t) => t.type === "video");
        if (v1) {
          let cursor = 0;
          for (const asset of demo) {
            if (asset.kind === "video") {
              st.dropAssetToTimeline(asset, v1.id, cursor);
              cursor += asset.duration;
            }
          }
        }
        setLeftDrawerTab("media");
        showToast("Demo sequence ready — press Space to play!");
      }
    } finally {
      setIsLoadingDemo(false);
    }
  };

  // Compute interactive overlay box geometry for selected clip
  const overlayGeom =
    !isPlaying && draggableClip && boxW > 0 && boxH > 0
      ? (() => {
          const base = estimateClipBaseSize(draggableClip, project.width, project.height);
          const sf = draggableClip.transform.scale / 100;
          return {
            w: Math.max(24, base.w * sf * displayScale),
            h: Math.max(24, base.h * sf * displayScale),
            tx: draggableClip.transform.x * displayScale,
            ty: draggableClip.transform.y * displayScale,
            rot: draggableClip.transform.rotation,
          };
        })()
      : null;

  return (
    <section
      className={`flex flex-col h-full overflow-hidden min-w-0 ${
        simplified ? "bg-[#090a0e]" : "kroma-panel"
      }`}
    >
      {/* Compact Desktop NLE Monitor Header (30px) */}
      {!simplified && (
        <div className="h-[30px] px-2.5 flex items-center justify-between gap-2 bg-[var(--panel-header)] border-b border-[var(--panel-border)] shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[11px] font-medium text-zinc-200 tracking-tight">Program</span>
            <span className="px-1.5 py-0.5 rounded-[4px] bg-[var(--panel-input)] border border-[var(--panel-border)] font-mono text-[9.5px] text-zinc-400 whitespace-nowrap">
              {project.width}×{project.height} · {project.fps}p
            </span>
            {playbackRate !== 1 && (
              <button
                type="button"
                onClick={() => setPlaybackRate(1)}
                title="Shuttle speed active (click to reset to 1x)"
                className="px-1.5 py-0.5 rounded-[4px] bg-[var(--accent-soft)] text-[var(--accent-hover)] font-mono text-[9.5px] font-semibold cursor-pointer"
              >
                {playbackRate > 0 ? `${playbackRate}x` : `${playbackRate}x REV`}
              </button>
            )}
            <span
              ref={statsBadgeRef}
              style={{ opacity: 0 }}
              className="hidden xl:inline-block font-mono text-[9.5px] text-zinc-500 transition-opacity whitespace-nowrap"
            />
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <KromaTooltip label="Preview Resolution (Auto adapts to viewport & multi-layer load)">
              <select
                aria-label="Preview quality"
                value={previewQuality}
                onChange={(e) => setPreviewQuality(e.target.value as PreviewQuality)}
                className="bg-[var(--panel-input)] border border-[var(--panel-border)] text-[10px] text-zinc-300 rounded-[5px] px-1.5 h-[22px] outline-none cursor-pointer"
              >
                <option value="auto">Auto</option>
                <option value="full">Full</option>
                <option value="half">1/2 Fast</option>
                <option value="quarter">1/4 Lite</option>
              </select>
            </KromaTooltip>

            <KromaTooltip label={bypassEffects ? "FX Bypassed (Fast Preview)" : "Bypass FX in Preview"}>
              <button
                type="button"
                aria-label="Toggle FX bypass in preview"
                aria-pressed={bypassEffects}
                onClick={() => setBypassEffects((v) => !v)}
                className={`w-[22px] h-[22px] rounded-[5px] flex items-center justify-center transition-colors cursor-pointer ${
                  bypassEffects
                    ? "bg-amber-500/20 text-amber-300 border border-amber-500/30"
                    : "text-zinc-400 hover:text-white hover:bg-white/[0.06]"
                }`}
              >
                <Zap size={11} aria-hidden="true" />
              </button>
            </KromaTooltip>

            <select
              aria-label="Preview zoom"
              value={zoomMode}
              onChange={(e) => setZoomMode(e.target.value as ZoomMode)}
              className="bg-[var(--panel-input)] border border-[var(--panel-border)] text-[10px] text-zinc-300 rounded-[5px] px-1.5 h-[22px] outline-none cursor-pointer"
            >
              <option value="fit">Fit</option>
              <option value="25%">25%</option>
              <option value="50%">50%</option>
              <option value="100%">100%</option>
              <option value="150%">150%</option>
            </select>

            <KromaTooltip label="Title & Action Safe Margins">
              <button
                type="button"
                aria-label="Toggle safe margins"
                aria-pressed={showSafeMargins}
                onClick={() => setShowSafeMargins((v) => !v)}
                className={`w-[22px] h-[22px] rounded-[5px] flex items-center justify-center transition-colors cursor-pointer ${
                  showSafeMargins
                    ? "bg-[var(--accent-soft)] text-[var(--accent-hover)]"
                    : "text-zinc-400 hover:text-white hover:bg-white/[0.06]"
                }`}
              >
                <Maximize2 size={11} aria-hidden="true" />
              </button>
            </KromaTooltip>

            <KromaTooltip label="Export Frame Snapshot (PNG)">
              <button
                type="button"
                aria-label="Export frame snapshot"
                onClick={handleSnapshot}
                className="w-[22px] h-[22px] rounded-[5px] flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
              >
                <Camera size={11} aria-hidden="true" />
              </button>
            </KromaTooltip>
          </div>
        </div>
      )}

      {/* Studio Monitor Recess + Slim VU Meter */}
      <div className="flex-1 min-h-0 flex items-stretch gap-1.5 p-2 overflow-hidden relative kroma-stage-bg">
        <div
          ref={wellRef}
          className={`flex-1 min-w-0 min-h-0 flex items-center justify-center relative ${
            zoomMode === "fit" ? "overflow-hidden" : "overflow-auto"
          }`}
        >
          <div
            ref={frameBoxRef}
            className="relative shrink-0"
            style={
              boxW > 0 && boxH > 0
                ? { width: `${boxW}px`, height: `${boxH}px` }
                : {
                    aspectRatio: `${project.width} / ${project.height}`,
                    maxWidth: "100%",
                    maxHeight: "100%",
                    width: project.width >= project.height ? "100%" : "auto",
                    height: project.height > project.width ? "100%" : "auto",
                  }
            }
          >
            {/* Inner media frame clipped strictly to project aspect boundary */}
            <div
              className={`absolute inset-0 bg-black border overflow-hidden transition-colors ${
                activeTransformMode ? "border-[var(--accent)]" : "border-white/[0.1]"
              }`}
            >
              <GpuPreviewStage
                quality={previewQuality}
                bypassEffects={bypassEffects}
                respectLoopAndInOut={!simplified}
                onMeterUpdate={simplified ? undefined : handleMeterUpdate}
                onStatsUpdate={simplified ? undefined : handleStatsUpdate}
                onPointerDown={beginMove}
                onPointerMove={handleTransformPointerMove}
                onPointerUp={endTransform}
                onPointerCancel={endTransform}
                onDoubleClick={handleCanvasDoubleClick}
                className={draggableClip ? "cursor-move" : "cursor-default"}
              />

              {/* Magnetic Center Alignment Guides */}
              {activeTransformMode === "move" && (snapGuides.x || snapGuides.y) && (
                <div className="absolute inset-0 pointer-events-none z-20">
                  {snapGuides.x && (
                    <div className="absolute top-0 bottom-0 left-1/2 -translate-x-1/2 w-[1px] bg-cyan-400/80" />
                  )}
                  {snapGuides.y && (
                    <div className="absolute left-0 right-0 top-1/2 -translate-y-1/2 h-[1px] bg-cyan-400/80" />
                  )}
                </div>
              )}

              {/* Live Transform Telemetry HUD */}
              {activeTransformMode && draggableClip && (
                <div className="absolute top-2 left-2 z-30 px-2 py-0.5 rounded-[4px] bg-black/85 border border-[var(--accent)]/60 font-mono text-[10px] text-zinc-100 pointer-events-none">
                  {activeTransformMode === "move" &&
                    `X ${draggableClip.transform.x}px · Y ${draggableClip.transform.y}px`}
                  {activeTransformMode === "scale" && `Scale ${draggableClip.transform.scale}%`}
                  {activeTransformMode === "rotate" && `Angle ${draggableClip.transform.rotation}°`}
                </div>
              )}

              {/* Compact Desktop Empty State */}
              {!hasClips && (
                <div className="absolute inset-0 z-10 flex flex-col items-center justify-center p-4 bg-[#090a0e]/90">
                  <div className="max-w-[260px] w-full text-center space-y-2.5">
                    <div className="space-y-0.5">
                      <div className="text-[12px] font-medium text-zinc-100">
                        Empty Sequence
                      </div>
                      <p className="text-[10px] text-zinc-400">
                        Import media, drop clips on the timeline, or load a starter template
                      </p>
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleQuickImportTrigger()}
                        className="h-7 px-3 rounded-[5px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[11px] font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                      >
                        <Upload size={11} aria-hidden="true" />
                        <span>Import Media</span>
                      </button>

                      <div className="grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            applyTemplate(VIDEO_TEMPLATES[0], "fresh");
                            showToast("Loaded Reels / TikTok Hook — press Space to play!");
                          }}
                          className="h-7 px-2.5 rounded-[5px] bg-[var(--panel-elevated)] hover:bg-white/[0.08] border border-[var(--panel-border)] text-zinc-200 text-[10px] font-medium flex items-center justify-center gap-1 transition-colors cursor-pointer"
                        >
                          <LayoutTemplate size={10} aria-hidden="true" />
                          <span>Template</span>
                        </button>

                        <button
                          type="button"
                          disabled={isLoadingDemo}
                          onClick={handleQuickDemo}
                          className="h-7 px-2.5 rounded-[5px] bg-[var(--panel-elevated)] hover:bg-white/[0.08] border border-[var(--panel-border)] text-zinc-200 text-[10px] font-medium flex items-center justify-center gap-1 disabled:opacity-50 transition-colors cursor-pointer"
                        >
                          {isLoadingDemo ? (
                            <Loader2 size={10} className="animate-spin text-[var(--accent-hover)]" />
                          ) : (
                            <Sparkles size={10} className="text-amber-400" />
                          )}
                          <span>Try Demo</span>
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Action & Title Safe Margins Overlay */}
              {showSafeMargins && (
                <div className="absolute inset-0 pointer-events-none z-20 flex items-center justify-center">
                  <div className="w-[90%] h-[90%] border border-cyan-400/45 flex items-center justify-center relative">
                    <div className="w-[80%] h-[80%] border border-cyan-400/25 border-dashed" />
                    <div className="w-3.5 h-[1px] bg-cyan-400/65 absolute" />
                    <div className="h-3.5 w-[1px] bg-cyan-400/65 absolute" />
                  </div>
                </div>
              )}

              {snapshotFlash && (
                <div className="absolute inset-0 z-30 bg-white/70 pointer-events-none" />
              )}
            </div>

            {/* Unclipped Interactive Canvas Selection Box, Resize Corners & Rotation Stem */}
            {overlayGeom && draggableClip && (
              <div
                className="absolute left-1/2 top-1/2 pointer-events-none z-20"
                style={{
                  width: `${overlayGeom.w}px`,
                  height: `${overlayGeom.h}px`,
                  transform: `translate(-50%, -50%) translate3d(${overlayGeom.tx}px, ${overlayGeom.ty}px, 0) rotate(${overlayGeom.rot}deg)`,
                }}
              >
                <div className="absolute inset-0 border border-[var(--accent)]/90 shadow-[inset_0_0_0_1px_rgba(0,0,0,0.45)]" />

                {/* Rotation Handle Stem */}
                <div className="absolute left-1/2 -top-4 -translate-x-1/2 w-[1px] h-4 bg-[var(--accent)]/85" />
                <button
                  type="button"
                  aria-label="Rotate clip"
                  onPointerDown={beginRotate}
                  onPointerMove={handleTransformPointerMove}
                  onPointerUp={endTransform}
                  onPointerCancel={endTransform}
                  className="pointer-events-auto absolute left-1/2 -top-7 -translate-x-1/2 w-4 h-4 rounded-full bg-[#121317] border border-[var(--accent)] text-zinc-200 flex items-center justify-center hover:bg-[var(--accent)] hover:text-white cursor-grab active:cursor-grabbing shadow-sm"
                >
                  <RotateCw size={8} aria-hidden="true" />
                </button>

                {/* 4 Corner Proportional Scale Handles */}
                {(
                  [
                    { key: "nw", pos: "-top-1.5 -left-1.5 cursor-nwse-resize" },
                    { key: "ne", pos: "-top-1.5 -right-1.5 cursor-nesw-resize" },
                    { key: "sw", pos: "-bottom-1.5 -left-1.5 cursor-nesw-resize" },
                    { key: "se", pos: "-bottom-1.5 -right-1.5 cursor-nwse-resize" },
                  ] as const
                ).map((h) => (
                  <button
                    key={h.key}
                    type="button"
                    aria-label={`Resize clip ${h.key}`}
                    onPointerDown={beginScale}
                    onPointerMove={handleTransformPointerMove}
                    onPointerUp={endTransform}
                    onPointerCancel={endTransform}
                    className={`pointer-events-auto absolute ${h.pos} w-2.5 h-2.5 rounded-[2px] bg-white border border-[var(--accent)] shadow-sm`}
                  />
                ))}
              </div>
            )}
          </div>

          <input
            ref={quickImportRef}
            type="file"
            multiple
            accept="video/*,audio/*,image/*"
            className="hidden"
            onChange={handleQuickImport}
          />
        </div>

        {/* Slim Desktop Stereo VU Meter (GPU transform driven, zero re-renders) */}
        {!simplified && (
          <div
            className="w-3.5 self-center h-full max-h-[200px] rounded-[4px] bg-[var(--panel-input)] border border-[var(--panel-border)] p-[2px] flex gap-[2px] shrink-0"
            title="Master Stereo Audio Level"
            aria-hidden="true"
          >
            <div className="flex-1 h-full bg-[#06070a] rounded-[2px] relative overflow-hidden">
              <div
                ref={meterLeftRef}
                className="w-full h-full origin-bottom will-change-transform"
                style={{
                  transform: "scaleY(0)",
                  background:
                    "linear-gradient(to top, #10b981 0%, #34d399 58%, #facc15 84%, #ef4444 100%)",
                }}
              />
            </div>
            <div className="flex-1 h-full bg-[#06070a] rounded-[2px] relative overflow-hidden">
              <div
                ref={meterRightRef}
                className="w-full h-full origin-bottom will-change-transform"
                style={{
                  transform: "scaleY(0)",
                  background:
                    "linear-gradient(to top, #10b981 0%, #34d399 58%, #facc15 84%, #ef4444 100%)",
                }}
              />
            </div>
          </div>
        )}
      </div>

      {/* Compact Desktop NLE Transport Bar (32px) */}
      <div className="h-8 px-2.5 flex items-center justify-between gap-2 bg-[var(--panel-header)] border-t border-[var(--panel-border)] shrink-0">
        {/* Left: Timecode + In/Out Markers */}
        <div className="flex items-center gap-1.5 min-w-0">
          <MonitorTimecode fps={project.fps} />
          <span className="text-[10px] text-zinc-600 hidden sm:inline">/</span>
          <span className="font-mono tabular-nums text-[10px] text-zinc-500 hidden sm:inline">
            {formatTimecode(totalDuration, project.fps)}
          </span>

          {!simplified && (
            <div className="hidden md:flex items-center ml-1 bg-[var(--panel-input)] border border-[var(--panel-border)] rounded-[4px] overflow-hidden">
              <KromaTooltip label="Mark In" shortcut="I">
                <button
                  type="button"
                  aria-label="Mark In Point"
                  aria-pressed={inPoint !== null}
                  onClick={() => {
                    const pos = getLivePlayhead();
                    setInPoint(inPoint === pos ? null : pos);
                  }}
                  className={`px-1.5 h-[20px] text-[10px] font-mono transition-colors cursor-pointer ${
                    inPoint !== null
                      ? "bg-[var(--accent-soft)] text-[var(--accent-hover)]"
                      : "text-zinc-400 hover:text-white hover:bg-white/[0.06]"
                  }`}
                >
                  {"["}
                </button>
              </KromaTooltip>
              <div className="w-[1px] h-3 bg-[var(--panel-border)]" />
              <KromaTooltip label="Mark Out" shortcut="O">
                <button
                  type="button"
                  aria-label="Mark Out Point"
                  aria-pressed={outPoint !== null}
                  onClick={() => {
                    const pos = getLivePlayhead();
                    setOutPoint(outPoint === pos ? null : pos);
                  }}
                  className={`px-1.5 h-[20px] text-[10px] font-mono transition-colors cursor-pointer ${
                    outPoint !== null
                      ? "bg-[var(--accent-soft)] text-[var(--accent-hover)]"
                      : "text-zinc-400 hover:text-white hover:bg-white/[0.06]"
                  }`}
                >
                  {"]"}
                </button>
              </KromaTooltip>
            </div>
          )}
        </div>

        {/* Center: Transport Controls */}
        <div
          role="toolbar"
          aria-label="Playback transport controls"
          className="flex items-center gap-0.5"
        >
          <KromaTooltip label="Jump to Start" shortcut="Home">
            <button
              type="button"
              aria-label="Jump to Start"
              onClick={() => setPlayheadPosition(inPoint ?? 0)}
              className="w-6 h-6 rounded-[5px] flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
            >
              <SkipBack size={12} aria-hidden="true" />
            </button>
          </KromaTooltip>
          <KromaTooltip label="Previous Frame" shortcut="←">
            <button
              type="button"
              aria-label="Step back 1 frame"
              onClick={() => stepFrame(-1)}
              className="w-6 h-6 rounded-[5px] flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
            >
              <ChevronLeft size={13} aria-hidden="true" />
            </button>
          </KromaTooltip>
          <KromaTooltip label={isPlaying ? "Pause" : "Play"} shortcut="Space">
            <button
              type="button"
              aria-label={isPlaying ? "Pause" : "Play"}
              onClick={handleTogglePlay}
              className={`w-7 h-[22px] mx-0.5 rounded-[5px] flex items-center justify-center transition-colors cursor-pointer ${
                isPlaying
                  ? "bg-[var(--accent)] text-white"
                  : "bg-zinc-100 text-[#0a0b0e] hover:bg-white"
              }`}
            >
              {isPlaying ? (
                <Pause size={11} aria-hidden="true" />
              ) : (
                <Play size={11} className="ml-0.5" aria-hidden="true" />
              )}
            </button>
          </KromaTooltip>
          <KromaTooltip label="Next Frame" shortcut="→">
            <button
              type="button"
              aria-label="Step forward 1 frame"
              onClick={() => stepFrame(1)}
              className="w-6 h-6 rounded-[5px] flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
            >
              <ChevronRight size={13} aria-hidden="true" />
            </button>
          </KromaTooltip>
          <KromaTooltip label="Jump to End" shortcut="End">
            <button
              type="button"
              aria-label="Jump to End"
              onClick={() => setPlayheadPosition(outPoint ?? totalDuration)}
              className="w-6 h-6 rounded-[5px] flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
            >
              <SkipForward size={12} aria-hidden="true" />
            </button>
          </KromaTooltip>
          <KromaTooltip label="Loop Playback">
            <button
              type="button"
              aria-label="Toggle Loop Playback"
              aria-pressed={isLooping}
              onClick={toggleLooping}
              className={`w-6 h-6 rounded-[5px] flex items-center justify-center ml-0.5 transition-colors cursor-pointer ${
                isLooping
                  ? "bg-[var(--accent-soft)] text-[var(--accent-hover)]"
                  : "text-zinc-400 hover:text-white hover:bg-white/[0.06]"
              }`}
            >
              <Repeat size={11} aria-hidden="true" />
            </button>
          </KromaTooltip>
        </div>

        {/* Right: Master Volume + Compact Quality Cycle in Simplified Mode */}
        <div className="flex items-center gap-2 shrink-0">
          {simplified && (
            <button
              type="button"
              aria-label="Cycle preview quality"
              onClick={() => {
                const order: PreviewQuality[] = ["auto", "full", "half", "quarter"];
                const next = order[(order.indexOf(previewQuality) + 1) % order.length];
                setPreviewQuality(next);
              }}
              className="hidden sm:inline-flex items-center justify-center px-2 h-[22px] rounded-[5px] bg-[var(--panel-input)] hover:bg-white/[0.08] border border-[var(--panel-border)] font-mono text-[9.5px] text-zinc-300 whitespace-nowrap shrink-0 cursor-pointer"
              title="Preview quality (Auto / Full / 1/2 / 1/4)"
            >
              {QUALITY_LABELS[previewQuality]}
            </button>
          )}
          <div className="flex items-center gap-1.5 w-20 sm:w-24">
            <button
              type="button"
              onClick={toggleMasterMute}
              aria-label={isMasterMuted ? "Unmute Master" : "Mute Master"}
              title={isMasterMuted ? "Unmute Master" : "Mute Master"}
              className="text-zinc-400 hover:text-white cursor-pointer"
            >
              {isMasterMuted || masterVolume === 0 ? (
                <VolumeX size={13} className="text-red-400" aria-hidden="true" />
              ) : (
                <Volume2 size={13} aria-hidden="true" />
              )}
            </button>
            <input
              type="range"
              aria-label="Master Volume"
              min={0}
              max={1}
              step={0.02}
              value={isMasterMuted ? 0 : masterVolume}
              onChange={(e) => setMasterVolume(parseFloat(e.target.value))}
              className="kroma-slider w-full"
            />
          </div>
        </div>
      </div>
    </section>
  );
}
