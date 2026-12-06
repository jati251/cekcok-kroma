import { Film, Image, Music } from "lucide-react";
import { useEditorStore } from "../stores/useEditorStore";

export function DragGhost() {
  const dragPayload = useEditorStore((s) => s.dragPayload);
  const dragCursor = useEditorStore((s) => s.dragCursor);

  if (!dragPayload || !dragCursor) return null;

  const { asset } = dragPayload;
  const Icon =
    asset.kind === "audio" ? Music : asset.kind === "image" ? Image : Film;
  const accentBar =
    asset.kind === "audio"
      ? "bg-emerald-500"
      : asset.kind === "image"
      ? "bg-amber-500"
      : "bg-blue-500";

  return (
    <div
      className="fixed pointer-events-none z-50 flex items-center gap-2 pr-2.5 pl-1.5 py-1 rounded-md bg-[var(--panel-elevated)]/95 border border-[var(--accent)] text-zinc-100 shadow-xl text-[10.5px] font-medium backdrop-blur-sm"
      style={{
        transform: `translate3d(${Math.round(dragCursor.x + 12)}px, ${Math.round(dragCursor.y + 12)}px, 0)`,
        left: 0,
        top: 0,
      }}
    >
      <span className={`w-1 h-5 rounded-full shrink-0 ${accentBar}`} />
      {asset.thumbnail ? (
        <img
          src={asset.thumbnail}
          alt=""
          className="w-7 h-4 rounded-[3px] object-cover shrink-0 bg-black"
        />
      ) : (
        <Icon size={12} className="text-zinc-300 shrink-0" aria-hidden="true" />
      )}
      <span className="max-w-[150px] truncate">{asset.name}</span>
      <span className="text-[9.5px] font-mono tabular-nums text-zinc-400">
        {asset.duration.toFixed(1)}s
      </span>
    </div>
  );
}
