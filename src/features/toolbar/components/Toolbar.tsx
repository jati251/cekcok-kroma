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
    <div className="w-8 bg-[#1a1a1e] border-r border-[var(--panel-border)] flex flex-col items-center py-1.5 gap-1 shrink-0">
      {tools.map((t) => {
        const Icon = t.icon;
        const active = activeTool === t.id;
        return (
          <KromaTooltip key={t.id} label={t.label} shortcut={t.key} side="right">
            <button
              onClick={() => setActiveTool(t.id)}
              className={`w-6 h-6 rounded-[2px] flex items-center justify-center transition-colors ${
                active
                  ? "bg-[#2563eb] text-white"
                  : "text-zinc-400 hover:text-white hover:bg-[#2a2a32]"
              }`}
            >
              <Icon size={13} />
            </button>
          </KromaTooltip>
        );
      })}

      <div className="w-4 h-[1px] bg-[#2a2a32] my-0.5" />

      <KromaTooltip label="Insert Title Overlay" shortcut="T" side="right">
        <button
          onClick={() => {
            addTextClip();
            showToast("Inserted Title overlay at playhead");
          }}
          className="w-6 h-6 rounded-[2px] flex items-center justify-center text-violet-400 hover:text-white hover:bg-violet-600/30 transition-colors"
        >
          <Type size={13} />
        </button>
      </KromaTooltip>
    </div>
  );
}
