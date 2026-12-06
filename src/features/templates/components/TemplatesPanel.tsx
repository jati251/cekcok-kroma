import { useState } from "react";
import { LayoutTemplate, Layers, Play } from "lucide-react";
import { useEditorStore } from "../../../stores/useEditorStore";
import { TemplateCategory, VIDEO_TEMPLATES, VideoTemplate } from "..";

const CATEGORIES: Array<{ id: TemplateCategory; label: string }> = [
  { id: "all", label: "All" },
  { id: "social", label: "Social" },
  { id: "youtube", label: "YouTube" },
  { id: "promo", label: "Promo" },
  { id: "minimal", label: "Minimal" },
];

export function TemplatesPanel() {
  const tracks = useEditorStore((s) => s.tracks);
  const applyTemplate = useEditorStore((s) => s.applyTemplate);
  const showToast = useEditorStore((s) => s.showToast);

  const [category, setCategory] = useState<TemplateCategory>("all");

  const hasExistingClips = tracks.some((t) => t.items.length > 0);
  const filtered =
    category === "all"
      ? VIDEO_TEMPLATES
      : VIDEO_TEMPLATES.filter((t) => t.category === category);

  const handleApply = (tpl: VideoTemplate, mode: "fresh" | "overlay") => {
    applyTemplate(tpl, mode);
    showToast(
      mode === "fresh"
        ? `Loaded "${tpl.name}" template — press Space to preview`
        : `Applied "${tpl.name}" titles & color look`
    );
  };

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Compact Header */}
      <div className="h-[30px] px-2.5 bg-[var(--panel-header)] border-b border-[var(--panel-border)] flex items-center justify-between shrink-0">
        <div className="flex items-center gap-1.5">
          <LayoutTemplate size={12} className="text-zinc-400" aria-hidden="true" />
          <h2 className="text-[11px] font-semibold text-zinc-100">Templates</h2>
        </div>
        <span className="text-[9.5px] font-mono text-zinc-500">{filtered.length}</span>
      </div>

      {/* Category Filter Strip */}
      <div className="px-2 py-1.5 border-b border-[var(--panel-border)] flex items-center gap-1 overflow-x-auto shrink-0">
        {CATEGORIES.map((c) => {
          const active = category === c.id;
          return (
            <button
              key={c.id}
              type="button"
              aria-pressed={active}
              onClick={() => setCategory(c.id)}
              className={`px-2 py-0.5 rounded-[4px] text-[9.5px] font-medium shrink-0 transition-colors cursor-pointer ${
                active
                  ? "bg-white/[0.14] text-white"
                  : "text-zinc-500 hover:text-zinc-200"
              }`}
            >
              {c.label}
            </button>
          );
        })}
      </div>

      {/* Template Cards */}
      <div className="flex-1 overflow-y-auto p-2 space-y-2">
        {filtered.map((tpl) => (
          <div
            key={tpl.id}
            className="rounded-[6px] bg-[var(--panel-input)] border border-[var(--panel-border)] hover:border-[var(--panel-border-strong)] overflow-hidden transition-colors"
          >
            {/* Preview Banner */}
            <div
              className="h-14 relative px-2 py-1.5 flex flex-col justify-between overflow-hidden"
              style={{ background: tpl.previewGradient }}
            >
              <div className="flex items-center justify-between">
                <span className="px-1.5 py-[1px] rounded-[3px] bg-black/65 text-[8.5px] font-mono font-semibold text-white">
                  {tpl.aspectLabel}
                </span>
                <span className="px-1.5 py-[1px] rounded-[3px] bg-black/65 text-[8.5px] font-mono text-zinc-200">
                  {tpl.totalDuration.toFixed(1)}s · {tpl.fps}fps
                </span>
              </div>
              <div className="text-[10px] font-semibold tracking-wide text-white drop-shadow truncate">
                {tpl.overlays[0]?.textStyle.text.replace(/\n/g, " · ") || tpl.name}
              </div>
            </div>

            {/* Meta + Actions */}
            <div className="p-2 space-y-1.5 bg-[var(--panel-elevated)] border-t border-[var(--panel-border)]">
              <div>
                <div className="text-[10.5px] font-semibold text-zinc-100 leading-tight">
                  {tpl.name}
                </div>
                <p className="text-[9.5px] text-zinc-400 leading-snug mt-0.5">
                  {tpl.tagline}
                </p>
              </div>

              <div className="flex items-center gap-1 pt-0.5">
                <button
                  type="button"
                  onClick={() => handleApply(tpl, "fresh")}
                  className="flex-1 h-[22px] rounded-[4px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[10px] font-medium flex items-center justify-center gap-1 transition-colors cursor-pointer"
                >
                  <Play size={9} aria-hidden="true" />
                  <span>{hasExistingClips ? "Load Fresh" : "Use Template"}</span>
                </button>
                {hasExistingClips && (
                  <button
                    type="button"
                    onClick={() => handleApply(tpl, "overlay")}
                    title="Keep your footage and add template titles, aspect ratio & color look"
                    className="h-[22px] px-2 rounded-[4px] bg-[var(--panel-input)] hover:bg-white/[0.08] border border-[var(--panel-border)] text-zinc-300 hover:text-white text-[10px] font-medium flex items-center gap-1 transition-colors cursor-pointer"
                  >
                    <Layers size={9} aria-hidden="true" />
                    <span>Overlay</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
