import { useState } from "react";
import { Plus, Type } from "lucide-react";
import { useEditorStore } from "../../../stores/useEditorStore";
import { TEXT_PRESETS } from "..";

function hexToRgba(hex: string, opacityPct: number): string {
  const clean = hex.replace("#", "").trim();
  const alpha = Math.max(0, Math.min(1, opacityPct / 100));
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  return hex;
}

export function TextPresetsPanel() {
  const addTextClip = useEditorStore((s) => s.addTextClip);
  const addStyledTextClip = useEditorStore((s) => s.addStyledTextClip);
  const showToast = useEditorStore((s) => s.showToast);

  const [quickText, setQuickText] = useState("");

  const handleQuickAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = quickText.trim();
    addTextClip(undefined, trimmed || "Your Title Here");
    setQuickText("");
    showToast("Added title at playhead");
  };

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <div className="h-[30px] px-2.5 bg-[var(--panel-header)] border-b border-[var(--panel-border)] flex items-center justify-between shrink-0">
        <div className="flex items-center gap-1.5">
          <Type size={12} className="text-violet-400" aria-hidden="true" />
          <h2 className="text-[11px] font-semibold text-zinc-100">Titles &amp; Text</h2>
        </div>
        <kbd className="text-[9px] font-mono text-zinc-500">T</kbd>
      </div>

      {/* Quick-Type Title Bar */}
      <form
        onSubmit={handleQuickAdd}
        className="px-2 py-1.5 border-b border-[var(--panel-border)] flex items-center gap-1 shrink-0"
      >
        <input
          type="text"
          aria-label="Quick title text"
          value={quickText}
          onChange={(e) => setQuickText(e.target.value)}
          placeholder="Type title & press Enter..."
          className="flex-1 h-[24px] px-2 rounded-[4px] bg-[var(--panel-input)] border border-[var(--panel-border)] focus:border-[var(--accent)] text-[10.5px] text-zinc-100 placeholder:text-zinc-500 outline-none select-text"
        />
        <button
          type="submit"
          aria-label="Add quick title"
          className="h-[24px] px-2 rounded-[4px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[10px] font-medium flex items-center gap-0.5 transition-colors cursor-pointer shrink-0"
        >
          <Plus size={11} aria-hidden="true" />
          <span>Add</span>
        </button>
      </form>

      {/* Styled Text Preset Cards */}
      <div className="flex-1 overflow-y-auto p-2 grid grid-cols-1 gap-1.5 content-start">
        {TEXT_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            onClick={() => {
              addStyledTextClip(preset);
              showToast(`Inserted "${preset.name}" at playhead`);
            }}
            className="group w-full text-left rounded-[5px] bg-[var(--panel-input)] hover:bg-[var(--panel-elevated)] border border-[var(--panel-border)] hover:border-[var(--accent)]/70 p-1.5 transition-colors cursor-pointer"
          >
            <div className="h-10 rounded-[4px] bg-[#08090c] border border-white/[0.05] flex items-center justify-center px-2 mb-1.5 overflow-hidden">
              <span
                className="px-2 py-0.5 rounded-[3px] text-[10.5px] truncate max-w-full"
                style={{
                  fontFamily: preset.textStyle.fontFamily,
                  fontWeight: preset.textStyle.fontWeight,
                  color: preset.textStyle.color,
                  textShadow: preset.textStyle.shadow ? "0 1px 4px rgba(0,0,0,0.85)" : "none",
                  backgroundColor:
                    preset.textStyle.backgroundOpacity > 0
                      ? hexToRgba(
                          preset.textStyle.backgroundColor,
                          preset.textStyle.backgroundOpacity
                        )
                      : "transparent",
                }}
              >
                {preset.previewText}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[10.5px] font-medium text-zinc-200 group-hover:text-white">
                {preset.name}
              </span>
              <span className="px-1.5 py-[1px] rounded-[3px] bg-white/[0.06] text-[8.5px] text-zinc-400">
                {preset.tag}
              </span>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}
