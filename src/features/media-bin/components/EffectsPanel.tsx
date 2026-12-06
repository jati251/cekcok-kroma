import { useMemo } from "react";
import { Sparkles, Wand2, Zap } from "lucide-react";
import { useEditorStore } from "../../../stores/useEditorStore";
import { COLOR_PRESETS } from "../../../constants/editor";
import { TimelineClip } from "../../../types/editor";

const TRANSITION_PRESETS = [
  { id: "snappy", label: "Snappy Dissolve", sub: "0.25s", fadeIn: 0.25, fadeOut: 0.25 },
  { id: "smooth", label: "Smooth Cross Fade", sub: "0.5s", fadeIn: 0.5, fadeOut: 0.5 },
  { id: "cinematic", label: "Dip to Black", sub: "1.0s", fadeIn: 1.0, fadeOut: 1.0 },
  { id: "fade-in", label: "Fade In Only", sub: "0.6s In", fadeIn: 0.6, fadeOut: 0 },
  { id: "fade-out", label: "Fade Out Only", sub: "0.8s Out", fadeIn: 0, fadeOut: 0.8 },
  { id: "none", label: "Clear Fades", sub: "0s", fadeIn: 0, fadeOut: 0 },
];

const SPEED_PRESETS = [
  { label: "0.5×", sub: "Slow-Mo", speed: 0.5 },
  { label: "1.0×", sub: "Normal", speed: 1.0 },
  { label: "1.5×", sub: "Fast", speed: 1.5 },
  { label: "2.0×", sub: "2x Speed", speed: 2.0 },
];

export function EffectsPanel() {
  const tracks = useEditorStore((s) => s.tracks);
  const selectedClipId = useEditorStore((s) => s.selectedClipId);
  const updateClipColor = useEditorStore((s) => s.updateClipColor);
  const updateClipTransition = useEditorStore((s) => s.updateClipTransition);
  const updateClip = useEditorStore((s) => s.updateClip);
  const applyColorToAllVisualClips = useEditorStore((s) => s.applyColorToAllVisualClips);
  const applyTransitionToAllClips = useEditorStore((s) => s.applyTransitionToAllClips);
  const showToast = useEditorStore((s) => s.showToast);

  const selectedClip = useMemo<TimelineClip | null>(() => {
    if (!selectedClipId) return null;
    for (const t of tracks) {
      const found = t.items.find((c) => c.id === selectedClipId);
      if (found) return found;
    }
    return null;
  }, [tracks, selectedClipId]);

  const canColorGrade =
    selectedClip !== null && (selectedClip.kind === "video" || selectedClip.kind === "image");
  const canAdjustSpeed =
    selectedClip !== null && (selectedClip.kind === "video" || selectedClip.kind === "audio");

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <div className="h-[30px] px-2.5 bg-[var(--panel-header)] border-b border-[var(--panel-border)] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <Wand2 size={12} className="text-zinc-400 shrink-0" aria-hidden="true" />
          <h2 className="text-[11px] font-semibold text-zinc-100 truncate">FX &amp; Looks</h2>
        </div>
        <span className="text-[9.5px] text-zinc-500 truncate max-w-[110px]">
          {selectedClip ? selectedClip.name : "Sequence"}
        </span>
      </div>

      <div className="flex-1 overflow-y-auto p-2.5 space-y-4">
        {/* Color LUT Looks */}
        <section className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[9.5px] font-semibold uppercase tracking-wider text-zinc-400">
              Color Looks
            </span>
            <span className="text-[9px] text-zinc-500">
              {canColorGrade ? "Selected clip" : "Video / image"}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {COLOR_PRESETS.map((preset) => {
              const isActive =
                canColorGrade &&
                selectedClip.colorGrade.brightness === preset.grade.brightness &&
                selectedClip.colorGrade.contrast === preset.grade.contrast &&
                selectedClip.colorGrade.saturate === preset.grade.saturate &&
                selectedClip.colorGrade.hue === preset.grade.hue;
              return (
                <div
                  key={preset.id}
                  className={`rounded-[5px] bg-[var(--panel-input)] border p-1.5 transition-colors ${
                    isActive
                      ? "border-[var(--accent)]"
                      : "border-[var(--panel-border)] hover:border-[var(--panel-border-strong)]"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      if (!selectedClip) {
                        applyColorToAllVisualClips(preset.grade);
                        showToast(`Applied "${preset.name}" to all visual clips`);
                        return;
                      }
                      if (!canColorGrade) {
                        showToast("Select a video or image clip (or click All)");
                        return;
                      }
                      updateClipColor(selectedClip.id, preset.grade, true);
                      showToast(`Applied "${preset.name}" look`);
                    }}
                    className="w-full text-left cursor-pointer"
                  >
                    <div
                      className="h-5 rounded-[3px] mb-1.5"
                      style={{ background: preset.swatch }}
                    />
                    <div className="text-[10px] font-medium text-zinc-200 truncate">
                      {preset.name}
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      applyColorToAllVisualClips(preset.grade);
                      showToast(`Applied "${preset.name}" to all visual clips`);
                    }}
                    className="mt-1 w-full py-0.5 rounded-[3px] bg-white/[0.04] hover:bg-[var(--accent-soft)] text-[9px] text-zinc-400 hover:text-[var(--accent-hover)] transition-colors cursor-pointer"
                  >
                    Apply All
                  </button>
                </div>
              );
            })}
          </div>
        </section>

        {/* Transitions */}
        <section className="space-y-1.5">
          <div className="flex items-center gap-1 text-[9.5px] font-semibold uppercase tracking-wider text-zinc-400">
            <Sparkles size={10} aria-hidden="true" />
            <span>Fades &amp; Dissolves</span>
          </div>
          <div className="space-y-1">
            {TRANSITION_PRESETS.map((t) => {
              const isActive =
                selectedClip !== null &&
                Math.abs(selectedClip.transition.fadeIn - Math.min(t.fadeIn, selectedClip.duration / 2)) <
                  0.04 &&
                Math.abs(selectedClip.transition.fadeOut - Math.min(t.fadeOut, selectedClip.duration / 2)) <
                  0.04;
              return (
                <div
                  key={t.id}
                  className={`flex items-center justify-between gap-1.5 px-2 py-1 rounded-[5px] bg-[var(--panel-input)] border transition-colors ${
                    isActive
                      ? "border-[var(--accent)]"
                      : "border-[var(--panel-border)] hover:border-[var(--panel-border-strong)]"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      if (!selectedClip) {
                        applyTransitionToAllClips({ fadeIn: t.fadeIn, fadeOut: t.fadeOut });
                        showToast(`Applied ${t.label} to all clips`);
                        return;
                      }
                      const maxFade = selectedClip.duration / 2;
                      updateClipTransition(
                        selectedClip.id,
                        {
                          fadeIn: Math.min(t.fadeIn, maxFade),
                          fadeOut: Math.min(t.fadeOut, maxFade),
                        },
                        true
                      );
                      showToast(`Applied ${t.label}`);
                    }}
                    className="flex-1 text-left cursor-pointer"
                  >
                    <div className="text-[10px] font-medium text-zinc-200 hover:text-white">
                      {t.label}
                    </div>
                    <div className="text-[9px] font-mono text-zinc-500">{t.sub}</div>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      applyTransitionToAllClips({ fadeIn: t.fadeIn, fadeOut: t.fadeOut });
                      showToast(`Applied ${t.label} to all clips`);
                    }}
                    className="px-1.5 py-0.5 rounded-[3px] bg-white/[0.05] hover:bg-[var(--accent-soft)] text-[9px] text-zinc-400 hover:text-[var(--accent-hover)] cursor-pointer shrink-0 transition-colors"
                  >
                    All
                  </button>
                </div>
              );
            })}
          </div>
        </section>

        {/* Quick Speed */}
        <section className="space-y-1.5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1 text-[9.5px] font-semibold uppercase tracking-wider text-zinc-400">
              <Zap size={10} aria-hidden="true" />
              <span>Clip Speed</span>
            </div>
            {!canAdjustSpeed && (
              <span className="text-[9px] text-zinc-500">Video / audio only</span>
            )}
          </div>
          <div className="grid grid-cols-4 gap-1">
            {SPEED_PRESETS.map((sp) => {
              const isActive =
                canAdjustSpeed && Math.abs(selectedClip.speed - sp.speed) < 0.02;
              return (
                <button
                  key={sp.label}
                  type="button"
                  disabled={!canAdjustSpeed}
                  aria-pressed={isActive}
                  onClick={() => {
                    if (!canAdjustSpeed || !selectedClip) return;
                    updateClip(selectedClip.id, { speed: sp.speed }, true);
                    showToast(`Speed set to ${sp.label}`);
                  }}
                  className={`py-1.5 rounded-[5px] border text-center transition-colors disabled:opacity-35 disabled:pointer-events-none cursor-pointer ${
                    isActive
                      ? "bg-[var(--accent-soft)] border-[var(--accent)] text-white"
                      : "bg-[var(--panel-input)] hover:bg-[var(--panel-elevated)] border-[var(--panel-border)] hover:border-[var(--panel-border-strong)]"
                  }`}
                >
                  <div className="text-[10px] font-mono font-semibold text-zinc-100">
                    {sp.label}
                  </div>
                  <div className="text-[8px] text-zinc-500">{sp.sub}</div>
                </button>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}
