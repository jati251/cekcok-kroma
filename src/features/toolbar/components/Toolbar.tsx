import { Hand, MousePointer2, Scissors, Type } from "lucide-react";
import { useEditorStore } from "../../../stores/useEditorStore";
import { Tool } from "../../../types/editor";
import { KromaTooltip } from "../../../components/KromaTooltip";

export function Toolbar() {
  const activeTool = useEditorStore((s) => s.activeTool);
  const setActiveTool = useEditorStore((s) => s.setActiveTool);
  const addTextClip = useEditorStore((s) => s.addTextClip);
  const showToast = useEditorStore((s) => s.showToast);

  const tools: Array<{ id: Tool; icon: typeof MousePointer2; label: string; key: string }> = [
    { id: "selection", icon: MousePointer2, label: "Selection Tool", key: "V" },
    { id: "razor", icon: Scissors, label: "Razor Tool", key: "C" },
    { id: "hand", icon: Hand, label: "Hand Tool", key: "H" },
  ];

  return (
    <div className="w-8 bg-[var(--panel-header)] border-r border-[var(--panel-border)] flex flex-col items-center py-1.5 gap-1 shrink-0">
      {tools.map((t) => {
        const Icon = t.icon;
        const active = activeTool === t.id;
        return (
          <KromaTooltip key={t.id} label={t.label} shortcut={t.key} side="right">
            <button
              type="button"
              aria-label={t.label}
              aria-pressed={active}
              onClick={() => setActiveTool(t.id)}
              className={`w-6 h-6 rounded-[4px] flex items-center justify-center transition-colors cursor-pointer ${
                active
                  ? "bg-[var(--accent)] text-white"
                  : "text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.07]"
              }`}
            >
              <Icon size={13} aria-hidden="true" />
            </button>
          </KromaTooltip>
        );
      })}

      <div className="w-4 h-[1px] bg-[var(--panel-border)] my-0.5" />

      <KromaTooltip label="Insert Title Overlay" shortcut="T" side="right">
        <button
          type="button"
          aria-label="Insert Title Overlay"
          onClick={() => {
            addTextClip();
            showToast("Inserted Title overlay at playhead");
          }}
          className="w-6 h-6 rounded-[4px] flex items-center justify-center text-violet-400 hover:text-white hover:bg-violet-500/20 transition-colors cursor-pointer"
        >
          <Type size={13} aria-hidden="true" />
        </button>
      </KromaTooltip>
    </div>
  );
}
