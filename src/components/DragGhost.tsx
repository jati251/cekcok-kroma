import { useEffect, useRef } from "react";
import { Film, Image, Music } from "lucide-react";
import { useEditorStore } from "../stores/useEditorStore";

export function DragGhost() {
  const dragPayload = useEditorStore((s) => s.dragPayload);
  const initialCursor = useEditorStore((s) => s.dragCursor);
  const ghostRef = useRef<HTMLDivElement>(null);

  // Track pointer directly on the DOM transform (zero Zustand writes / React re-renders at 120Hz)
  useEffect(() => {
    if (!dragPayload) return;
    const onMove = (e: PointerEvent) => {
      if (ghostRef.current) {
        ghostRef.current.style.transform = `translate3d(${Math.round(e.clientX + 12)}px, ${Math.round(e.clientY + 12)}px, 0)`;
      }
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => window.removeEventListener("pointermove", onMove);
  }, [dragPayload]);

  if (!dragPayload || !initialCursor) return null;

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
      ref={ghostRef}
      className="fixed pointer-events-none z-50 flex items-center gap-2 pr-2.5 pl-1.5 py-1 rounded-md bg-[var(--panel-elevated)]/95 border border-[var(--accent)] text-zinc-100 shadow-xl text-[10.5px] font-medium backdrop-blur-sm will-change-transform"
      style={{
        transform: `translate3d(${Math.round(initialCursor.x + 12)}px, ${Math.round(initialCursor.y + 12)}px, 0)`,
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
