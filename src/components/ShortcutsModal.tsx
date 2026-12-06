import { useEffect } from "react";
import { Keyboard, X } from "lucide-react";
import { useEditorStore } from "../stores/useEditorStore";

const isMac =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform);
const MOD = isMac ? "⌘" : "Ctrl+";

const SHORTCUT_GROUPS: Array<{
  title: string;
  items: Array<{ keys: string; desc: string }>;
}> = [
  {
    title: "Playback & Navigation",
    items: [
      { keys: "Space", desc: "Play / Pause" },
      { keys: "J / K / L", desc: "Shuttle Reverse / Pause / Forward" },
      { keys: "← / →", desc: "Step 1 Frame Back / Forward" },
      { keys: "Shift + ← / →", desc: "Jump 1 Second Back / Forward" },
      { keys: "Home / End", desc: "Jump to Start / Sequence End" },
      { keys: "I / O", desc: "Mark In / Mark Out" },
    ],
  },
  {
    title: "Editing",
    items: [
      { keys: `${MOD}B / ${MOD}K`, desc: "Split Clip at Playhead" },
      { keys: "Q / W", desc: "Ripple Trim Start / End to Playhead" },
      { keys: "T", desc: "Insert Title Overlay at Playhead" },
      { keys: `${MOD}D`, desc: "Duplicate Selected Clip" },
      { keys: "Delete", desc: "Delete Selected Clip(s)" },
      { keys: "Shift + Delete", desc: "Ripple Delete Selected Clip" },
      { keys: `${MOD}Z / ${MOD}Shift+Z`, desc: "Undo / Redo" },
    ],
  },
  {
    title: "Tools & Timeline",
    items: [
      { keys: "V / C / H", desc: "Select / Razor / Hand Tool" },
      { keys: "S / L", desc: "Toggle Snapping / Linked Selection" },
      { keys: "+ / -", desc: "Zoom Timeline In / Out" },
      { keys: `${MOD}Scroll`, desc: "Zoom Timeline at Cursor" },
    ],
  },
];

export function ShortcutsModal() {
  const isOpen = useEditorStore((s) => s.isShortcutsOpen);
  const setOpen = useEditorStore((s) => s.setShortcutsOpen);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, setOpen]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/65 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={() => setOpen(false)}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard Shortcuts"
        className="w-full max-w-md bg-[var(--panel-bg)] border border-[var(--panel-border-strong)] rounded-lg shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="h-10 px-3.5 flex items-center justify-between border-b border-[var(--panel-border)] bg-[var(--panel-header)]">
          <div className="flex items-center gap-2">
            <Keyboard size={13} className="text-[var(--accent-hover)]" aria-hidden="true" />
            <h2 className="text-[12px] font-semibold text-zinc-100">Keyboard Shortcuts</h2>
          </div>
          <button
            type="button"
            aria-label="Close shortcuts dialog"
            onClick={() => setOpen(false)}
            className="w-6 h-6 flex items-center justify-center text-zinc-400 hover:text-white rounded-[4px] hover:bg-white/10 transition-colors cursor-pointer"
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>

        <div className="p-3.5 max-h-[70vh] overflow-y-auto space-y-4">
          {SHORTCUT_GROUPS.map((group) => (
            <section key={group.title} className="space-y-1">
              <div className="text-[9.5px] font-semibold uppercase tracking-wider text-zinc-500 px-1">
                {group.title}
              </div>
              <div className="divide-y divide-[var(--panel-border)] rounded-[6px] border border-[var(--panel-border)] bg-[var(--panel-input)]/60">
                {group.items.map((item) => (
                  <div
                    key={item.keys}
                    className="py-1.5 px-2.5 flex items-center justify-between text-[11px]"
                  >
                    <span className="text-zinc-300">{item.desc}</span>
                    <kbd className="px-1.5 py-0.5 rounded-[4px] bg-[var(--panel-elevated)] border border-[var(--panel-border-strong)] font-mono text-[9.5px] text-zinc-200">
                      {item.keys}
                    </kbd>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
