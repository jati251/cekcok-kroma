import { useEffect, useRef, useState } from "react";
import {
  LayoutTemplate,
  Loader2,
  Pause,
  Play,
  Sparkles,
  Upload,
  Volume2,
  VolumeX,
} from "lucide-react";
import { getSequenceDuration, useEditorStore } from "../../../stores/useEditorStore";
import { sharedAudioEngine } from "../../../engine/audioEngine";
import {
  getLivePlayhead,
  seekLivePlayhead,
  setLiveScrubbing,
  subscribePlayhead,
} from "../../../engine/playbackClock";
import { GpuPreviewStage } from "../../preview/components/GpuPreviewStage";
import {
  ACCEPT_MEDIA_STRING,
  generateDemoAssets,
  importMediaWithNativeDialog,
  ingestFiles,
  isTauriEnv,
} from "../../../engine/mediaLoader";
import { PreviewQuality, TimelineClip } from "../../../types/editor";
import { VIDEO_TEMPLATES } from "../../templates";

const QUALITY_ORDER: PreviewQuality[] = ["auto", "half", "quarter", "full"];
const QUALITY_LABEL: Record<PreviewQuality, string> = {
  auto: "Auto",
  full: "Full",
  half: "1/2",
  quarter: "1/4",
};

function formatSimpleTime(sec: number): string {
  const safe = Number.isFinite(sec) ? Math.max(0, sec) : 0;
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

interface EasyStageProps {
  onOpenTemplates?: () => void;
}

/**
 * Crisp desktop preview stage for Easy Mode:
 * - ResizeObserver-computed exact aspect-ratio framing (never clips on short/narrow viewports)
 * - Zero 60fps React re-renders: playhead readout & progress fill update directly via DOM refs
 * - Shares previewQuality & live scrubbing engine seamlessly with Pro Mode
 */
export function EasyStage({ onOpenTemplates }: EasyStageProps) {
  const project = useEditorStore((s) => s.project);
  const totalDuration = useEditorStore((s) => getSequenceDuration(s.tracks));
  const lowResProxyMode = useEditorStore((s) => s.lowResProxyMode);
  const previewQuality = useEditorStore((s) => s.previewQuality);
  const setPreviewQuality = useEditorStore((s) => s.setPreviewQuality);
  const isPlaying = useEditorStore((s) => s.isPlaying);
  const setIsPlaying = useEditorStore((s) => s.setIsPlaying);
  const setPlayheadPosition = useEditorStore((s) => s.setPlayheadPosition);
  const masterVolume = useEditorStore((s) => s.masterVolume);
  const isMasterMuted = useEditorStore((s) => s.isMasterMuted);
  const toggleMasterMute = useEditorStore((s) => s.toggleMasterMute);
  const updateClipTransform = useEditorStore((s) => s.updateClipTransform);
  const pushHistory = useEditorStore((s) => s.pushHistory);
  const addAssets = useEditorStore((s) => s.addAssets);
  const updateAsset = useEditorStore((s) => s.updateAsset);
  const appendAssetToTimeline = useEditorStore((s) => s.appendAssetToTimeline);
  const applyTemplate = useEditorStore((s) => s.applyTemplate);
  const showToast = useEditorStore((s) => s.showToast);

  const draggableClip = useEditorStore<TimelineClip | null>((s) => {
    if (s.isPlaying || !s.selectedClipId) return null;
    for (const t of s.tracks) {
      if (t.type !== "video" || t.isHidden || t.isLocked) continue;
      const found = t.items.find((c) => c.id === s.selectedClipId);
      if (
        found &&
        s.playheadPosition >= found.start &&
        s.playheadPosition < found.start + found.duration
      ) {
        return found;
      }
    }
    return null;
  });

  const stageWellRef = useRef<HTMLDivElement>(null);
  const currentTimeRef = useRef<HTMLSpanElement>(null);
  const progressFillRef = useRef<HTMLDivElement>(null);
  const progressThumbRef = useRef<HTMLDivElement>(null);
  const scrubTrackRef = useRef<HTMLDivElement>(null);
  const quickImportRef = useRef<HTMLInputElement>(null);
  const dragTransformRef = useRef<{
    clipId: string;
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
    scaleX: number;
    scaleY: number;
  } | null>(null);

  const [stageSize, setStageSize] = useState<{ w: number; h: number }>({ w: 640, h: 360 });
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [isDraggingCanvas, setIsDraggingCanvas] = useState(false);
  const [isLoadingDemo, setIsLoadingDemo] = useState(false);

  const hasClips = totalDuration > 0.01;
  const totalDurRef = useRef(totalDuration);
  totalDurRef.current = totalDuration;

  // Compute exact aspect-fit stage box inside available well via ResizeObserver
  useEffect(() => {
    const el = stageWellRef.current;
    if (!el) return;

    const computeSize = () => {
      const padX = 28;
      const padY = 16;
      const availW = Math.max(160, el.clientWidth - padX);
      const availH = Math.max(120, el.clientHeight - padY);
      const aspect = Math.max(0.1, project.width / Math.max(1, project.height));

      let w = availW;
      let h = w / aspect;
      if (h > availH) {
        h = availH;
        w = h * aspect;
      }
      setStageSize({ w: Math.round(w), h: Math.round(h) });
    };

    computeSize();
    const ro = new ResizeObserver(computeSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, [project.width, project.height]);

  const paintScrubUI = (pos: number) => {
    const dur = Math.max(0.01, totalDurRef.current);
    const ratio = Math.max(0, Math.min(1, pos / dur));
    if (currentTimeRef.current) {
      currentTimeRef.current.textContent = formatSimpleTime(pos);
    }
    if (progressFillRef.current) {
      progressFillRef.current.style.transform = `scaleX(${ratio})`;
    }
    if (progressThumbRef.current) {
      progressThumbRef.current.style.left = `${ratio * 100}%`;
    }
    if (scrubTrackRef.current) {
      scrubTrackRef.current.setAttribute("aria-valuenow", String(Math.round(pos)));
    }
  };

  useEffect(() => {
    sharedAudioEngine.setMasterVolume(masterVolume);
    sharedAudioEngine.setMasterMute(isMasterMuted);
  }, [masterVolume, isMasterMuted]);

  useEffect(() => {
    paintScrubUI(getLivePlayhead());
    let lastPaint = 0;
    return subscribePlayhead((pos, playing) => {
      const now = performance.now();
      if (playing && now - lastPaint < 50) return;
      lastPaint = now;
      paintScrubUI(pos);
    });
  }, [totalDuration]);

  const computeTimeFromClientX = (clientX: number): number => {
    const trackEl = scrubTrackRef.current;
    if (!trackEl || totalDurRef.current <= 0) return 0;
    const rect = trackEl.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    return ratio * totalDurRef.current;
  };

  useEffect(() => {
    if (!isScrubbing) return;
    setLiveScrubbing(true);
    let lastPos = getLivePlayhead();

    const onMove = (e: PointerEvent) => {
      lastPos = computeTimeFromClientX(e.clientX);
      seekLivePlayhead(lastPos, false);
    };
    const onStop = () => {
      setLiveScrubbing(false);
      setIsScrubbing(false);
      setPlayheadPosition(lastPos);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onStop);
    window.addEventListener("pointercancel", onStop);
    window.addEventListener("blur", onStop);
    return () => {
      setLiveScrubbing(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onStop);
      window.removeEventListener("pointercancel", onStop);
      window.removeEventListener("blur", onStop);
    };
  }, [isScrubbing, setPlayheadPosition]);

  const handleTogglePlay = () => {
    if (!isPlaying && !hasClips) {
      showToast("Add media or choose a template first");
      return;
    }
    sharedAudioEngine.resume();
    const pos = getLivePlayhead();
    if (!isPlaying && hasClips && pos >= totalDuration - 0.05) {
      setPlayheadPosition(0);
    }
    setIsPlaying(!isPlaying);
  };

  const handleQuickImportTrigger = async () => {
    if (isTauriEnv()) {
      const loaded = await importMediaWithNativeDialog(
        (id, patch) => updateAsset(id, patch),
        (msg) => msg && showToast(msg),
        lowResProxyMode
      );
      if (loaded && loaded.length > 0) {
        addAssets(loaded);
        for (const asset of loaded) appendAssetToTimeline(asset);
        showToast(`Added ${loaded.length} clip${loaded.length > 1 ? "s" : ""}`);
      }
      return;
    }
    quickImportRef.current?.click();
  };

  const handleBrowserImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files?.length) return;
    const loaded = await ingestFiles(e.target.files, (id, patch) => updateAsset(id, patch));
    if (loaded.length > 0) {
      addAssets(loaded);
      for (const asset of loaded) appendAssetToTimeline(asset);
      showToast(`Added ${loaded.length} clip${loaded.length > 1 ? "s" : ""}`);
    } else {
      showToast("Unsupported file format");
    }
    e.target.value = "";
  };

  const handleQuickDemo = async () => {
    if (isLoadingDemo) return;
    setIsLoadingDemo(true);
    try {
      const demo = await generateDemoAssets((id, patch) => updateAsset(id, patch));
      if (demo.length > 0) {
        addAssets(demo);
        for (const asset of demo) {
          if (asset.kind === "video") appendAssetToTimeline(asset);
        }
        showToast("Demo scenes ready — press Space to play");
      }
    } finally {
      setIsLoadingDemo(false);
    }
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !draggableClip) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    pushHistory();
    setIsDraggingCanvas(true);
    dragTransformRef.current = {
      clipId: draggableClip.id,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origX: draggableClip.transform.x,
      origY: draggableClip.transform.y,
      scaleX: project.width / rect.width,
      scaleY: project.height / rect.height,
    };
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragTransformRef.current;
    if (!d) return;
    const dx = Math.round((e.clientX - d.startClientX) * d.scaleX);
    const dy = Math.round((e.clientY - d.startClientY) * d.scaleY);
    const nextX = Math.abs(d.origX + dx) < 12 ? 0 : d.origX + dx;
    const nextY = Math.abs(d.origY + dy) < 12 ? 0 : d.origY + dy;
    updateClipTransform(d.clipId, { x: nextX, y: nextY });
  };

  const handleCanvasPointerUp = () => {
    if (!dragTransformRef.current) return;
    dragTransformRef.current = null;
    setIsDraggingCanvas(false);
  };

  const handleCycleQuality = () => {
    const idx = QUALITY_ORDER.indexOf(previewQuality);
    const next = QUALITY_ORDER[(idx + 1) % QUALITY_ORDER.length];
    setPreviewQuality(next);
    showToast(`Preview quality: ${QUALITY_LABEL[next]}`);
  };

  return (
    <section className="flex-1 min-h-0 flex flex-col bg-[var(--background)] overflow-hidden">
      {/* Matte Studio Video Canvas Well */}
      <div
        ref={stageWellRef}
        className="flex-1 w-full min-h-0 flex items-center justify-center relative kroma-stage-bg overflow-hidden"
      >
        <div
          className={`relative flex items-center justify-center rounded-[4px] border bg-black shadow-[0_10px_32px_rgba(0,0,0,0.6)] overflow-hidden transition-colors ${
            isDraggingCanvas
              ? "border-[var(--accent)] ring-1 ring-[var(--accent)]"
              : "border-white/[0.1]"
          }`}
          style={{
            width: `${stageSize.w}px`,
            height: `${stageSize.h}px`,
          }}
        >
          <GpuPreviewStage
            quality={previewQuality}
            respectLoopAndInOut={false}
            onPointerDown={handleCanvasPointerDown}
            onPointerMove={handleCanvasPointerMove}
            onPointerUp={handleCanvasPointerUp}
            onPointerCancel={handleCanvasPointerUp}
            onDoubleClick={() => {
              if (!draggableClip) return;
              updateClipTransform(draggableClip.id, { x: 0, y: 0 }, true);
              showToast("Centered on canvas");
            }}
            className={draggableClip ? "cursor-move" : "cursor-default"}
          />

          {/* Clean Desktop Empty State */}
          {!hasClips && (
            <div className="absolute inset-0 flex flex-col items-center justify-center p-5 bg-[#0a0b0e]/92">
              <div className="max-w-[260px] w-full text-center space-y-3">
                <div className="space-y-1">
                  <div className="text-[13px] font-semibold tracking-tight text-zinc-100">
                    Start a quick edit
                  </div>
                  <p className="text-[10.5px] text-zinc-400">
                    Import videos or photos, or load a starter template
                  </p>
                </div>

                <div className="flex flex-col gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleQuickImportTrigger()}
                    className="h-[30px] px-4 rounded-[5px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <Upload size={12} aria-hidden="true" />
                    <span>Add Video / Photos</span>
                  </button>

                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        if (onOpenTemplates) {
                          onOpenTemplates();
                        } else {
                          applyTemplate(VIDEO_TEMPLATES[0], "fresh");
                          showToast("Loaded template");
                        }
                      }}
                      className="h-[26px] px-2.5 rounded-[5px] bg-[var(--panel-elevated)] hover:bg-white/[0.1] border border-[var(--panel-border)] text-zinc-200 text-[10.5px] font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <LayoutTemplate size={11} className="text-[var(--accent-hover)]" aria-hidden="true" />
                      <span>Templates</span>
                    </button>

                    <button
                      type="button"
                      disabled={isLoadingDemo}
                      onClick={() => void handleQuickDemo()}
                      className="h-[26px] px-2.5 rounded-[5px] bg-[var(--panel-elevated)] hover:bg-white/[0.1] border border-[var(--panel-border)] text-zinc-200 text-[10.5px] font-medium flex items-center justify-center gap-1.5 disabled:opacity-50 transition-colors cursor-pointer"
                    >
                      {isLoadingDemo ? (
                        <Loader2 size={11} className="animate-spin text-[var(--accent-hover)]" />
                      ) : (
                        <Sparkles size={11} className="text-amber-400" />
                      )}
                      <span>Demo Clips</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        <input
          ref={quickImportRef}
          type="file"
          multiple
          accept={ACCEPT_MEDIA_STRING}
          className="hidden"
          onChange={handleBrowserImport}
        />
      </div>

      {/* Compact Desktop Transport & Scrub Bar */}
      <div className="h-[38px] px-3 bg-[var(--panel-header)] border-t border-[var(--panel-border)] flex items-center justify-center shrink-0">
        <div className="w-full max-w-[720px] flex items-center gap-2.5">
          <button
            type="button"
            aria-label={isPlaying ? "Pause" : "Play"}
            onClick={handleTogglePlay}
            className={`w-7 h-7 rounded-[5px] flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
              isPlaying
                ? "bg-[var(--accent)] text-white"
                : "bg-[var(--panel-elevated)] hover:bg-white/[0.14] border border-[var(--panel-border-strong)] text-zinc-100"
            }`}
          >
            {isPlaying ? (
              <Pause size={13} aria-hidden="true" />
            ) : (
              <Play size={13} className="ml-0.5" aria-hidden="true" />
            )}
          </button>

          <span
            ref={currentTimeRef}
            className="font-mono tabular-nums text-[10.5px] font-semibold text-zinc-200 w-9 text-right shrink-0"
          >
            0:00
          </span>

          {/* Smooth Progress Scrub Track */}
          <div
            ref={scrubTrackRef}
            role="slider"
            aria-label="Video playback progress"
            aria-valuemin={0}
            aria-valuemax={Math.round(totalDuration)}
            aria-valuenow={0}
            tabIndex={0}
            onPointerDown={(e) => {
              if (!hasClips) return;
              if (isPlaying) setIsPlaying(false);
              const t = computeTimeFromClientX(e.clientX);
              seekLivePlayhead(t, false);
              setIsScrubbing(true);
            }}
            onKeyDown={(e) => {
              if (!hasClips) return;
              const step = e.shiftKey ? 1 : 0.25;
              if (e.key === "ArrowRight") {
                e.preventDefault();
                setPlayheadPosition(Math.min(totalDuration, getLivePlayhead() + step));
              } else if (e.key === "ArrowLeft") {
                e.preventDefault();
                setPlayheadPosition(Math.max(0, getLivePlayhead() - step));
              }
            }}
            className="flex-1 h-5 flex items-center cursor-pointer group relative"
          >
            <div className="w-full h-[3px] rounded-full bg-white/[0.14] relative overflow-hidden">
              <div
                ref={progressFillRef}
                className="absolute inset-0 bg-[var(--accent)] origin-left will-change-transform"
                style={{ transform: "scaleX(0)" }}
              />
            </div>
            <div
              ref={progressThumbRef}
              className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-2.5 h-2.5 rounded-full bg-white border border-[var(--accent)] shadow pointer-events-none transition-transform group-hover:scale-125"
              style={{ left: "0%" }}
            />
          </div>

          <span className="font-mono tabular-nums text-[10.5px] text-zinc-500 w-9 shrink-0">
            {formatSimpleTime(totalDuration)}
          </span>

          <button
            type="button"
            onClick={toggleMasterMute}
            aria-label={isMasterMuted ? "Unmute" : "Mute"}
            className="w-6 h-6 rounded-[4px] flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/[0.08] shrink-0 cursor-pointer transition-colors"
          >
            {isMasterMuted || masterVolume === 0 ? (
              <VolumeX size={13} className="text-rose-400" aria-hidden="true" />
            ) : (
              <Volume2 size={13} aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            aria-label="Cycle preview quality"
            onClick={handleCycleQuality}
            title="Preview quality (Auto / 1/2 / 1/4 / Full)"
            className="hidden sm:inline-flex items-center justify-center px-2 h-[22px] rounded-[4px] bg-[var(--panel-input)] hover:bg-white/[0.08] border border-[var(--panel-border)] font-mono text-[9.5px] text-zinc-300 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            {QUALITY_LABEL[previewQuality]}
          </button>
        </div>
      </div>
    </section>
  );
}
