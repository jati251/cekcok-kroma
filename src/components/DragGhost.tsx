import { Film, Image, Music } from "lucide-react";
import { useEditorStore } from "../stores/useEditorStore";

export function DragGhost() {
  const dragPayload = useEditorStore((s) => s.dragPayload);
  const dragCursor = useEditorStore((s) => s.dragCursor);

  if (!dragPayload || !dragCursor) return null;

  const { asset } = dragPayload;
  const Icon =
    asset.kind === "audio" ? Music : asset.kind === "image" ? Image : Film;

  return (
    <div
      className="fixed pointer-events-none z-50 flex items-center gap-2 px-2.5 py-1.5 rounded bg-blue-600/95 border border-blue-300/60 text-white shadow-xl text-[11px] font-medium backdrop-blur-sm"
      style={{
        left: dragCursor.x + 12,
        top: dragCursor.y + 12,
      }}
    >
      <Icon size={13} />
      <span className="max-w-[160px] truncate">{asset.name}</span>
      <span className="text-[10px] font-mono opacity-80">
        {asset.duration.toFixed(1)}s
      </span>
    </div>
  );
}
