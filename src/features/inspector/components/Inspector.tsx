import { useMemo, useState } from "react";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Copy,
  Crosshair,
  FlipHorizontal,
  FlipVertical,
  Palette,
  RotateCcw,
  RotateCw,
  Sliders,
  Trash2,
  Type,
  Unlink,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useEditorStore } from "../../../stores/useEditorStore";
import { ClipTextStyle, TimelineClip } from "../../../types/editor";
import { ASPECT_PRESETS, COLOR_PRESETS } from "../../../constants/editor";
import { ScrubInput } from "../../../components/ScrubInput";
import { KromaTooltip } from "../../../components/KromaTooltip";

type InspectorTab = "text" | "basic" | "color" | "audio";

const FONT_FAMILIES = [
  { label: "Inter Sans", value: "Inter, sans-serif" },
  { label: "Georgia Serif", value: "Georgia, serif" },
  { label: "System Display", value: "system-ui, sans-serif" },
  { label: "Mono Code", value: "ui-monospace, SFMono-Regular, monospace" },
];

const FONT_WEIGHTS: Array<{ label: string; value: ClipTextStyle["fontWeight"] }> = [
  { label: "Regular", value: "400" },
  { label: "SemiBold", value: "600" },
  { label: "Bold", value: "700" },
  { label: "ExtraBold", value: "800" },
];

const BACKDROP_SWATCHES = ["#000000", "#0a0b0e", "#18181b", "#0f172a", "#ffffff"];

export function Inspector() {
  const selectedClipId = useEditorStore((s) => s.selectedClipId);
  const tracks = useEditorStore((s) => s.tracks);
  const project = useEditorStore((s) => s.project);
  const setProject = useEditorStore((s) => s.setProject);
  const pushHistory = useEditorStore((s) => s.pushHistory);
  const updateClip = useEditorStore((s) => s.updateClip);
  const updateClipTransform = useEditorStore((s) => s.updateClipTransform);
  const updateClipColor = useEditorStore((s) => s.updateClipColor);
  const updateClipTransition = useEditorStore((s) => s.updateClipTransition);
  const updateClipText = useEditorStore((s) => s.updateClipText);
  const applyColorToAllVisualClips = useEditorStore((s) => s.applyColorToAllVisualClips);
  const resetClipEffects = useEditorStore((s) => s.resetClipEffects);
  const duplicateClip = useEditorStore((s) => s.duplicateClip);
  const deleteClip = useEditorStore((s) => s.deleteClip);
  const unlinkClip = useEditorStore((s) => s.unlinkClip);
  const showToast = useEditorStore((s) => s.showToast);

  // Store user's chosen tab per clip ID so selecting a different clip picks its best default tab without useEffect
  const [tabChoice, setTabChoice] = useState<{ clipId: string; tab: InspectorTab } | null>(null);

  const selectedClip = useMemo<TimelineClip | null>(() => {
    if (!selectedClipId) return null;
    for (const t of tracks) {
      const found = t.items.find((c) => c.id === selectedClipId);
      if (found) return found;
    }
    return null;
  }, [tracks, selectedClipId]);

  const availableTabs = useMemo<
    Array<{ id: InspectorTab; label: string; icon: typeof Sliders }>
  >(() => {
    if (!selectedClip) return [];
    if (selectedClip.kind === "text") {
      return [
        { id: "text", label: "Text", icon: Type },
        { id: "basic", label: "Motion", icon: Sliders },
      ];
    }
    if (selectedClip.kind === "audio") {
      return [
        { id: "audio", label: "Audio", icon: Volume2 },
        { id: "basic", label: "Speed & Fades", icon: Sliders },
      ];
    }
    if (selectedClip.kind === "image") {
      return [
        { id: "basic", label: "Video", icon: Sliders },
        { id: "color", label: "Color", icon: Palette },
      ];
    }
    return [
      { id: "basic", label: "Video", icon: Sliders },
      { id: "color", label: "Color", icon: Palette },
      { id: "audio", label: "Audio", icon: Volume2 },
    ];
  }, [selectedClip]);

  const activeTab: InspectorTab = useMemo(() => {
    if (!selectedClip || availableTabs.length === 0) return "basic";
    if (
      tabChoice &&
      tabChoice.clipId === selectedClip.id &&
      availableTabs.some((t) => t.id === tabChoice.tab)
    ) {
      return tabChoice.tab;
    }
    return availableTabs[0].id;
  }, [selectedClip, availableTabs, tabChoice]);

  const setActiveTab = (tab: InspectorTab) => {
    if (!selectedClip) return;
    setTabChoice({ clipId: selectedClip.id, tab });
  };

  const kindColor =
    selectedClip?.kind === "audio"
      ? "bg-emerald-400"
      : selectedClip?.kind === "image"
      ? "bg-amber-400"
      : selectedClip?.kind === "text"
      ? "bg-violet-400"
      : "bg-blue-400";

  return (
    <aside className="kroma-panel flex flex-col h-full w-full overflow-hidden">
      {/* Compact Desktop Header */}
      <div className="h-[30px] px-2.5 flex items-center justify-between gap-2 bg-[var(--panel-header)] border-b border-[var(--panel-border)] shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          {selectedClip ? (
            <>
              <span className={`w-2 h-2 rounded-full shrink-0 ${kindColor}`} />
              <span className="text-[11px] font-semibold text-zinc-100 truncate">
                {selectedClip.name}
              </span>
            </>
          ) : (
            <span className="text-[11px] font-semibold text-zinc-100">Inspector</span>
          )}
        </div>

        {selectedClip && (
          <div className="flex items-center gap-0.5 shrink-0">
            <KromaTooltip label="Duplicate Clip" shortcut="⌘D">
              <button
                type="button"
                aria-label="Duplicate clip"
                onClick={() => duplicateClip(selectedClip.id)}
                className="w-[22px] h-[22px] rounded-[4px] flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/[0.08] transition-colors cursor-pointer"
              >
                <Copy size={11} aria-hidden="true" />
              </button>
            </KromaTooltip>
            <KromaTooltip label="Reset Clip Effects">
              <button
                type="button"
                aria-label="Reset clip effects"
                onClick={() => {
                  resetClipEffects(selectedClip.id);
                  showToast("Reset clip effects");
                }}
                className="w-[22px] h-[22px] rounded-[4px] flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/[0.08] transition-colors cursor-pointer"
              >
                <RotateCcw size={11} aria-hidden="true" />
              </button>
            </KromaTooltip>
            <KromaTooltip label="Delete Clip" shortcut="Del">
              <button
                type="button"
                aria-label="Delete clip"
                onClick={() => deleteClip(selectedClip.id)}
                className="w-[22px] h-[22px] rounded-[4px] flex items-center justify-center text-zinc-400 hover:text-rose-400 hover:bg-rose-500/15 transition-colors cursor-pointer"
              >
                <Trash2 size={11} aria-hidden="true" />
              </button>
            </KromaTooltip>
          </div>
        )}
      </div>

      {/* Desktop Segmented Tabs */}
      {selectedClip && availableTabs.length > 0 && (
        <div className="px-2 py-1.5 bg-[var(--panel-header)]/60 border-b border-[var(--panel-border)] flex items-center gap-1 shrink-0">
          {availableTabs.map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                aria-pressed={active}
                onClick={() => setActiveTab(t.id)}
                className={`flex-1 h-[22px] rounded-[4px] text-[10px] font-medium flex items-center justify-center gap-1 transition-colors cursor-pointer ${
                  active
                    ? "bg-[var(--panel-elevated)] text-white border border-[var(--panel-border-strong)]"
                    : "text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.04] border border-transparent"
                }`}
              >
                <Icon
                  size={10}
                  className={active ? "text-[var(--accent-hover)]" : ""}
                  aria-hidden="true"
                />
                <span className="truncate">{t.label}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-2.5 space-y-3.5">
        {!selectedClip ? (
          /* Project Settings (when no clip selected) */
          <>
            <div className="px-2 py-1.5 rounded-[5px] bg-[var(--panel-input)] border border-[var(--panel-border)] flex items-center justify-between text-[10px]">
              <span className="text-zinc-400">Sequence</span>
              <span className="font-mono tabular-nums text-zinc-200">
                {project.width}×{project.height} · {project.fps}fps
              </span>
            </div>

            <section className="space-y-1.5">
              <div className="text-[9.5px] font-semibold uppercase tracking-wider text-zinc-500">
                Canvas Format
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {ASPECT_PRESETS.map((p) => {
                  const isActive = project.width === p.width && project.height === p.height;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      aria-pressed={isActive}
                      onClick={() => {
                        setProject({ width: p.width, height: p.height });
                        showToast(`Canvas set to ${p.label}`);
                      }}
                      className={`px-2 py-1.5 rounded-[5px] border text-left transition-colors cursor-pointer ${
                        isActive
                          ? "bg-[var(--accent-soft)] border-[var(--accent)] text-white"
                          : "bg-[var(--panel-input)] border-[var(--panel-border)] text-zinc-400 hover:border-[var(--panel-border-strong)] hover:text-zinc-200"
                      }`}
                    >
                      <div className="text-[10.5px] font-semibold">{p.id}</div>
                      <div className="text-[9px] opacity-70 font-mono">
                        {p.width}×{p.height}
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>

            <section className="space-y-1.5">
              <div className="text-[9.5px] font-semibold uppercase tracking-wider text-zinc-500">
                Frame Rate
              </div>
              <div className="grid grid-cols-3 gap-1">
                {[24, 30, 60].map((fps) => (
                  <button
                    key={fps}
                    type="button"
                    aria-pressed={project.fps === fps}
                    onClick={() => {
                      setProject({ fps });
                      showToast(`Frame rate set to ${fps}fps`);
                    }}
                    className={`h-[26px] rounded-[5px] border font-mono text-[10px] font-semibold transition-colors cursor-pointer ${
                      project.fps === fps
                        ? "bg-[var(--accent-soft)] border-[var(--accent)] text-white"
                        : "bg-[var(--panel-input)] border-[var(--panel-border)] text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    {fps} fps
                  </button>
                ))}
              </div>
            </section>

            <section className="space-y-1.5">
              <div className="text-[9.5px] font-semibold uppercase tracking-wider text-zinc-500">
                Canvas Backdrop
              </div>
              <div className="flex items-center gap-1.5">
                {BACKDROP_SWATCHES.map((hex) => {
                  const active = project.backgroundColor.toLowerCase() === hex;
                  return (
                    <button
                      key={hex}
                      type="button"
                      aria-label={`Set background to ${hex}`}
                      onClick={() => setProject({ backgroundColor: hex })}
                      className={`w-6 h-6 rounded-[4px] border cursor-pointer transition-transform ${
                        active
                          ? "border-[var(--accent)] ring-1 ring-[var(--accent)] scale-105"
                          : "border-white/20 hover:border-white/40"
                      }`}
                      style={{ backgroundColor: hex }}
                    />
                  );
                })}
                <label className="relative flex-1 flex items-center justify-between px-2 h-6 rounded-[4px] bg-[var(--panel-input)] border border-[var(--panel-border)] hover:border-[var(--panel-border-strong)] text-[10px] font-mono text-zinc-300 cursor-pointer">
                  <span className="uppercase">{project.backgroundColor}</span>
                  <span
                    className="w-3.5 h-3.5 rounded-[3px] border border-white/25 shrink-0"
                    style={{ backgroundColor: project.backgroundColor }}
                  />
                  <input
                    type="color"
                    aria-label="Custom canvas background color"
                    value={project.backgroundColor}
                    onChange={(e) => setProject({ backgroundColor: e.target.value })}
                    className="sr-only"
                  />
                </label>
              </div>
            </section>

            <section className="p-2.5 rounded-[5px] bg-[var(--panel-input)] border border-[var(--panel-border)] space-y-1.5">
              <div className="text-[9.5px] font-semibold uppercase tracking-wider text-zinc-400">
                Quick Reference
              </div>
              <div className="space-y-1 text-[10px] text-zinc-400">
                <div className="flex justify-between">
                  <span>Select a clip to inspect</span>
                  <span className="text-zinc-500">Click</span>
                </div>
                <div className="flex justify-between">
                  <span>Ripple trim start / end</span>
                  <kbd className="font-mono text-zinc-200">Q / W</kbd>
                </div>
                <div className="flex justify-between">
                  <span>Split at playhead</span>
                  <kbd className="font-mono text-zinc-200">⌘B</kbd>
                </div>
                <div className="flex justify-between">
                  <span>Shuttle reverse / play</span>
                  <kbd className="font-mono text-zinc-200">J / K / L</kbd>
                </div>
              </div>
            </section>
          </>
        ) : (
          <>
            {/* Clip Timing & Metadata Strip */}
            <div className="px-2 py-1 rounded-[4px] bg-[var(--panel-input)] border border-[var(--panel-border)] flex items-center justify-between text-[9.5px] font-mono tabular-nums text-zinc-400">
              <span>IN {selectedClip.start.toFixed(2)}s</span>
              <span>OUT {(selectedClip.start + selectedClip.duration).toFixed(2)}s</span>
              <span className="text-zinc-200">DUR {selectedClip.duration.toFixed(2)}s</span>
            </div>

            {/* TEXT TAB */}
            {activeTab === "text" && selectedClip.kind === "text" && selectedClip.textStyle && (
              <div className="space-y-3">
                <div className="space-y-1">
                  <label className="text-[9.5px] font-semibold uppercase tracking-wider text-zinc-500">
                    Content
                  </label>
                  <textarea
                    rows={3}
                    value={selectedClip.textStyle.text}
                    onFocus={pushHistory}
                    onChange={(e) =>
                      updateClipText(selectedClip.id, { text: e.target.value })
                    }
                    className="w-full bg-[var(--panel-input)] border border-[var(--panel-border)] focus:border-[var(--accent)] rounded-[5px] p-2 text-[11px] text-zinc-100 outline-none resize-none leading-snug select-text"
                    placeholder="Type your title..."
                  />
                </div>

                {/* Quick Placement */}
                <div className="space-y-1">
                  <span className="text-[9.5px] font-semibold uppercase tracking-wider text-zinc-500">
                    Placement
                  </span>
                  <div className="grid grid-cols-4 gap-1">
                    {[
                      { label: "Top", x: 0, y: -Math.round(project.height * 0.34) },
                      { label: "Center", x: 0, y: 0 },
                      {
                        label: "Lower",
                        x: -Math.round(project.width * 0.25),
                        y: Math.round(project.height * 0.3),
                      },
                      { label: "Sub", x: 0, y: Math.round(project.height * 0.36) },
                    ].map((pos) => (
                      <button
                        key={pos.label}
                        type="button"
                        onClick={() =>
                          updateClipTransform(selectedClip.id, { x: pos.x, y: pos.y }, true)
                        }
                        className="h-[22px] rounded-[4px] bg-[var(--panel-input)] hover:bg-[var(--accent-soft)] border border-[var(--panel-border)] hover:border-[var(--accent)]/60 text-[9.5px] text-zinc-300 hover:text-white transition-colors cursor-pointer"
                      >
                        {pos.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Typography */}
                <div className="space-y-1.5 pt-2 border-t border-[var(--panel-border)]">
                  <span className="text-[9.5px] font-semibold uppercase tracking-wider text-zinc-500">
                    Typography
                  </span>
                  <div className="grid grid-cols-[1fr_84px] gap-1">
                    <select
                      aria-label="Font family"
                      value={selectedClip.textStyle.fontFamily}
                      onChange={(e) =>
                        updateClipText(selectedClip.id, { fontFamily: e.target.value }, true)
                      }
                      className="h-[24px] px-1.5 rounded-[4px] bg-[var(--panel-input)] border border-[var(--panel-border)] text-[10.5px] text-zinc-200 outline-none cursor-pointer"
                    >
                      {FONT_FAMILIES.map((f) => (
                        <option key={f.value} value={f.value}>
                          {f.label}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label="Font weight"
                      value={selectedClip.textStyle.fontWeight}
                      onChange={(e) =>
                        updateClipText(
                          selectedClip.id,
                          { fontWeight: e.target.value as ClipTextStyle["fontWeight"] },
                          true
                        )
                      }
                      className="h-[24px] px-1.5 rounded-[4px] bg-[var(--panel-input)] border border-[var(--panel-border)] text-[10.5px] text-zinc-200 outline-none cursor-pointer"
                    >
                      {FONT_WEIGHTS.map((w) => (
                        <option key={w.value} value={w.value}>
                          {w.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="flex items-center gap-1">
                    <div className="flex flex-1 bg-[var(--panel-input)] border border-[var(--panel-border)] rounded-[4px] overflow-hidden">
                      {(
                        [
                          { id: "left", icon: AlignLeft },
                          { id: "center", icon: AlignCenter },
                          { id: "right", icon: AlignRight },
                        ] as const
                      ).map((a) => {
                        const Icon = a.icon;
                        const active = selectedClip.textStyle!.align === a.id;
                        return (
                          <button
                            key={a.id}
                            type="button"
                            aria-label={`Align ${a.id}`}
                            aria-pressed={active}
                            onClick={() =>
                              updateClipText(selectedClip.id, { align: a.id }, true)
                            }
                            className={`flex-1 h-[22px] flex items-center justify-center transition-colors cursor-pointer ${
                              active
                                ? "bg-[var(--accent-soft)] text-[var(--accent-hover)]"
                                : "text-zinc-500 hover:text-zinc-200"
                            }`}
                          >
                            <Icon size={11} aria-hidden="true" />
                          </button>
                        );
                      })}
                    </div>

                    <button
                      type="button"
                      aria-pressed={selectedClip.textStyle.shadow}
                      onClick={() =>
                        updateClipText(
                          selectedClip.id,
                          { shadow: !selectedClip.textStyle!.shadow },
                          true
                        )
                      }
                      className={`h-[22px] px-2 rounded-[4px] border text-[10px] font-medium transition-colors cursor-pointer ${
                        selectedClip.textStyle.shadow
                          ? "bg-[var(--accent-soft)] border-[var(--accent)]/60 text-[var(--accent-hover)]"
                          : "bg-[var(--panel-input)] border-[var(--panel-border)] text-zinc-400"
                      }`}
                    >
                      Shadow
                    </button>
                  </div>

                  <ScrubInput
                    label="Font Size"
                    value={selectedClip.textStyle.fontSize}
                    defaultValue={72}
                    min={18}
                    max={180}
                    unit="px"
                    onCommit={pushHistory}
                    onChange={(v) => updateClipText(selectedClip.id, { fontSize: v })}
                  />
                  <ScrubInput
                    label="Box Opacity"
                    value={selectedClip.textStyle.backgroundOpacity}
                    defaultValue={45}
                    min={0}
                    max={100}
                    unit="%"
                    onCommit={pushHistory}
                    onChange={(v) =>
                      updateClipText(selectedClip.id, { backgroundOpacity: v })
                    }
                  />

                  <div className="grid grid-cols-2 gap-1.5 pt-0.5">
                    <label className="relative flex items-center justify-between bg-[var(--panel-input)] border border-[var(--panel-border)] hover:border-[var(--panel-border-strong)] rounded-[4px] px-2 h-[24px] text-[10px] text-zinc-300 cursor-pointer">
                      <span>Text</span>
                      <span className="flex items-center gap-1.5">
                        <span className="font-mono text-[9px] text-zinc-500 uppercase">
                          {selectedClip.textStyle.color}
                        </span>
                        <span
                          className="w-3.5 h-3.5 rounded-[3px] border border-white/25 shrink-0"
                          style={{ backgroundColor: selectedClip.textStyle.color }}
                        />
                      </span>
                      <input
                        type="color"
                        aria-label="Text color"
                        value={selectedClip.textStyle.color}
                        onFocus={pushHistory}
                        onChange={(e) =>
                          updateClipText(selectedClip.id, { color: e.target.value })
                        }
                        className="sr-only"
                      />
                    </label>
                    <label className="relative flex items-center justify-between bg-[var(--panel-input)] border border-[var(--panel-border)] hover:border-[var(--panel-border-strong)] rounded-[4px] px-2 h-[24px] text-[10px] text-zinc-300 cursor-pointer">
                      <span>Box</span>
                      <span className="flex items-center gap-1.5">
                        <span className="font-mono text-[9px] text-zinc-500 uppercase">
                          {selectedClip.textStyle.backgroundColor}
                        </span>
                        <span
                          className="w-3.5 h-3.5 rounded-[3px] border border-white/25 shrink-0"
                          style={{ backgroundColor: selectedClip.textStyle.backgroundColor }}
                        />
                      </span>
                      <input
                        type="color"
                        aria-label="Text backdrop color"
                        value={selectedClip.textStyle.backgroundColor}
                        onFocus={pushHistory}
                        onChange={(e) =>
                          updateClipText(selectedClip.id, {
                            backgroundColor: e.target.value,
                          })
                        }
                        className="sr-only"
                      />
                    </label>
                  </div>
                </div>
              </div>
            )}

            {/* BASIC / VIDEO / MOTION & TIMING TAB */}
            {activeTab === "basic" && (
              <div className="space-y-3.5">
                {selectedClip.kind !== "audio" && (
                  <section className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[9.5px] font-semibold uppercase tracking-wider text-zinc-500">
                        Transform
                      </span>
                      <div className="flex items-center gap-0.5">
                        <KromaTooltip label="Center Clip">
                          <button
                            type="button"
                            aria-label="Center clip"
                            onClick={() =>
                              updateClipTransform(selectedClip.id, { x: 0, y: 0 }, true)
                            }
                            className="w-5 h-5 rounded-[4px] flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/[0.08] cursor-pointer"
                          >
                            <Crosshair size={11} aria-hidden="true" />
                          </button>
                        </KromaTooltip>
                        <KromaTooltip label="Rotate +90°">
                          <button
                            type="button"
                            aria-label="Rotate 90 degrees"
                            onClick={() => {
                              const next =
                                ((selectedClip.transform.rotation + 90 + 180) % 360) - 180;
                              updateClipTransform(selectedClip.id, { rotation: next }, true);
                            }}
                            className="w-5 h-5 rounded-[4px] flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/[0.08] cursor-pointer"
                          >
                            <RotateCw size={11} aria-hidden="true" />
                          </button>
                        </KromaTooltip>
                        <KromaTooltip label="Flip Horizontal">
                          <button
                            type="button"
                            aria-label="Flip Horizontal"
                            aria-pressed={selectedClip.transform.flipH}
                            onClick={() =>
                              updateClipTransform(
                                selectedClip.id,
                                { flipH: !selectedClip.transform.flipH },
                                true
                              )
                            }
                            className={`w-5 h-5 rounded-[4px] flex items-center justify-center cursor-pointer ${
                              selectedClip.transform.flipH
                                ? "bg-[var(--accent-soft)] text-[var(--accent-hover)]"
                                : "text-zinc-400 hover:text-white hover:bg-white/[0.08]"
                            }`}
                          >
                            <FlipHorizontal size={11} aria-hidden="true" />
                          </button>
                        </KromaTooltip>
                        <KromaTooltip label="Flip Vertical">
                          <button
                            type="button"
                            aria-label="Flip Vertical"
                            aria-pressed={selectedClip.transform.flipV}
                            onClick={() =>
                              updateClipTransform(
                                selectedClip.id,
                                { flipV: !selectedClip.transform.flipV },
                                true
                              )
                            }
                            className={`w-5 h-5 rounded-[4px] flex items-center justify-center cursor-pointer ${
                              selectedClip.transform.flipV
                                ? "bg-[var(--accent-soft)] text-[var(--accent-hover)]"
                                : "text-zinc-400 hover:text-white hover:bg-white/[0.08]"
                            }`}
                          >
                            <FlipVertical size={11} aria-hidden="true" />
                          </button>
                        </KromaTooltip>
                      </div>
                    </div>

                    <ScrubInput
                      label="Position X"
                      value={selectedClip.transform.x}
                      defaultValue={0}
                      min={-Math.max(960, project.width)}
                      max={Math.max(960, project.width)}
                      unit="px"
                      onCommit={pushHistory}
                      onChange={(v) => updateClipTransform(selectedClip.id, { x: v })}
                    />
                    <ScrubInput
                      label="Position Y"
                      value={selectedClip.transform.y}
                      defaultValue={0}
                      min={-Math.max(540, project.height)}
                      max={Math.max(540, project.height)}
                      unit="px"
                      onCommit={pushHistory}
                      onChange={(v) => updateClipTransform(selectedClip.id, { y: v })}
                    />
                    <ScrubInput
                      label="Scale"
                      value={selectedClip.transform.scale}
                      defaultValue={100}
                      min={10}
                      max={300}
                      step={0.5}
                      unit="%"
                      onCommit={pushHistory}
                      onChange={(v) => updateClipTransform(selectedClip.id, { scale: v })}
                    />
                    <ScrubInput
                      label="Rotation"
                      value={selectedClip.transform.rotation}
                      defaultValue={0}
                      min={-180}
                      max={180}
                      step={0.5}
                      unit="°"
                      onCommit={pushHistory}
                      onChange={(v) => updateClipTransform(selectedClip.id, { rotation: v })}
                    />
                    <ScrubInput
                      label="Opacity"
                      value={selectedClip.transform.opacity}
                      defaultValue={100}
                      min={0}
                      max={100}
                      unit="%"
                      onCommit={pushHistory}
                      onChange={(v) => updateClipTransform(selectedClip.id, { opacity: v })}
                    />
                  </section>
                )}

                {/* Speed & Fades */}
                <section
                  className={`space-y-1.5 ${
                    selectedClip.kind !== "audio" ? "pt-2.5 border-t border-[var(--panel-border)]" : ""
                  }`}
                >
                  <span className="text-[9.5px] font-semibold uppercase tracking-wider text-zinc-500">
                    Speed &amp; Fades
                  </span>

                  {selectedClip.kind !== "image" && selectedClip.kind !== "text" && (
                    <>
                      <div className="grid grid-cols-4 gap-1 pb-0.5">
                        {[0.5, 1, 1.5, 2].map((sp) => (
                          <button
                            key={sp}
                            type="button"
                            aria-pressed={Math.abs(selectedClip.speed - sp) < 0.01}
                            onClick={() => updateClip(selectedClip.id, { speed: sp }, true)}
                            className={`h-[22px] rounded-[4px] border font-mono text-[10px] transition-colors cursor-pointer ${
                              Math.abs(selectedClip.speed - sp) < 0.01
                                ? "bg-[var(--accent-soft)] border-[var(--accent)] text-white"
                                : "bg-[var(--panel-input)] border-[var(--panel-border)] text-zinc-400 hover:text-white"
                            }`}
                          >
                            {sp}×
                          </button>
                        ))}
                      </div>
                      <ScrubInput
                        label="Speed"
                        value={selectedClip.speed}
                        defaultValue={1}
                        min={0.25}
                        max={4}
                        step={0.05}
                        unit="×"
                        onCommit={pushHistory}
                        onChange={(v) => updateClip(selectedClip.id, { speed: v })}
                      />
                    </>
                  )}

                  <div className="grid grid-cols-4 gap-1 pb-0.5">
                    {[
                      { label: "None", v: 0 },
                      { label: "0.3s", v: 0.3 },
                      { label: "0.6s", v: 0.6 },
                      { label: "1.0s", v: 1.0 },
                    ].map((f) => {
                      const clampedV = Math.min(f.v, selectedClip.duration / 2);
                      const active =
                        Math.abs(selectedClip.transition.fadeIn - clampedV) < 0.05 &&
                        Math.abs(selectedClip.transition.fadeOut - clampedV) < 0.05;
                      return (
                        <button
                          key={f.label}
                          type="button"
                          onClick={() =>
                            updateClipTransition(
                              selectedClip.id,
                              { fadeIn: clampedV, fadeOut: clampedV },
                              true
                            )
                          }
                          className={`h-[22px] rounded-[4px] border text-[9.5px] font-mono transition-colors cursor-pointer ${
                            active
                              ? "bg-[var(--accent-soft)] border-[var(--accent)] text-white"
                              : "bg-[var(--panel-input)] border-[var(--panel-border)] text-zinc-400 hover:text-white"
                          }`}
                        >
                          {f.label}
                        </button>
                      );
                    })}
                  </div>

                  <ScrubInput
                    label="Fade In"
                    value={selectedClip.transition.fadeIn}
                    defaultValue={0}
                    min={0}
                    max={Math.max(0.1, Math.min(5, selectedClip.duration / 2))}
                    step={0.1}
                    unit="s"
                    onCommit={pushHistory}
                    onChange={(v) => updateClipTransition(selectedClip.id, { fadeIn: v })}
                  />
                  <ScrubInput
                    label="Fade Out"
                    value={selectedClip.transition.fadeOut}
                    defaultValue={0}
                    min={0}
                    max={Math.max(0.1, Math.min(5, selectedClip.duration / 2))}
                    step={0.1}
                    unit="s"
                    onCommit={pushHistory}
                    onChange={(v) => updateClipTransition(selectedClip.id, { fadeOut: v })}
                  />
                </section>
              </div>
            )}

            {/* COLOR TAB */}
            {activeTab === "color" &&
              (selectedClip.kind === "video" || selectedClip.kind === "image") && (
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[9.5px] font-semibold uppercase tracking-wider text-zinc-500">
                        Color Looks
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          applyColorToAllVisualClips(selectedClip.colorGrade);
                          showToast("Applied grade to all visual clips");
                        }}
                        className="text-[9.5px] text-[var(--accent-hover)] hover:underline cursor-pointer"
                      >
                        Apply to all
                      </button>
                    </div>
                    <div className="grid grid-cols-4 gap-1">
                      {COLOR_PRESETS.map((p) => {
                        const isActive =
                          selectedClip.colorGrade.brightness === p.grade.brightness &&
                          selectedClip.colorGrade.contrast === p.grade.contrast &&
                          selectedClip.colorGrade.saturate === p.grade.saturate &&
                          selectedClip.colorGrade.hue === p.grade.hue;
                        return (
                          <button
                            key={p.id}
                            type="button"
                            aria-pressed={isActive}
                            onClick={() => updateClipColor(selectedClip.id, p.grade, true)}
                            className={`p-1 rounded-[4px] bg-[var(--panel-input)] border text-left transition-colors cursor-pointer ${
                              isActive
                                ? "border-[var(--accent)]"
                                : "border-[var(--panel-border)] hover:border-[var(--panel-border-strong)]"
                            }`}
                          >
                            <div
                              className="h-3.5 rounded-[2px] mb-1"
                              style={{ background: p.swatch }}
                            />
                            <div className="text-[8.5px] text-zinc-300 truncate">{p.name}</div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="space-y-1.5 pt-2.5 border-t border-[var(--panel-border)]">
                    <span className="text-[9.5px] font-semibold uppercase tracking-wider text-zinc-500">
                      Adjustments
                    </span>
                    <ScrubInput
                      label="Brightness"
                      value={selectedClip.colorGrade.brightness}
                      defaultValue={100}
                      min={20}
                      max={200}
                      unit="%"
                      onCommit={pushHistory}
                      onChange={(v) => updateClipColor(selectedClip.id, { brightness: v })}
                    />
                    <ScrubInput
                      label="Contrast"
                      value={selectedClip.colorGrade.contrast}
                      defaultValue={100}
                      min={20}
                      max={200}
                      unit="%"
                      onCommit={pushHistory}
                      onChange={(v) => updateClipColor(selectedClip.id, { contrast: v })}
                    />
                    <ScrubInput
                      label="Saturation"
                      value={selectedClip.colorGrade.saturate}
                      defaultValue={100}
                      min={0}
                      max={200}
                      unit="%"
                      onCommit={pushHistory}
                      onChange={(v) => updateClipColor(selectedClip.id, { saturate: v })}
                    />
                    <ScrubInput
                      label="Hue"
                      value={selectedClip.colorGrade.hue}
                      defaultValue={0}
                      min={-180}
                      max={180}
                      unit="°"
                      onCommit={pushHistory}
                      onChange={(v) => updateClipColor(selectedClip.id, { hue: v })}
                    />
                    <ScrubInput
                      label="Blur"
                      value={selectedClip.colorGrade.blur}
                      defaultValue={0}
                      min={0}
                      max={20}
                      step={0.5}
                      unit="px"
                      onCommit={pushHistory}
                      onChange={(v) => updateClipColor(selectedClip.id, { blur: v })}
                    />
                  </div>
                </div>
              )}

            {/* AUDIO TAB */}
            {activeTab === "audio" &&
              (selectedClip.kind === "audio" || selectedClip.kind === "video") && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between px-2 py-1.5 rounded-[5px] bg-[var(--panel-input)] border border-[var(--panel-border)]">
                    <span className="text-[10.5px] text-zinc-200 font-medium">Clip Audio</span>
                    <button
                      type="button"
                      aria-pressed={selectedClip.muted}
                      onClick={() =>
                        updateClip(selectedClip.id, { muted: !selectedClip.muted }, true)
                      }
                      className={`h-[22px] px-2 rounded-[4px] text-[10px] font-medium flex items-center gap-1 transition-colors cursor-pointer ${
                        selectedClip.muted
                          ? "bg-rose-500/20 text-rose-300 border border-rose-500/40"
                          : "bg-[var(--panel-elevated)] text-zinc-200 hover:bg-white/10 border border-[var(--panel-border)]"
                      }`}
                    >
                      {selectedClip.muted ? (
                        <>
                          <VolumeX size={11} aria-hidden="true" />
                          <span>Muted</span>
                        </>
                      ) : (
                        <>
                          <Volume2 size={11} aria-hidden="true" />
                          <span>Active</span>
                        </>
                      )}
                    </button>
                  </div>

                  <div className="grid grid-cols-4 gap-1">
                    {[0, 50, 100, 150].map((lvl) => {
                      const active =
                        (lvl === 0 && (selectedClip.muted || selectedClip.volume === 0)) ||
                        (lvl > 0 &&
                          !selectedClip.muted &&
                          Math.round(selectedClip.volume * 100) === lvl);
                      return (
                        <button
                          key={lvl}
                          type="button"
                          onClick={() =>
                            updateClip(
                              selectedClip.id,
                              { volume: lvl / 100, muted: lvl === 0 },
                              true
                            )
                          }
                          className={`h-[22px] rounded-[4px] border font-mono text-[10px] transition-colors cursor-pointer ${
                            active
                              ? "bg-[var(--accent-soft)] border-[var(--accent)] text-white"
                              : "bg-[var(--panel-input)] border-[var(--panel-border)] text-zinc-400 hover:text-white"
                          }`}
                        >
                          {lvl}%
                        </button>
                      );
                    })}
                  </div>

                  <ScrubInput
                    label="Volume"
                    value={Math.round(selectedClip.volume * 100)}
                    defaultValue={100}
                    min={0}
                    max={200}
                    unit="%"
                    onCommit={pushHistory}
                    onChange={(v) =>
                      updateClip(selectedClip.id, { volume: v / 100, muted: v === 0 })
                    }
                  />

                  {selectedClip.linkedClipId && (
                    <div className="pt-2 border-t border-[var(--panel-border)]">
                      <button
                        type="button"
                        onClick={() => {
                          unlinkClip(selectedClip.id);
                          showToast("Unlinked audio and video clips");
                        }}
                        className="w-full h-[26px] rounded-[5px] bg-[var(--panel-input)] hover:bg-[var(--panel-elevated)] border border-[var(--panel-border)] text-zinc-300 hover:text-white text-[10.5px] font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                      >
                        <Unlink size={11} aria-hidden="true" />
                        <span>Unlink Audio &amp; Video</span>
                      </button>
                    </div>
                  )}
                </div>
              )}
          </>
        )}
      </div>
    </aside>
  );
}
