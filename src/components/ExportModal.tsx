import { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  Cpu,
  Download,
  FolderOpen,
  Loader2,
  RotateCcw,
  X,
} from "lucide-react";
import { getSequenceDuration, useEditorStore } from "../stores/useEditorStore";
import {
  computeResolutionDimensions,
  estimateExportSizeBytes,
  EXPORT_FORMATS,
  ExportFormatId,
  ExportResult,
  exportSequenceToVideo,
  getExportFormatSpec,
  isFormatSupportedInCurrentEnv,
  revealExportedFile,
} from "../engine/exporter";
import { isTauriEnv } from "../engine/mediaLoader";
import { sharedCompositor } from "../engine/compositor";
import { sharedAudioEngine } from "../engine/audioEngine";
import { formatTimecode } from "../utils/timecode";

type ResolutionPreset = "project" | "2160" | "1080" | "720" | "480";
type FpsPreset = "project" | "24" | "30" | "60";
type QualityPreset = "compact" | "standard" | "high" | "master";

const BITRATE_MBPS: Record<QualityPreset, number> = {
  compact: 3,
  standard: 8,
  high: 16,
  master: 28,
};

function formatFileSize(bytes: number): string {
  if (bytes <= 0) return "0 B";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatDurationShort(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0s";
  const rounded = Math.round(sec);
  if (rounded < 60) return `${rounded}s`;
  const m = Math.floor(rounded / 60);
  const s = rounded % 60;
  return `${m}m ${s.toString().padStart(2, "0")}s`;
}

export function ExportModal() {
  const isOpen = useEditorStore((s) => s.isExportOpen);
  const projectName = useEditorStore((s) => s.project.name);

  if (!isOpen) return null;

  return <ExportModalDialog key={projectName} />;
}

function ExportModalDialog() {
  const setOpen = useEditorStore((s) => s.setExportOpen);
  const project = useEditorStore((s) => s.project);
  const tracks = useEditorStore((s) => s.tracks);
  const assets = useEditorStore((s) => s.assets);
  const inPoint = useEditorStore((s) => s.inPoint);
  const outPoint = useEditorStore((s) => s.outPoint);
  const setIsPlaying = useEditorStore((s) => s.setIsPlaying);
  const showToast = useEditorStore((s) => s.showToast);

  const [fileName, setFileName] = useState(
    () => project.name.replace(/[^a-z0-9_-]/gi, "_") || "cekcok_export"
  );
  const [format, setFormat] = useState<ExportFormatId>(() =>
    isFormatSupportedInCurrentEnv(getExportFormatSpec("mp4-h264"))
      ? "mp4-h264"
      : "webm-vp9"
  );
  const [resPreset, setResPreset] = useState<ResolutionPreset>("project");
  const [fpsPreset, setFpsPreset] = useState<FpsPreset>("project");
  const [quality, setQuality] = useState<QualityPreset>("standard");
  const [useRange, setUseRange] = useState(false);

  const [isExporting, setIsExporting] = useState(false);
  const [progress, setProgress] = useState(0);
  const [phase, setPhase] = useState("Preparing render...");
  const [elapsedSec, setElapsedSec] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [completedResult, setCompletedResult] = useState<ExportResult | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const exportStartedAtRef = useRef<number>(0);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !isExporting) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isExporting, setOpen]);

  const activeSpec = getExportFormatSpec(format);
  const isAudioOnly = activeSpec.category === "audio";
  const isBitrateEditable =
    activeSpec.category === "video" && format !== "mov-prores";

  const targetDims = computeResolutionDimensions(
    project.width,
    project.height,
    resPreset === "project" ? null : Number(resPreset)
  );
  const targetFps = fpsPreset === "project" ? project.fps : Number(fpsPreset);
  const targetBitrateMbps = BITRATE_MBPS[quality];

  const seqDuration = getSequenceDuration(tracks);
  const hasRange = inPoint !== null && outPoint !== null && outPoint > inPoint;
  const startTime = useRange && hasRange ? inPoint : 0;
  const endTime = useRange && hasRange ? outPoint : seqDuration;
  const exportDuration = Math.max(0, endTime - startTime);

  const estimatedBytes = estimateExportSizeBytes({
    format,
    durationSec: exportDuration,
    videoBitrateMbps: targetBitrateMbps,
    width: targetDims.width,
    height: targetDims.height,
    fps: targetFps,
  });

  const etaSec =
    isExporting && progress > 3 && progress < 99.5 && elapsedSec > 0.4
      ? (elapsedSec / progress) * (100 - progress)
      : null;

  const videoFormats = EXPORT_FORMATS.filter((f) => f.category === "video");
  const animFormats = EXPORT_FORMATS.filter((f) => f.category === "animation");
  const audioFormats = EXPORT_FORMATS.filter((f) => f.category === "audio");

  const handleStartExport = async () => {
    if (exportDuration < 0.1) {
      setError("Timeline is empty. Add clips or load a template before exporting.");
      return;
    }

    const sanitizedName =
      fileName
        .trim()
        .replace(/[<>:"/\\|?*\x00-\x1f]+/g, "_")
        .replace(/^_+|_+$/g, "") || "cekcok_export";

    const hasVisibleVideo = tracks.some(
      (t) => t.type === "video" && !t.isHidden && t.items.length > 0
    );
    const hasAudibleAudio = tracks.some(
      (t) => t.type === "audio" && !t.isMuted && t.items.length > 0
    );
    if (!isAudioOnly && !hasVisibleVideo && !hasAudibleAudio) {
      setError(
        "All tracks are hidden or muted. Unhide or unmute a track before exporting."
      );
      return;
    }

    setIsPlaying(false);
    setError(null);
    setCompletedResult(null);
    setIsExporting(true);
    setProgress(0);
    setElapsedSec(0);
    setPhase("Preparing render...");
    exportStartedAtRef.current = performance.now();

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const result = await exportSequenceToVideo({
        tracks,
        assets,
        project,
        startTime,
        endTime,
        width: targetDims.width,
        height: targetDims.height,
        fps: targetFps,
        videoBitrateMbps: targetBitrateMbps,
        format,
        fileName: sanitizedName,
        compositor: sharedCompositor,
        audioEngine: sharedAudioEngine,
        onProgress: (pct, nextPhase) => {
          setProgress(pct);
          setPhase(nextPhase);
          setElapsedSec((performance.now() - exportStartedAtRef.current) / 1000);
        },
        signal: controller.signal,
      });

      setCompletedResult(result);
      showToast(`Exported ${result.fileName} (${formatFileSize(result.fileSize)})`);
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

  const handleRevealInFolder = async () => {
    if (!completedResult?.savedPath) return;
    try {
      await revealExportedFile(completedResult.savedPath);
    } catch {
      showToast("Could not open containing folder");
    }
  };

  const inTauri = isTauriEnv();

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={() => !isExporting && setOpen(false)}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Export Media"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[460px] bg-[var(--panel-bg)] border border-[var(--panel-border-strong)] rounded-lg shadow-2xl overflow-hidden text-[var(--foreground)]"
      >
        {/* Header */}
        <div className="px-3.5 h-10 flex items-center justify-between border-b border-[var(--panel-border)] bg-[var(--panel-header)]">
          <div className="flex items-center gap-2">
            <span className="w-5 h-5 rounded-[5px] bg-[var(--accent-soft)] flex items-center justify-center text-[var(--accent-hover)]">
              <Download size={12} aria-hidden="true" />
            </span>
            <h2 className="text-[12px] font-semibold tracking-tight text-white">
              Export Media
            </h2>
            <span className="px-1.5 py-0.5 rounded-[4px] bg-white/[0.06] border border-[var(--panel-border)] text-[9px] font-mono text-[var(--muted)] flex items-center gap-1">
              <Cpu size={9} aria-hidden="true" />
              {inTauri ? "Native FFmpeg" : "Browser"}
            </span>
          </div>
          <button
            type="button"
            aria-label="Close export dialog"
            onClick={handleCancel}
            className="text-zinc-400 hover:text-white p-1 rounded-[5px] hover:bg-white/10 cursor-pointer transition-colors"
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        {completedResult ? (
          <div className="p-4 space-y-3.5">
            <div className="flex items-start gap-3 p-3 rounded-md bg-emerald-500/10 border border-emerald-500/25">
              <CheckCircle2
                size={18}
                className="text-emerald-400 shrink-0 mt-0.5"
                aria-hidden="true"
              />
              <div className="min-w-0 flex-1 space-y-1">
                <div className="text-[12px] font-semibold text-white">
                  Export Complete
                </div>
                <div className="text-[11px] text-zinc-200 font-mono truncate">
                  {completedResult.fileName}
                </div>
                <div className="flex flex-wrap items-center gap-2 text-[10px] text-zinc-400 font-mono tabular-nums pt-0.5">
                  <span>{formatFileSize(completedResult.fileSize)}</span>
                  <span>·</span>
                  <span>
                    {formatDurationShort(completedResult.elapsedMs / 1000)} render
                  </span>
                  <span>·</span>
                  <span>
                    {completedResult.engine === "native-ffmpeg"
                      ? "FFmpeg"
                      : "Canvas"}
                  </span>
                </div>
                {completedResult.savedPath && (
                  <div className="text-[10px] text-zinc-500 truncate pt-0.5">
                    {completedResult.savedPath}
                  </div>
                )}
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setCompletedResult(null);
                  setProgress(0);
                }}
                className="px-2.5 h-7 rounded-[5px] text-[11px] text-zinc-300 bg-[var(--panel-elevated)] hover:bg-white/10 border border-[var(--panel-border)] flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <RotateCcw size={11} aria-hidden="true" />
                Export Another
              </button>

              <div className="flex items-center gap-2">
                {inTauri && completedResult.savedPath && (
                  <button
                    type="button"
                    onClick={handleRevealInFolder}
                    className="px-3 h-7 rounded-[5px] text-[11px] font-medium text-zinc-100 bg-[var(--panel-elevated)] hover:bg-white/15 border border-[var(--panel-border-strong)] flex items-center gap-1.5 cursor-pointer transition-colors"
                  >
                    <FolderOpen size={11} aria-hidden="true" />
                    Reveal in Folder
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="px-3.5 h-7 rounded-[5px] text-[11px] font-semibold bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white cursor-pointer transition-colors"
                >
                  Done
                </button>
              </div>
            </div>
          </div>
        ) : (
          <>
            <div className="p-3.5 space-y-3">
              {/* File Name */}
              <div className="space-y-1">
                <label className="text-[10px] uppercase tracking-wider text-[var(--muted)] font-semibold">
                  Output File
                </label>
                <div className="flex items-center bg-[var(--panel-input)] border border-[var(--panel-border)] focus-within:border-[var(--accent)] rounded-[5px] px-2.5 h-7">
                  <input
                    type="text"
                    aria-label="Export file name"
                    value={fileName}
                    disabled={isExporting}
                    onChange={(e) => setFileName(e.target.value)}
                    className="bg-transparent text-zinc-100 text-[11px] outline-none flex-1 min-w-0"
                  />
                  <span className="text-[10px] text-zinc-500 font-mono pl-1.5">
                    .{activeSpec.extension}
                  </span>
                </div>
              </div>

              {/* Format */}
              <div className="space-y-1">
                <label className="text-[10px] uppercase tracking-wider text-[var(--muted)] font-semibold">
                  Format &amp; Codec
                </label>
                <select
                  aria-label="Export format"
                  value={format}
                  disabled={isExporting}
                  onChange={(e) => setFormat(e.target.value as ExportFormatId)}
                  className="w-full h-7 px-2 rounded-[5px] bg-[var(--panel-input)] border border-[var(--panel-border)] focus:border-[var(--accent)] text-[11px] text-zinc-100 outline-none cursor-pointer"
                >
                  <optgroup label="Video">
                    {videoFormats.map((spec) => {
                      const supported = isFormatSupportedInCurrentEnv(spec);
                      return (
                        <option key={spec.id} value={spec.id} disabled={!supported}>
                          {spec.label}
                          {!supported ? " (Desktop App)" : ""}
                        </option>
                      );
                    })}
                  </optgroup>
                  <optgroup label="Animation">
                    {animFormats.map((spec) => {
                      const supported = isFormatSupportedInCurrentEnv(spec);
                      return (
                        <option key={spec.id} value={spec.id} disabled={!supported}>
                          {spec.label}
                          {!supported ? " (Desktop App)" : ""}
                        </option>
                      );
                    })}
                  </optgroup>
                  <optgroup label="Audio Only">
                    {audioFormats.map((spec) => {
                      const supported = isFormatSupportedInCurrentEnv(spec);
                      return (
                        <option key={spec.id} value={spec.id} disabled={!supported}>
                          {spec.label}
                          {!supported ? " (Desktop App)" : ""}
                        </option>
                      );
                    })}
                  </optgroup>
                </select>
                <p className="text-[10px] text-zinc-500">{activeSpec.description}</p>
              </div>

              {/* Resolution & FPS */}
              {!isAudioOnly && (
                <div className="grid grid-cols-2 gap-2.5">
                  <div className="space-y-1">
                    <label className="text-[10px] uppercase tracking-wider text-[var(--muted)] font-semibold">
                      Resolution
                    </label>
                    <select
                      aria-label="Export resolution"
                      value={resPreset}
                      disabled={isExporting}
                      onChange={(e) =>
                        setResPreset(e.target.value as ResolutionPreset)
                      }
                      className="w-full h-7 px-2 rounded-[5px] bg-[var(--panel-input)] border border-[var(--panel-border)] focus:border-[var(--accent)] text-[11px] text-zinc-100 outline-none cursor-pointer"
                    >
                      <option value="project">
                        Match Project ({project.width}×{project.height})
                      </option>
                      <option value="2160">4K UHD (2160p)</option>
                      <option value="1080">Full HD (1080p)</option>
                      <option value="720">HD (720p)</option>
                      <option value="480">SD (480p)</option>
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] uppercase tracking-wider text-[var(--muted)] font-semibold">
                      Frame Rate
                    </label>
                    <select
                      aria-label="Export frame rate"
                      value={fpsPreset}
                      disabled={isExporting}
                      onChange={(e) => setFpsPreset(e.target.value as FpsPreset)}
                      className="w-full h-7 px-2 rounded-[5px] bg-[var(--panel-input)] border border-[var(--panel-border)] focus:border-[var(--accent)] text-[11px] text-zinc-100 outline-none cursor-pointer"
                    >
                      <option value="project">Match ({project.fps} fps)</option>
                      <option value="24">24 fps (Cinema)</option>
                      <option value="30">30 fps (Standard)</option>
                      <option value="60">60 fps (Smooth)</option>
                    </select>
                  </div>
                </div>
              )}

              {/* Quality / Bitrate */}
              {isBitrateEditable && (
                <div className="space-y-1">
                  <label className="text-[10px] uppercase tracking-wider text-[var(--muted)] font-semibold">
                    Quality / Bitrate
                  </label>
                  <div className="grid grid-cols-4 gap-1.5">
                    {(
                      [
                        { id: "compact", label: "Compact", sub: "3 Mbps" },
                        { id: "standard", label: "Standard", sub: "8 Mbps" },
                        { id: "high", label: "High", sub: "16 Mbps" },
                        { id: "master", label: "Master", sub: "28 Mbps" },
                      ] as const
                    ).map((q) => (
                      <button
                        key={q.id}
                        type="button"
                        disabled={isExporting}
                        onClick={() => setQuality(q.id)}
                        className={`px-2 py-1.5 rounded-[5px] border text-left transition-colors cursor-pointer ${
                          quality === q.id
                            ? "bg-[var(--accent-soft)] border-[var(--accent)] text-white"
                            : "bg-[var(--panel-input)] border-[var(--panel-border)] text-zinc-400 hover:border-[var(--panel-border-strong)] hover:text-zinc-200"
                        }`}
                      >
                        <div className="text-[10px] font-semibold leading-tight">
                          {q.label}
                        </div>
                        <div className="text-[9px] opacity-75 font-mono tabular-nums mt-0.5">
                          {q.sub}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Output Summary Strip */}
              <div className="grid grid-cols-3 gap-2 pt-0.5">
                <div className="bg-[var(--panel-input)] border border-[var(--panel-border)] rounded-[5px] px-2.5 py-1.5">
                  <div className="text-[9px] uppercase tracking-wider text-zinc-500">
                    {isAudioOnly ? "Audio" : "Output"}
                  </div>
                  <div className="text-[11px] text-zinc-100 font-mono tabular-nums font-medium mt-0.5 truncate">
                    {isAudioOnly
                      ? "48 kHz Stereo"
                      : `${targetDims.width}×${targetDims.height}`}
                  </div>
                </div>
                <div className="bg-[var(--panel-input)] border border-[var(--panel-border)] rounded-[5px] px-2.5 py-1.5">
                  <div className="text-[9px] uppercase tracking-wider text-zinc-500">
                    Duration
                  </div>
                  <div className="text-[11px] text-zinc-100 font-mono tabular-nums font-medium mt-0.5">
                    {formatTimecode(exportDuration, targetFps)}
                  </div>
                </div>
                <div className="bg-[var(--panel-input)] border border-[var(--panel-border)] rounded-[5px] px-2.5 py-1.5">
                  <div className="text-[9px] uppercase tracking-wider text-zinc-500">
                    Est. Size
                  </div>
                  <div className="text-[11px] text-zinc-100 font-mono tabular-nums font-medium mt-0.5">
                    ~{formatFileSize(estimatedBytes)}
                  </div>
                </div>
              </div>

              {/* Optional In/Out Range */}
              {hasRange && (
                <label className="flex items-center gap-2 text-[11px] text-zinc-300 cursor-pointer pt-0.5">
                  <input
                    type="checkbox"
                    checked={useRange}
                    disabled={isExporting}
                    onChange={(e) => setUseRange(e.target.checked)}
                    className="accent-[var(--accent)]"
                  />
                  <span>
                    Export In/Out range only ({formatTimecode(inPoint, project.fps)}{" "}
                    → {formatTimecode(outPoint, project.fps)})
                  </span>
                </label>
              )}

              {/* Live Progress + ETA */}
              {isExporting && (
                <div className="space-y-1.5 pt-1 p-2.5 rounded-[5px] bg-[var(--panel-input)] border border-[var(--panel-border)]">
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="text-[var(--accent-hover)] flex items-center gap-1.5 truncate">
                      <Loader2 size={12} className="animate-spin shrink-0" />
                      <span className="truncate">{phase}</span>
                    </span>
                    <span className="font-mono tabular-nums text-zinc-200 shrink-0">
                      {Math.round(progress)}%
                    </span>
                  </div>
                  <div className="h-1.5 bg-black/50 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-[var(--accent)] transition-all duration-150"
                      style={{ width: `${Math.min(100, Math.max(0, progress))}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-zinc-500">
                    <span>Elapsed: {formatDurationShort(elapsedSec)}</span>
                    <span>
                      {etaSec !== null
                        ? `ETA: ~${formatDurationShort(etaSec)}`
                        : "Calculating ETA..."}
                    </span>
                  </div>
                </div>
              )}

              {/* Error */}
              {error && (
                <div className="text-[11px] text-red-300 bg-red-500/10 border border-red-500/30 rounded-[5px] px-2.5 py-2 whitespace-pre-wrap break-words max-h-28 overflow-y-auto font-mono">
                  {error}
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="px-3.5 h-11 bg-[var(--panel-header)] border-t border-[var(--panel-border)] flex items-center justify-between gap-2">
              <div className="text-[10px] text-zinc-500 font-mono">
                {!isAudioOnly && `${targetFps} fps · ${activeSpec.shortLabel}`}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleCancel}
                  className="px-3 h-7 rounded-[5px] text-[11px] text-zinc-300 hover:bg-white/10 border border-transparent hover:border-[var(--panel-border)] cursor-pointer transition-colors"
                >
                  {isExporting ? "Cancel Render" : "Close"}
                </button>
                <button
                  type="button"
                  onClick={handleStartExport}
                  disabled={isExporting || exportDuration < 0.1}
                  className="px-3.5 h-7 rounded-[5px] text-[11px] font-semibold bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-40 text-white cursor-pointer transition-colors"
                >
                  {isExporting ? "Exporting..." : "Start Export"}
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
