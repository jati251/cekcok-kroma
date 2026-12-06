import { Keyboard, X } from "lucide-react";
import { useEditorStore } from "../stores/useEditorStore";

const SHORTCUTS = [
  { keys: "Space", desc: "Play / Pause" },
  { keys: "← / →", desc: "Step 1 Frame Back / Forward" },
  { keys: "Shift + ← / →", desc: "Step 10 Frames Back / Forward" },
  { keys: "Home / End", desc: "Jump to Start / Sequence End" },
  { keys: "V", desc: "Selection Tool" },
  { keys: "C", desc: "Razor (Cut) Tool" },
  { keys: "H", desc: "Hand (Pan) Tool" },
  { keys: "T", desc: "Add Title Overlay at Playhead" },
  { keys: "Ctrl + K", desc: "Split Clip at Playhead" },
  { keys: "S", desc: "Toggle Magnetic Snapping" },
  { keys: "L", desc: "Toggle Linked Video/Audio Selection" },
  { keys: "I / O", desc: "Mark In / Mark Out" },
  { keys: "Delete / Backspace", desc: "Delete Selected Clip" },
  { keys: "Shift + Delete", desc: "Ripple Delete Selected Clip" },
  { keys: "Ctrl + D", desc: "Duplicate Selected Clip" },
  { keys: "Ctrl + Z / Shift+Z", desc: "Undo / Redo" },
  { keys: "+ / -", desc: "Zoom Timeline In / Out" },
];

export function ShortcutsModal() {
  const isOpen = useEditorStore((s) => s.isShortcutsOpen);
  const setOpen = useEditorStore((s) => s.setShortcutsOpen);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={() => setOpen(false)}
    >
      <div
        className="w-full max-w-md bg-[#1a1a20] border border-[#2f2f3a] rounded-lg shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3 flex items-center justify-between border-b border-[#2a2a33] bg-[#202028]">
          <div className="flex items-center gap-2">
            <Keyboard size={15} className="text-blue-400" />
            <h2 className="text-[13px] font-semibold text-white">Keyboard Shortcuts</h2>
          </div>
          <button
            onClick={() => setOpen(false)}
            className="text-zinc-400 hover:text-white p-1 rounded hover:bg-[#2c2c36] cursor-pointer"
          >
            <X size={14} />
          </button>
        </div>

        <div className="p-3 max-h-[65vh] overflow-y-auto divide-y divide-[#25252e]">
          {SHORTCUTS.map((item) => (
            <div
              key={item.keys}
              className="py-1.5 px-1 flex items-center justify-between text-[11px]"
            >
              <span className="text-zinc-300">{item.desc}</span>
              <kbd className="px-2 py-0.5 rounded bg-[#121216] border border-[#32323e] font-mono text-[10px] text-blue-300">
                {item.keys}
              </kbd>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
