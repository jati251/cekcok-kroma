import { getSequenceDuration, useEditorStore } from "../stores/useEditorStore";
import { formatTimecode } from "../utils/timecode";

const TOOL_LABELS: Record<string, string> = {
  selection: "Selection (V)",
  razor: "Razor Cut (C)",
  hand: "Hand Pan (H)",
  text: "Type (T)",
};

export function StatusBar() {
  const activeTool = useEditorStore((s) => s.activeTool);
  const tracks = useEditorStore((s) => s.tracks);
  const project = useEditorStore((s) => s.project);
  const isSnapping = useEditorStore((s) => s.isSnapping);
  const linkedSelection = useEditorStore((s) => s.linkedSelection);
  const zoomLevel = useEditorStore((s) => s.zoomLevel);
  const toastMessage = useEditorStore((s) => s.toastMessage);

  const videoTracks = tracks.filter((t) => t.type === "video").length;
  const audioTracks = tracks.filter((t) => t.type === "audio").length;
  const totalClips = tracks.reduce((acc, t) => acc + t.items.length, 0);
  const seqDur = getSequenceDuration(tracks);

  return (
    <footer className="h-[22px] px-2.5 flex items-center justify-between bg-[#151519] border-t border-[var(--panel-border)] text-[10px] text-zinc-500 shrink-0 select-none">
      {/* Left: Tool & Live Status / Toast */}
      <div className="flex items-center gap-2 min-w-0">
        <span className="text-zinc-300 font-medium shrink-0">
          {TOOL_LABELS[activeTool] || activeTool}
        </span>
        <span className="text-zinc-700 hidden sm:inline">|</span>
        <span className="truncate text-zinc-400 hidden sm:inline">
          {toastMessage ? (
            <span className="text-blue-400">{toastMessage}</span>
          ) : (
            "Right-click clips for menu · Drag blue numbers to scrub · Ctrl+Scroll to zoom"
          )}
        </span>
      </div>

      {/* Right: Technical Telemetry */}
      <div className="flex items-center gap-2.5 font-mono text-[10px] shrink-0">
        <span className={isSnapping ? "text-blue-400" : "text-zinc-600"}>
          SNAP:{isSnapping ? "ON" : "OFF"}
        </span>
        <span className={`hidden sm:inline ${linkedSelection ? "text-blue-400" : "text-zinc-600"}`}>
          LINK:{linkedSelection ? "ON" : "OFF"}
        </span>
        <span className="text-zinc-600 hidden md:inline">|</span>
        <span className="hidden md:inline">
          {videoTracks}V/{audioTracks}A · {totalClips} clip{totalClips === 1 ? "" : "s"}
        </span>
        <span className="text-zinc-600 hidden sm:inline">|</span>
        <span className="hidden sm:inline">DUR {formatTimecode(seqDur, project.fps)}</span>
        <span className="text-zinc-600 hidden lg:inline">|</span>
        <span className="hidden lg:inline">{Math.round(zoomLevel)}px/s</span>
      </div>
    </footer>
  );
}
