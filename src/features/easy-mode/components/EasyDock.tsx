import { useMemo, useRef, useState } from "react";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowLeft,
  Check,
  Clock,
  Copy,
  FlipHorizontal,
  FlipVertical,
  FolderOpen,
  Gauge,
  LayoutTemplate,
  Maximize2,
  Palette,
  Plus,
  Ratio,
  RotateCcw,
  Scissors,
  Sparkles,
  Trash2,
  Type,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { useEditorStore } from "../../../stores/useEditorStore";
import { getLivePlayhead } from "../../../engine/playbackClock";
import { LeftDrawerTab, TimelineClip } from "../../../types/editor";
import { ASPECT_PRESETS, COLOR_PRESETS } from "../../../constants/editor";
import {
  ACCEPT_MEDIA_STRING,
  importMediaWithNativeDialog,
  ingestFiles,
  isTauriEnv,
} from "../../../engine/mediaLoader";

type InlineTray =
  | null
  | "format"
  | "trim"
  | "text"
  | "filter"
  | "speed"
  | "frame"
  | "audio"
  | "fade";

const SPEED_OPTIONS = [0.5, 0.75, 1, 1.5, 2];
const FADE_OPTIONS = [0, 0.5, 1];
const TEXT_SWATCHES = ["#ffffff", "#fef08a", "#38bdf8", "#f472b6", "#4ade80", "#fb923c", "#111827"];

interface EasyDockProps {
  activeDrawer: LeftDrawerTab | null;
  onOpenDrawer: (tab: LeftDrawerTab) => void;
}

export function EasyDock({ activeDrawer, onOpenDrawer }: EasyDockProps) {
  const tracks = useEditorStore((s) => s.tracks);
  const project = useEditorStore((s) => s.project);
  const setProject = useEditorStore((s) => s.setProject);
  const selectedClipId = useEditorStore((s) => s.selectedClipId);
  const setSelectedClipId = useEditorStore((s) => s.setSelectedClipId);
  const lowResProxyMode = useEditorStore((s) => s.lowResProxyMode);
  const pushHistory = useEditorStore((s) => s.pushHistory);
  const updateClip = useEditorStore((s) => s.updateClip);
  const updateClipTransform = useEditorStore((s) => s.updateClipTransform);
  const updateClipColor = useEditorStore((s) => s.updateClipColor);
  const updateClipTransition = useEditorStore((s) => s.updateClipTransition);
  const updateClipText = useEditorStore((s) => s.updateClipText);
  const trimClip = useEditorStore((s) => s.trimClip);
  const resetClipEffects = useEditorStore((s) => s.resetClipEffects);
  const splitClipAt = useEditorStore((s) => s.splitClipAt);
  const duplicateClip = useEditorStore((s) => s.duplicateClip);
  const rippleDeleteClip = useEditorStore((s) => s.rippleDeleteClip);
  const addTextClip = useEditorStore((s) => s.addTextClip);
  const addAssets = useEditorStore((s) => s.addAssets);
  const updateAsset = useEditorStore((s) => s.updateAsset);
  const appendAssetToTimeline = useEditorStore((s) => s.appendAssetToTimeline);
  const showToast = useEditorStore((s) => s.showToast);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [trayState, setTrayState] = useState<{ clipId: string | null; tray: InlineTray }>({
    clipId: null,
    tray: null,
  });

  const selectedClip = useMemo<TimelineClip | null>(() => {
    if (!selectedClipId) return null;
    for (const t of tracks) {
      const found = t.items.find((c) => c.id === selectedClipId);
      if (found) return found;
    }
    return null;
  }, [tracks, selectedClipId]);

  // Automatically closes stale clip trays when selection changes without useEffect
  const activeTray: InlineTray = useMemo(() => {
    if (!trayState.tray) return null;
    if (trayState.tray === "format") return selectedClip ? null : "format";
    if (!selectedClip || trayState.clipId !== selectedClip.id) return null;
    return trayState.tray;
  }, [trayState, selectedClip]);

  const toggleTray = (tray: InlineTray) => {
    const cid = selectedClip?.id ?? null;
    setTrayState((prev) =>
      prev.tray === tray && prev.clipId === cid ? { clipId: null, tray: null } : { clipId: cid, tray }
    );
  };

  const closeTray = () => setTrayState({ clipId: null, tray: null });

  const handleQuickAddMedia = async () => {
    closeTray();
    if (isTauriEnv()) {
      const loaded = await importMediaWithNativeDialog(
        (id, patch) => updateAsset(id, patch),
        (msg) => msg && showToast(msg),
        lowResProxyMode
      );
      if (loaded && loaded.length > 0) {
        addAssets(loaded);
        for (const asset of loaded) appendAssetToTimeline(asset);
        showToast(`Added ${loaded.length} clip${loaded.length > 1 ? "s" : ""}`);
      }
      return;
    }
    fileInputRef.current?.click();
  };

  const handleBrowserFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files?.length) return;
    const loaded = await ingestFiles(e.target.files, (id, patch) => updateAsset(id, patch));
    if (loaded.length > 0) {
      addAssets(loaded);
      for (const asset of loaded) appendAssetToTimeline(asset);
      showToast(`Added ${loaded.length} clip${loaded.length > 1 ? "s" : ""}`);
    } else {
      showToast("Unsupported file format");
    }
    e.target.value = "";
  };

  const handleAddTextAndEdit = () => {
    addTextClip();
    const newClipId = useEditorStore.getState().selectedClipId;
    if (newClipId) {
      setTrayState({ clipId: newClipId, tray: "text" });
    }
    showToast("Added text caption");
  };

  // Smart Split: splits selected clip at playhead if playhead is inside it, else at its midpoint
  const handleSmartSplit = (clip: TimelineClip) => {
    if (clip.duration < 0.25) {
      showToast("Clip is too short to split");
      return;
    }
    const live = getLivePlayhead();
    const canSplitAtPlayhead =
      live > clip.start + 0.12 && live < clip.start + clip.duration - 0.12;
    const splitTime = canSplitAtPlayhead ? live : clip.start + clip.duration / 2;
    splitClipAt(clip.id, splitTime);
    showToast(canSplitAtPlayhead ? "Split clip at playhead" : "Split clip in half");
  };

  const handleSpeedChange = (clip: TimelineClip, nextSpeed: number) => {
    const safeSpeed = Math.max(0.25, Math.min(4, nextSpeed));
    updateClip(clip.id, { speed: safeSpeed }, true);
    showToast(`Speed ${safeSpeed}×`);
  };

  const dockBtnCls = (active = false) =>
    `h-[32px] px-2.5 rounded-[5px] flex items-center justify-center gap-1.5 text-[10.5px] font-medium shrink-0 transition-colors cursor-pointer ${
      active
        ? "bg-[var(--accent-soft)] text-white border border-[var(--accent)]"
        : "text-zinc-300 hover:text-white hover:bg-white/[0.07] border border-transparent"
    }`;

  return (
    <div className="shrink-0 flex flex-col relative z-30">
      {/* Contextual Single-Row Quick-Edit Tray */}
      {activeTray && (
        <div className="px-3 py-2 bg-[var(--panel-elevated)] border-t border-[var(--panel-border-strong)] flex items-center justify-between gap-3 flex-wrap">
          {/* FORMAT TRAY */}
          {activeTray === "format" && (
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400 mr-1">
                Aspect Ratio
              </span>
              {ASPECT_PRESETS.map((p) => {
                const isActive = project.width === p.width && project.height === p.height;
                return (
                  <button
                    key={p.id}
                    type="button"
                    aria-pressed={isActive}
                    onClick={() => {
                      setProject({ width: p.width, height: p.height });
                      showToast(`Format ${p.label}`);
                    }}
                    className={`h-[24px] px-2.5 rounded-[4px] border text-[10.5px] font-semibold transition-colors cursor-pointer ${
                      isActive
                        ? "bg-[var(--accent)] border-[var(--accent)] text-white"
                        : "bg-[var(--panel-input)] border-[var(--panel-border)] text-zinc-300 hover:bg-white/10"
                    }`}
                  >
                    {p.id}
                  </button>
                );
              })}
            </div>
          )}

          {/* TRIM / DURATION TRAY */}
          {activeTray === "trim" && selectedClip && (
            <div className="flex items-center gap-3 flex-wrap flex-1 min-w-0">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                Duration
              </span>
              <input
                type="range"
                aria-label="Clip duration"
                min={0.3}
                max={
                  selectedClip.kind === "video" || selectedClip.kind === "audio"
                    ? Math.max(
                        0.5,
                        (selectedClip.sourceDuration - selectedClip.trimIn) /
                          Math.max(0.25, selectedClip.speed)
                      )
                    : 30
                }
                step={0.1}
                value={selectedClip.duration}
                onPointerDown={pushHistory}
                onChange={(e) =>
                  trimClip(
                    selectedClip.id,
                    "right",
                    selectedClip.start,
                    Number(e.target.value),
                    selectedClip.trimIn,
                    false
                  )
                }
                className="kroma-slider flex-1 max-w-[240px]"
              />
              <span className="font-mono text-[10.5px] font-semibold text-white w-12">
                {selectedClip.duration.toFixed(1)}s
              </span>
            </div>
          )}

          {/* TEXT EDIT TRAY */}
          {activeTray === "text" && selectedClip?.kind === "text" && selectedClip.textStyle && (
            <div className="flex items-center gap-2 flex-wrap flex-1 min-w-0">
              <input
                autoFocus
                type="text"
                aria-label="Caption text"
                value={selectedClip.textStyle.text}
                onFocus={pushHistory}
                onChange={(e) => updateClipText(selectedClip.id, { text: e.target.value })}
                placeholder="Type caption..."
                className="h-[26px] min-w-[160px] flex-1 max-w-[260px] rounded-[4px] bg-[var(--panel-input)] border border-[var(--panel-border-strong)] focus:border-[var(--accent)] px-2 text-[11px] text-white outline-none select-text"
              />
              <div className="flex items-center gap-1.5">
                <span className="text-[10px] text-zinc-400">Size</span>
                <input
                  type="range"
                  aria-label="Text size"
                  min={20}
                  max={130}
                  step={2}
                  value={selectedClip.textStyle.fontSize}
                  onPointerDown={pushHistory}
                  onChange={(e) =>
                    updateClipText(selectedClip.id, { fontSize: Number(e.target.value) })
                  }
                  className="kroma-slider w-20"
                />
              </div>
              <div className="flex items-center gap-1">
                {TEXT_SWATCHES.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    aria-label={`Color ${hex}`}
                    onClick={() => updateClipText(selectedClip.id, { color: hex }, true)}
                    className={`w-4 h-4 rounded-full border cursor-pointer ${
                      selectedClip.textStyle!.color.toLowerCase() === hex
                        ? "ring-2 ring-[var(--accent)] border-white scale-110"
                        : "border-white/25"
                    }`}
                    style={{ backgroundColor: hex }}
                  />
                ))}
              </div>
              <div className="flex items-center gap-0.5 bg-[var(--panel-input)] p-0.5 rounded-[4px] border border-[var(--panel-border)]">
                {(
                  [
                    { id: "left", icon: AlignLeft },
                    { id: "center", icon: AlignCenter },
                    { id: "right", icon: AlignRight },
                  ] as const
                ).map(({ id, icon: Icon }) => (
                  <button
                    key={id}
                    type="button"
                    aria-label={`Align ${id}`}
                    onClick={() => updateClipText(selectedClip.id, { align: id }, true)}
                    className={`w-5 h-5 rounded-[3px] flex items-center justify-center cursor-pointer ${
                      selectedClip.textStyle!.align === id
                        ? "bg-[var(--accent)] text-white"
                        : "text-zinc-400 hover:text-white"
                    }`}
                  >
                    <Icon size={11} aria-hidden="true" />
                  </button>
                ))}
              </div>
              <button
                type="button"
                aria-pressed={selectedClip.textStyle.backgroundOpacity > 0}
                onClick={() =>
                  updateClipText(
                    selectedClip.id,
                    { backgroundOpacity: selectedClip.textStyle!.backgroundOpacity > 0 ? 0 : 75 },
                    true
                  )
                }
                className={`h-[24px] px-2 rounded-[4px] border text-[10px] font-medium cursor-pointer ${
                  selectedClip.textStyle.backgroundOpacity > 0
                    ? "bg-[var(--accent-soft)] border-[var(--accent)] text-white"
                    : "bg-[var(--panel-input)] border-[var(--panel-border)] text-zinc-300"
                }`}
              >
                Box {selectedClip.textStyle.backgroundOpacity > 0 ? "ON" : "OFF"}
              </button>
            </div>
          )}

          {/* FILTER TRAY */}
          {activeTray === "filter" && selectedClip && (
            <div className="flex items-center gap-1.5 overflow-x-auto flex-1 min-w-0 py-0.5">
              {COLOR_PRESETS.map((preset) => {
                const isMatch =
                  selectedClip.colorGrade.brightness === preset.grade.brightness &&
                  selectedClip.colorGrade.contrast === preset.grade.contrast &&
                  selectedClip.colorGrade.saturate === preset.grade.saturate;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={isMatch}
                    onClick={() => {
                      updateClipColor(selectedClip.id, preset.grade, true);
                      showToast(`Filter: ${preset.name}`);
                    }}
                    className={`h-[24px] px-2.5 rounded-[4px] border text-[10px] font-medium shrink-0 transition-colors cursor-pointer ${
                      isMatch
                        ? "bg-[var(--accent)] border-[var(--accent)] text-white"
                        : "bg-[var(--panel-input)] border-[var(--panel-border)] text-zinc-300 hover:bg-white/10"
                    }`}
                  >
                    {preset.name}
                  </button>
                );
              })}
            </div>
          )}

          {/* SPEED TRAY */}
          {activeTray === "speed" && selectedClip && (
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400 mr-1">
                Speed
              </span>
              {SPEED_OPTIONS.map((sp) => {
                const active = Math.abs(selectedClip.speed - sp) < 0.05;
                return (
                  <button
                    key={sp}
                    type="button"
                    aria-pressed={active}
                    onClick={() => handleSpeedChange(selectedClip, sp)}
                    className={`h-[24px] px-2.5 rounded-[4px] border font-mono text-[10.5px] font-semibold cursor-pointer ${
                      active
                        ? "bg-[var(--accent)] border-[var(--accent)] text-white"
                        : "bg-[var(--panel-input)] border-[var(--panel-border)] text-zinc-300 hover:bg-white/10"
                    }`}
                  >
                    {sp}×
                  </button>
                );
              })}
            </div>
          )}

          {/* FRAME / ZOOM / FLIP TRAY */}
          {activeTray === "frame" && selectedClip && (
            <div className="flex items-center gap-2 flex-wrap flex-1 min-w-0">
              <span className="text-[10px] text-zinc-400">Zoom</span>
              <input
                type="range"
                aria-label="Zoom clip"
                min={25}
                max={250}
                step={1}
                value={selectedClip.transform.scale}
                onPointerDown={pushHistory}
                onChange={(e) =>
                  updateClipTransform(selectedClip.id, { scale: Number(e.target.value) })
                }
                className="kroma-slider w-28"
              />
              <span className="font-mono text-[10px] text-zinc-300 w-9">
                {Math.round(selectedClip.transform.scale)}%
              </span>
              <button
                type="button"
                aria-pressed={selectedClip.transform.flipH}
                onClick={() =>
                  updateClipTransform(
                    selectedClip.id,
                    { flipH: !selectedClip.transform.flipH },
                    true
                  )
                }
                className={`h-[24px] px-2 rounded-[4px] border text-[10px] font-medium flex items-center gap-1 cursor-pointer ${
                  selectedClip.transform.flipH
                    ? "bg-[var(--accent-soft)] border-[var(--accent)] text-white"
                    : "bg-[var(--panel-input)] border-[var(--panel-border)] text-zinc-300"
                }`}
              >
                <FlipHorizontal size={11} aria-hidden="true" /> Flip H
              </button>
              <button
                type="button"
                aria-pressed={selectedClip.transform.flipV}
                onClick={() =>
                  updateClipTransform(
                    selectedClip.id,
                    { flipV: !selectedClip.transform.flipV },
                    true
                  )
                }
                className={`h-[24px] px-2 rounded-[4px] border text-[10px] font-medium flex items-center gap-1 cursor-pointer ${
                  selectedClip.transform.flipV
                    ? "bg-[var(--accent-soft)] border-[var(--accent)] text-white"
                    : "bg-[var(--panel-input)] border-[var(--panel-border)] text-zinc-300"
                }`}
              >
                <FlipVertical size={11} aria-hidden="true" /> Flip V
              </button>
              <button
                type="button"
                onClick={() =>
                  updateClipTransform(selectedClip.id, { x: 0, y: 0, scale: 100 }, true)
                }
                className="h-[24px] px-2 rounded-[4px] border bg-[var(--panel-input)] border-[var(--panel-border)] text-zinc-300 hover:text-white text-[10px] font-medium cursor-pointer"
              >
                Reset
              </button>
            </div>
          )}

          {/* AUDIO TRAY */}
          {activeTray === "audio" && selectedClip && (
            <div className="flex items-center gap-2.5 flex-wrap">
              <button
                type="button"
                aria-pressed={selectedClip.muted}
                onClick={() => updateClip(selectedClip.id, { muted: !selectedClip.muted }, true)}
                className={`h-[24px] px-2.5 rounded-[4px] border text-[10px] font-medium flex items-center gap-1 cursor-pointer ${
                  selectedClip.muted
                    ? "bg-rose-500/20 border-rose-500/40 text-rose-300"
                    : "bg-[var(--panel-input)] border-[var(--panel-border)] text-zinc-300"
                }`}
              >
                {selectedClip.muted ? <VolumeX size={11} /> : <Volume2 size={11} />}
                <span>{selectedClip.muted ? "Muted" : "Mute"}</span>
              </button>
              <input
                type="range"
                aria-label="Clip volume"
                min={0}
                max={2}
                step={0.05}
                value={selectedClip.muted ? 0 : selectedClip.volume}
                onPointerDown={pushHistory}
                onChange={(e) =>
                  updateClip(selectedClip.id, {
                    volume: Number(e.target.value),
                    muted: Number(e.target.value) === 0,
                  })
                }
                className="kroma-slider w-32"
              />
              <span className="font-mono text-[10px] text-zinc-300">
                {selectedClip.muted ? "0%" : `${Math.round(selectedClip.volume * 100)}%`}
              </span>
            </div>
          )}

          {/* FADE TRAY */}
          {activeTray === "fade" && selectedClip && (
            <div className="flex items-center gap-3 flex-wrap">
              <div className="flex items-center gap-1">
                <span className="text-[10px] text-zinc-400 mr-1">Fade In</span>
                {FADE_OPTIONS.map((sec) => {
                  const clamped = Math.min(sec, selectedClip.duration / 2);
                  const active = Math.abs(selectedClip.transition.fadeIn - clamped) < 0.05;
                  return (
                    <button
                      key={sec}
                      type="button"
                      onClick={() =>
                        updateClipTransition(selectedClip.id, { fadeIn: clamped }, true)
                      }
                      className={`h-[24px] px-2 rounded-[4px] border font-mono text-[10px] cursor-pointer ${
                        active
                          ? "bg-[var(--accent)] border-[var(--accent)] text-white"
                          : "bg-[var(--panel-input)] border-[var(--panel-border)] text-zinc-300"
                      }`}
                    >
                      {sec === 0 ? "Off" : `${sec}s`}
                    </button>
                  );
                })}
              </div>
              <div className="flex items-center gap-1">
                <span className="text-[10px] text-zinc-400 mr-1">Fade Out</span>
                {FADE_OPTIONS.map((sec) => {
                  const clamped = Math.min(sec, selectedClip.duration / 2);
                  const active = Math.abs(selectedClip.transition.fadeOut - clamped) < 0.05;
                  return (
                    <button
                      key={sec}
                      type="button"
                      onClick={() =>
                        updateClipTransition(selectedClip.id, { fadeOut: clamped }, true)
                      }
                      className={`h-[24px] px-2 rounded-[4px] border font-mono text-[10px] cursor-pointer ${
                        active
                          ? "bg-[var(--accent)] border-[var(--accent)] text-white"
                          : "bg-[var(--panel-input)] border-[var(--panel-border)] text-zinc-300"
                      }`}
                    >
                      {sec === 0 ? "Off" : `${sec}s`}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <button
            type="button"
            aria-label="Close quick panel"
            onClick={closeTray}
            className="h-[24px] px-2.5 rounded-[4px] bg-white/[0.1] hover:bg-white/[0.16] text-[10px] font-semibold text-white flex items-center gap-1 ml-auto shrink-0 cursor-pointer"
          >
            <Check size={11} aria-hidden="true" />
            <span>Done</span>
          </button>
        </div>
      )}

      {/* Compact Desktop Easy Mode Tool Bar */}
      <nav
        aria-label="Easy editor tools"
        className="h-[46px] px-3 bg-[var(--panel-header)] border-t border-[var(--panel-border)] flex items-center justify-between gap-2 overflow-x-auto"
      >
        {!selectedClip ? (
          /* MAIN TOOLS (no clip selected) */
          <div className="flex items-center justify-center w-max min-w-full gap-1.5">
            <button
              type="button"
              onClick={() => void handleQuickAddMedia()}
              className="h-[32px] px-3 rounded-[5px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white flex items-center gap-1.5 text-[11px] font-semibold shrink-0 transition-colors cursor-pointer"
            >
              <Plus size={13} aria-hidden="true" />
              <span>Add Media</span>
            </button>

            <div className="w-[1px] h-4 bg-[var(--panel-border)] mx-1" />

            <button
              type="button"
              onClick={() => {
                closeTray();
                onOpenDrawer("templates");
              }}
              className={dockBtnCls(activeDrawer === "templates")}
            >
              <LayoutTemplate size={13} className="text-[var(--accent-hover)]" aria-hidden="true" />
              <span>Templates</span>
            </button>

            <button type="button" onClick={handleAddTextAndEdit} className={dockBtnCls(false)}>
              <Type size={13} className="text-violet-400" aria-hidden="true" />
              <span>Add Text</span>
            </button>

            <button
              type="button"
              onClick={() => {
                closeTray();
                onOpenDrawer("media");
              }}
              className={dockBtnCls(activeDrawer === "media")}
            >
              <FolderOpen size={13} className="text-sky-400" aria-hidden="true" />
              <span>Media Bin</span>
            </button>

            <button
              type="button"
              onClick={() => toggleTray("format")}
              className={dockBtnCls(activeTray === "format")}
            >
              <Ratio size={13} className="text-amber-400" aria-hidden="true" />
              <span>Ratio</span>
            </button>
          </div>
        ) : (
          /* CONTEXTUAL CLIP TOOLS */
          <div className="flex items-center justify-between w-max min-w-full gap-2">
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label="Back to main tools"
                onClick={() => {
                  closeTray();
                  setSelectedClipId(null);
                }}
                className="h-[30px] px-2 rounded-[5px] bg-[var(--panel-input)] hover:bg-white/[0.1] border border-[var(--panel-border)] text-zinc-200 flex items-center gap-1 text-[10px] font-medium shrink-0 cursor-pointer"
              >
                <ArrowLeft size={12} aria-hidden="true" />
                <span>Done</span>
              </button>

              <div className="w-[1px] h-4 bg-[var(--panel-border)] mx-1" />

              <button
                type="button"
                onClick={() => toggleTray("trim")}
                className={dockBtnCls(activeTray === "trim")}
              >
                <Clock size={12} className="text-sky-400" aria-hidden="true" />
                <span>Duration</span>
              </button>

              <button
                type="button"
                onClick={() => handleSmartSplit(selectedClip)}
                className={dockBtnCls(false)}
              >
                <Scissors size={12} className="text-[var(--accent-hover)]" aria-hidden="true" />
                <span>Split</span>
              </button>

              {selectedClip.kind === "text" && (
                <button
                  type="button"
                  onClick={() => toggleTray("text")}
                  className={dockBtnCls(activeTray === "text")}
                >
                  <Type size={12} className="text-violet-400" aria-hidden="true" />
                  <span>Edit Text</span>
                </button>
              )}

              {(selectedClip.kind === "video" || selectedClip.kind === "image") && (
                <>
                  <button
                    type="button"
                    onClick={() => toggleTray("filter")}
                    className={dockBtnCls(activeTray === "filter")}
                  >
                    <Palette size={12} className="text-pink-400" aria-hidden="true" />
                    <span>Filter</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => toggleTray("frame")}
                    className={dockBtnCls(activeTray === "frame")}
                  >
                    <Maximize2 size={12} className="text-indigo-400" aria-hidden="true" />
                    <span>Zoom</span>
                  </button>
                </>
              )}

              {(selectedClip.kind === "video" || selectedClip.kind === "audio") && (
                <button
                  type="button"
                  onClick={() => toggleTray("speed")}
                  className={dockBtnCls(activeTray === "speed")}
                >
                  <Gauge size={12} className="text-amber-400" aria-hidden="true" />
                  <span>Speed</span>
                </button>
              )}

              {(selectedClip.kind === "audio" ||
                (selectedClip.kind === "video" && selectedClip.hasAudio)) && (
                <button
                  type="button"
                  onClick={() => toggleTray("audio")}
                  className={dockBtnCls(activeTray === "audio")}
                >
                  <Volume2 size={12} className="text-emerald-400" aria-hidden="true" />
                  <span>Volume</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => toggleTray("fade")}
                className={dockBtnCls(activeTray === "fade")}
              >
                <Sparkles size={12} className="text-cyan-400" aria-hidden="true" />
                <span>Fade</span>
              </button>
            </div>

            {/* Right clip actions */}
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                aria-label="Reset clip"
                onClick={() => {
                  resetClipEffects(selectedClip.id);
                  showToast("Reset clip");
                }}
                className="h-[28px] px-2 rounded-[4px] text-zinc-400 hover:text-white hover:bg-white/[0.08] flex items-center gap-1 text-[10px] cursor-pointer"
              >
                <RotateCcw size={11} aria-hidden="true" />
                <span>Reset</span>
              </button>
              <button
                type="button"
                aria-label="Duplicate clip"
                onClick={() => duplicateClip(selectedClip.id)}
                className="h-[28px] px-2 rounded-[4px] text-zinc-400 hover:text-white hover:bg-white/[0.08] flex items-center gap-1 text-[10px] cursor-pointer"
              >
                <Copy size={11} aria-hidden="true" />
                <span>Copy</span>
              </button>
              <button
                type="button"
                aria-label="Delete clip"
                onClick={() => {
                  closeTray();
                  rippleDeleteClip(selectedClip.id);
                }}
                className="h-[28px] px-2.5 rounded-[4px] bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 flex items-center gap-1 text-[10px] font-medium cursor-pointer"
              >
                <Trash2 size={11} aria-hidden="true" />
                <span>Delete</span>
              </button>
            </div>
          </div>
        )}

        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={ACCEPT_MEDIA_STRING}
          className="hidden"
          onChange={handleBrowserFiles}
        />
      </nav>
    </div>
  );
}

/**
 * Clean flush left slide-over drawer used on-demand in Easy Mode.
 */
export function EasyOverlayDrawer({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <div
      className="absolute inset-0 z-40 bg-black/45 flex items-stretch justify-start"
      onClick={onClose}
    >
      <div
        className="w-[300px] max-w-[85vw] h-full bg-[var(--panel-bg)] border-r border-[var(--panel-border-strong)] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="h-[30px] px-2.5 bg-[var(--panel-header)] border-b border-[var(--panel-border)] flex items-center justify-between shrink-0">
          <span className="text-[11px] font-semibold text-zinc-100 capitalize">
            {title === "media" ? "Project Media" : title}
          </span>
          <button
            type="button"
            aria-label="Close drawer"
            onClick={onClose}
            className="w-5 h-5 rounded-[4px] text-zinc-400 hover:text-white hover:bg-white/10 flex items-center justify-center cursor-pointer"
          >
            <X size={12} aria-hidden="true" />
          </button>
        </div>
        <div className="flex-1 min-h-0">{children}</div>
      </div>
    </div>
  );
}
