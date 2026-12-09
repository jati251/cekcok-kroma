import { Loader2 } from "lucide-react";
import { useEditorStore } from "../stores/useEditorStore";
import { formatTimecode } from "../utils/timecode";

const TOOL_LABELS: Record<string, string> = {
  selection: "Select (V)",
  razor: "Razor (C)",
  hand: "Hand (H)",
  text: "Title (T)",
};

export function StatusBar() {
  const editorMode = useEditorStore((s) => s.editorMode);
  const activeTool = useEditorStore((s) => s.activeTool);
  const videoTracks = useEditorStore((s) =>
    s.tracks.reduce((n, t) => n + (t.type === "video" ? 1 : 0), 0)
  );
  const audioTracks = useEditorStore((s) =>
    s.tracks.reduce((n, t) => n + (t.type === "audio" ? 1 : 0), 0)
  );
  const totalClips = useEditorStore((s) =>
    s.tracks.reduce((acc, t) => acc + t.items.length, 0)
  );
  const seqDur = useEditorStore((s) => s.sequenceDuration);
  const project = useEditorStore((s) => s.project);
  const isSnapping = useEditorStore((s) => s.isSnapping);
  const toggleSnapping = useEditorStore((s) => s.toggleSnapping);
  const linkedSelection = useEditorStore((s) => s.linkedSelection);
  const toggleLinkedSelection = useEditorStore((s) => s.toggleLinkedSelection);
  const zoomLevel = useEditorStore((s) => s.zoomLevel);
  const toastMessage = useEditorStore((s) => s.toastMessage);
  const backgroundTasks = useEditorStore((s) => s.backgroundTasks);

  const activeTask = backgroundTasks[0] ?? null;

  return (
    <footer className="h-6 px-2.5 flex items-center justify-between gap-2 bg-[var(--panel-header)] border-t border-[var(--panel-border)] text-[10px] text-zinc-500 shrink-0 select-none">
      {/* Left: Active Tool + Live Status / Background Task */}
      <div className="flex items-center gap-2 min-w-0">
        <span className="px-1.5 py-[1px] rounded-[3px] bg-white/[0.06] border border-[var(--panel-border)] text-zinc-200 font-medium shrink-0">
          {editorMode === "easy" ? "Easy Mode" : TOOL_LABELS[activeTool] || activeTool}
        </span>

        {activeTask && (
          <div className="flex items-center gap-1.5 px-1.5 py-[1px] rounded-[3px] bg-[var(--accent-soft)] text-[var(--accent-hover)] shrink-0">
            <Loader2 size={10} className="animate-spin shrink-0" aria-hidden="true" />
            <span className="truncate max-w-[160px] font-medium">{activeTask.label}</span>
            {typeof activeTask.progress === "number" && (
              <span className="font-mono tabular-nums text-[9.5px]">
                {Math.round(activeTask.progress)}%
              </span>
            )}
            {backgroundTasks.length > 1 && (
              <span className="text-[9px] opacity-75">+{backgroundTasks.length - 1}</span>
            )}
          </div>
        )}

        <span
          role="status"
          aria-live="polite"
          className="truncate hidden sm:inline"
        >
          {toastMessage ? (
            <span className="text-zinc-200 font-medium">{toastMessage}</span>
          ) : (
            <span className="text-zinc-500">
              {editorMode === "easy"
                ? "Drag cards to reorder · Drop files anywhere to add · Space to play"
                : "Q/W ripple trim · ⌘B split · J/K/L shuttle · ? shortcuts"}
            </span>
          )}
        </span>
      </div>

      {/* Right: Technical Telemetry + Quick Toggles */}
      <div className="flex items-center gap-2 font-mono tabular-nums text-[10px] shrink-0">
        {editorMode === "pro" && (
          <>
            <button
              type="button"
              onClick={toggleSnapping}
              title="Toggle timeline snapping (S)"
              aria-pressed={isSnapping}
              className={`px-1 rounded-[3px] transition-colors cursor-pointer ${
                isSnapping
                  ? "text-[var(--accent-hover)] bg-[var(--accent-soft)]"
                  : "text-zinc-600 hover:text-zinc-300"
              }`}
            >
              SNAP
            </button>
            <button
              type="button"
              onClick={toggleLinkedSelection}
              title="Toggle linked A/V selection (⇧L)"
              aria-pressed={linkedSelection}
              className={`hidden sm:inline px-1 rounded-[3px] transition-colors cursor-pointer ${
                linkedSelection
                  ? "text-[var(--accent-hover)] bg-[var(--accent-soft)]"
                  : "text-zinc-600 hover:text-zinc-300"
              }`}
            >
              LINK
            </button>
            <span className="text-zinc-700 hidden md:inline">|</span>
          </>
        )}

        <span className="hidden md:inline text-zinc-400">
          {project.width}×{project.height} · {project.fps}fps
        </span>
        <span className="text-zinc-700 hidden lg:inline">|</span>
        <span className="hidden lg:inline text-zinc-400">
          {videoTracks}V/{audioTracks}A · {totalClips} clip{totalClips === 1 ? "" : "s"}
        </span>
        <span className="text-zinc-700 hidden sm:inline">|</span>
        <span className="hidden sm:inline text-zinc-300">
          {formatTimecode(seqDur, project.fps)}
        </span>
        {editorMode === "pro" && (
          <>
            <span className="text-zinc-700 hidden xl:inline">|</span>
            <span className="hidden xl:inline text-zinc-500">{Math.round(zoomLevel)}px/s</span>
          </>
        )}
      </div>
    </footer>
  );
}
