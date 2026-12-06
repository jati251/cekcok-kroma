import { useRef, useState } from "react";
import { Download, Loader2, X } from "lucide-react";
import { getSequenceDuration, useEditorStore } from "../stores/useEditorStore";
import { exportSequenceToVideo } from "../engine/exporter";
import { sharedCompositor } from "../engine/compositor";
import { sharedAudioEngine } from "../engine/audioEngine";
import { formatTimecode } from "../utils/timecode";

export function ExportModal() {
  const isOpen = useEditorStore((s) => s.isExportOpen);
  const setOpen = useEditorStore((s) => s.setExportOpen);
  const project = useEditorStore((s) => s.project);
  const tracks = useEditorStore((s) => s.tracks);
  const inPoint = useEditorStore((s) => s.inPoint);
  const outPoint = useEditorStore((s) => s.outPoint);
  const setIsPlaying = useEditorStore((s) => s.setIsPlaying);
  const showToast = useEditorStore((s) => s.showToast);

  const [fileName, setFileName] = useState(
    () => project.name.replace(/[^a-z0-9_-]/gi, "_") || "cekcok_export"
  );
  const [quality, setQuality] = useState<"low" | "standard" | "high">("standard");
  const [useRange, setUseRange] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  if (!isOpen) return null;

  const seqDuration = getSequenceDuration(tracks);
  const hasRange = inPoint !== null && outPoint !== null && outPoint > inPoint;
  const startTime = useRange && hasRange ? inPoint! : 0;
  const endTime = useRange && hasRange ? outPoint! : seqDuration;
  const exportDuration = Math.max(0, endTime - startTime);

  const bitrateMap = { low: 3, standard: 6, high: 12 };

  const handleStartExport = async () => {
    if (exportDuration < 0.1) {
      setError("Timeline is empty. Add clips before exporting.");
      return;
    }

    setIsPlaying(false);
    setError(null);
    setIsExporting(true);
    setProgress(0);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const blob = await exportSequenceToVideo({
        tracks,
        project,
        startTime,
        endTime,
        videoBitrateMbps: bitrateMap[quality],
        fileName,
        compositor: sharedCompositor,
        audioEngine: sharedAudioEngine,
        onProgress: (pct) => setProgress(pct),
        signal: controller.signal,
      });

      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${fileName || "export"}.webm`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);

      showToast(`Exported ${fileName || "export"}.webm successfully!`);
      setOpen(false);
    } catch (err) {
      if ((err as Error).message !== "Export cancelled") {
        setError((err as Error).message || "Export failed");
      }
    } finally {
      setIsExporting(false);
      abortRef.current = null;
    }
  };

  const handleCancel = () => {
    if (isExporting) {
      abortRef.current?.abort();
    } else {
      setOpen(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[2px] flex items-center justify-center p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Export Video"
        className="w-full max-w-md bg-[#1a1a20] border border-[#2f2f3a] rounded-lg shadow-2xl overflow-hidden"
      >
        <div className="px-4 py-3 flex items-center justify-between border-b border-[#2a2a33] bg-[#202028]">
          <div className="flex items-center gap-2">
            <Download size={15} className="text-blue-400" />
            <h2 className="text-[13px] font-semibold text-white">Export Video</h2>
          </div>
          <button
            onClick={handleCancel}
            className="text-zinc-400 hover:text-white p-1 rounded hover:bg-[#2c2c36] cursor-pointer"
          >
            <X size={14} />
          </button>
        </div>

        <div className="p-4 space-y-4">
          <div className="space-y-1.5">
            <label className="text-[11px] text-zinc-400 font-medium">File Name</label>
            <div className="flex items-center bg-[#131317] border border-[#2d2d37] rounded px-2.5 py-1.5">
              <input
                type="text"
                value={fileName}
                disabled={isExporting}
                onChange={(e) => setFileName(e.target.value)}
                className="bg-transparent text-zinc-100 text-[12px] outline-none flex-1"
              />
              <span className="text-[11px] text-zinc-500 font-mono">.webm</span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 text-[11px]">
            <div className="bg-[#131317] border border-[#272730] rounded p-2.5">
              <div className="text-zinc-500 mb-0.5">Resolution & FPS</div>
              <div className="text-zinc-200 font-mono">
                {project.width}×{project.height} · {project.fps}fps
              </div>
            </div>
            <div className="bg-[#131317] border border-[#272730] rounded p-2.5">
              <div className="text-zinc-500 mb-0.5">Export Duration</div>
              <div className="text-zinc-200 font-mono">
                {formatTimecode(exportDuration, project.fps)}
              </div>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-[11px] text-zinc-400 font-medium">Quality / Bitrate</label>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: "low", label: "Compact", sub: "3 Mbps" },
                  { id: "standard", label: "Standard", sub: "6 Mbps" },
                  { id: "high", label: "High", sub: "12 Mbps" },
                ] as const
              ).map((q) => (
                <button
                  key={q.id}
                  disabled={isExporting}
                  onClick={() => setQuality(q.id)}
                  className={`p-2 rounded border text-left transition-colors cursor-pointer ${
                    quality === q.id
                      ? "bg-blue-600/15 border-blue-500 text-white"
                      : "bg-[#141418] border-[#2a2a33] text-zinc-400 hover:border-[#3d3d4a]"
                  }`}
                >
                  <div className="text-[11px] font-medium">{q.label}</div>
                  <div className="text-[10px] opacity-70 font-mono">{q.sub}</div>
                </button>
              ))}
            </div>
          </div>

          {hasRange && (
            <label className="flex items-center gap-2 text-[11px] text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={useRange}
                disabled={isExporting}
                onChange={(e) => setUseRange(e.target.checked)}
                className="accent-blue-500"
              />
              <span>
                Export In/Out range only ({formatTimecode(inPoint!, project.fps)} →{" "}
                {formatTimecode(outPoint!, project.fps)})
              </span>
            </label>
          )}

          {isExporting && (
            <div className="space-y-1.5 pt-1">
              <div className="flex justify-between text-[11px]">
                <span className="text-blue-400 flex items-center gap-1.5">
                  <Loader2 size={12} className="animate-spin" />
                  Rendering sequence...
                </span>
                <span className="font-mono text-zinc-300">{Math.round(progress)}%</span>
              </div>
              <div className="h-2 bg-[#121216] rounded-full overflow-hidden border border-[#2a2a33]">
                <div
                  className="h-full bg-gradient-to-r from-blue-600 to-cyan-400 transition-all duration-100"
                  style={{ width: `${progress}%` }}
                />
              </div>
            </div>
          )}

          {error && (
            <div className="text-[11px] text-red-400 bg-red-500/10 border border-red-500/30 rounded px-3 py-2">
              {error}
            </div>
          )}
        </div>

        <div className="px-4 py-3 bg-[#151519] border-t border-[#2a2a33] flex justify-end gap-2">
          <button
            onClick={handleCancel}
            className="px-3 py-1.5 rounded text-[11px] text-zinc-300 hover:bg-[#26262f] cursor-pointer"
          >
            {isExporting ? "Cancel Render" : "Close"}
          </button>
          <button
            onClick={handleStartExport}
            disabled={isExporting || exportDuration < 0.1}
            className="px-4 py-1.5 rounded text-[11px] font-medium bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white cursor-pointer"
          >
            {isExporting ? "Exporting..." : "Start Export"}
          </button>
        </div>
      </div>
    </div>
  );
}
