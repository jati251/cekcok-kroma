import { useEffect, useRef, useState } from "react";
import {
  Camera,
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Pause,
  Play,
  Repeat,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from "lucide-react";
import { getSequenceDuration, useEditorStore } from "../../../stores/useEditorStore";
import { sharedCompositor } from "../../../engine/compositor";
import { sharedAudioEngine } from "../../../engine/audioEngine";
import { formatTimecode } from "../../../utils/timecode";
import { ZoomMode } from "../../../types/editor";
import { KromaTooltip } from "../../../components/KromaTooltip";

export function ProgramMonitor() {
  const tracks = useEditorStore((s) => s.tracks);
  const project = useEditorStore((s) => s.project);
  const playheadPosition = useEditorStore((s) => s.playheadPosition);
  const setPlayheadPosition = useEditorStore((s) => s.setPlayheadPosition);
  const isPlaying = useEditorStore((s) => s.isPlaying);
  const setIsPlaying = useEditorStore((s) => s.setIsPlaying);
  const isLooping = useEditorStore((s) => s.isLooping);
  const toggleLooping = useEditorStore((s) => s.toggleLooping);
  const stepFrame = useEditorStore((s) => s.stepFrame);
  const inPoint = useEditorStore((s) => s.inPoint);
  const outPoint = useEditorStore((s) => s.outPoint);
  const setInPoint = useEditorStore((s) => s.setInPoint);
  const setOutPoint = useEditorStore((s) => s.setOutPoint);
  const masterVolume = useEditorStore((s) => s.masterVolume);
  const setMasterVolume = useEditorStore((s) => s.setMasterVolume);
  const isMasterMuted = useEditorStore((s) => s.isMasterMuted);
  const toggleMasterMute = useEditorStore((s) => s.toggleMasterMute);
  const showToast = useEditorStore((s) => s.showToast);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [zoomMode, setZoomMode] = useState<ZoomMode>("fit");
  const [showSafeMargins, setShowSafeMargins] = useState(false);
  const [snapshotFlash, setSnapshotFlash] = useState(false);
  const [meter, setMeter] = useState({ left: 0, right: 0 });

  const totalDuration = getSequenceDuration(tracks);
  const hasClips = totalDuration > 0;

  useEffect(() => {
    sharedAudioEngine.setMasterVolume(masterVolume);
    sharedAudioEngine.setMasterMute(isMasterMuted);
  }, [masterVolume, isMasterMuted]);

  useEffect(() => {
    sharedCompositor.setOnFrameReady(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const st = useEditorStore.getState();
      sharedCompositor.syncAndRender(
        canvas,
        st.tracks,
        st.project,
        st.playheadPosition,
        st.isPlaying
      );
    });
    return () => sharedCompositor.setOnFrameReady(null);
  }, []);

  useEffect(() => {
    if (isPlaying) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    sharedCompositor.syncAndRender(canvas, tracks, project, playheadPosition, false);
    sharedAudioEngine.sync(tracks, playheadPosition, false, true);
    setMeter({ left: 0, right: 0 });
  }, [tracks, project, playheadPosition, isPlaying]);

  useEffect(() => {
    if (!isPlaying) {
      sharedCompositor.pauseAll();
      sharedAudioEngine.pauseAll();
      return;
    }

    sharedAudioEngine.resume();
    let rafId = 0;
    let lastNow = performance.now();
    let currentPos = useEditorStore.getState().playheadPosition;

    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - lastNow) / 1000);
      lastNow = now;

      const st = useEditorStore.getState();
      const seqEnd = Math.max(0.1, getSequenceDuration(st.tracks));
      const loopStart = st.inPoint ?? 0;
      const loopEnd =
        st.outPoint !== null && st.outPoint > loopStart ? st.outPoint : seqEnd;

      currentPos += dt;
      if (currentPos >= loopEnd) {
        if (st.isLooping) {
          currentPos = loopStart;
          sharedAudioEngine.sync(st.tracks, currentPos, true, true);
        } else {
          currentPos = loopEnd;
          st.setPlayheadPosition(currentPos);
          st.setIsPlaying(false);
          return;
        }
      }

      st.setPlayheadPosition(currentPos);

      const canvas = canvasRef.current;
      if (canvas) {
        sharedCompositor.syncAndRender(canvas, st.tracks, st.project, currentPos, true);
      }
      sharedAudioEngine.sync(st.tracks, currentPos, true, false);
      setMeter(sharedAudioEngine.getMeterLevels());

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying]);

  const handleTogglePlay = () => {
    sharedAudioEngine.resume();
    if (!isPlaying && hasClips && playheadPosition >= totalDuration - 0.05) {
      setPlayheadPosition(inPoint ?? 0);
    }
    setIsPlaying(!isPlaying);
  };

  const handleSnapshot = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      const url = canvas.toDataURL("image/png");
      const a = document.createElement("a");
      a.href = url;
      a.download = `frame_${formatTimecode(playheadPosition, project.fps).replace(/:/g, "-")}.png`;
      a.click();
      setSnapshotFlash(true);
      setTimeout(() => setSnapshotFlash(false), 160);
      showToast("Exported frame PNG");
    } catch {
      showToast("Snapshot failed");
    }
  };

  const zoomScale =
    zoomMode === "100%" ? 1 : zoomMode === "50%" ? 0.5 : zoomMode === "25%" ? 0.25 : 1;

  return (
    <section className="flex flex-col bg-[var(--panel-bg)] border border-[var(--panel-border)] h-full overflow-hidden min-w-0">
      {/* Docked Panel Tab Strip */}
      <div className="h-[26px] flex items-end justify-between bg-[var(--panel-header)] border-b border-[var(--panel-border)] shrink-0">
        <div className="h-full px-3 flex items-center gap-2 text-[11px] font-medium text-zinc-100 bg-[var(--panel-bg)] border-r border-[var(--panel-border)] border-t-2 border-t-[#3b82f6]">
          <span>Program:</span>
          <span className="text-zinc-400 font-normal truncate max-w-[140px]">
            {project.name}
          </span>
        </div>

        <div className="flex items-center gap-2 px-2 h-full">
          <select
            value={zoomMode}
            onChange={(e) => setZoomMode(e.target.value as ZoomMode)}
            className="bg-[#121215] border border-[#2a2a31] text-[10px] text-zinc-300 rounded-[2px] px-1.5 h-[18px] outline-none"
          >
            <option value="fit">Fit</option>
            <option value="100%">100%</option>
            <option value="50%">50%</option>
            <option value="25%">25%</option>
          </select>

          <KromaTooltip label="Safe Margins Overlay">
            <button
              onClick={() => setShowSafeMargins((v) => !v)}
              className={`p-1 rounded-[2px] ${
                showSafeMargins
                  ? "bg-[#2563eb]/25 text-blue-400"
                  : "text-zinc-400 hover:text-white hover:bg-[#2a2a32]"
              }`}
            >
              <Maximize2 size={11} />
            </button>
          </KromaTooltip>

          <KromaTooltip label="Export Frame (PNG)">
            <button
              onClick={handleSnapshot}
              className="p-1 rounded-[2px] text-zinc-400 hover:text-white hover:bg-[#2a2a32]"
            >
              <Camera size={11} />
            </button>
          </KromaTooltip>
        </div>
      </div>

      {/* Matte Viewport + Precision Stereo VU Meter */}
      <div className="flex-1 flex items-center justify-center p-2 gap-2 overflow-hidden relative bg-[#0c0c0e]">
        <div className="flex-1 h-full flex items-center justify-center overflow-hidden relative">
          <div
            className="relative flex items-center justify-center border border-[#222228] bg-black"
            style={{
              aspectRatio: `${project.width} / ${project.height}`,
              maxWidth: "100%",
              maxHeight: "100%",
              width: project.width >= project.height ? "100%" : "auto",
              height: project.height > project.width ? "100%" : "auto",
              transform: zoomMode === "fit" ? undefined : `scale(${zoomScale})`,
            }}
          >
            <canvas
              ref={canvasRef}
              width={project.width}
              height={project.height}
              className="w-full h-full block object-contain"
            />

            {!hasClips && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 text-zinc-600 pointer-events-none">
                <span className="font-mono text-[11px] uppercase tracking-widest text-zinc-500">
                  No Sequence Media
                </span>
                <span className="text-[10px] text-zinc-600">
                  Drop clips onto timeline or click &ldquo;Load Demo Clips&rdquo;
                </span>
              </div>
            )}

            {showSafeMargins && (
              <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
                <div className="w-[90%] h-[90%] border border-cyan-400/45 flex items-center justify-center relative">
                  <div className="w-[88%] h-[88%] border border-cyan-400/25" />
                  <div className="w-3 h-[1px] bg-cyan-400/60 absolute" />
                  <div className="h-3 w-[1px] bg-cyan-400/60 absolute" />
                </div>
              </div>
            )}

            {snapshotFlash && (
              <div className="absolute inset-0 bg-white/75 pointer-events-none" />
            )}
          </div>
        </div>

        {/* Broadcast-Style Stereo VU Meter */}
        <div
          className="w-6 h-full max-h-[260px] bg-[#131317] border border-[#24242b] p-1 flex flex-col gap-1 shrink-0"
          title="Master Stereo Audio Level"
        >
          <div className="flex-1 flex gap-[2px] items-end">
            {[meter.left, meter.right].map((val, idx) => (
              <div
                key={idx}
                className="flex-1 h-full bg-[#09090b] relative overflow-hidden flex items-end"
              >
                <div
                  className="w-full transition-all duration-75"
                  style={{
                    height: `${Math.min(100, Math.round(val * 100))}%`,
                    background:
                      "linear-gradient(to top, #16a34a 0%, #22c55e 55%, #eab308 82%, #ef4444 100%)",
                  }}
                />
              </div>
            ))}
          </div>
          <div className="flex justify-around text-[8px] font-mono text-zinc-500 leading-none">
            <span>L</span>
            <span>R</span>
          </div>
        </div>
      </div>

      {/* Native Flat NLE Transport Bar */}
      <div className="h-8 px-2.5 flex items-center justify-between bg-[#1b1b1f] border-t border-[var(--panel-border)] shrink-0">
        {/* Left: Current Timecode + In/Out */}
        <div className="flex items-center gap-2">
          <span className="font-mono text-[11px] font-semibold text-[#60a5fa] tracking-tight">
            {formatTimecode(playheadPosition, project.fps)}
          </span>
          <div className="flex items-center bg-[#121215] border border-[#2a2a31] rounded-[2px] overflow-hidden">
            <KromaTooltip label="Mark In" shortcut="I">
              <button
                onClick={() => setInPoint(inPoint === playheadPosition ? null : playheadPosition)}
                className={`px-1.5 h-[19px] text-[10px] font-mono ${
                  inPoint !== null
                    ? "bg-[#2563eb]/30 text-blue-300"
                    : "text-zinc-400 hover:text-white hover:bg-[#26262e]"
                }`}
              >
                {"{"}
              </button>
            </KromaTooltip>
            <div className="w-[1px] h-3 bg-[#2a2a31]" />
            <KromaTooltip label="Mark Out" shortcut="O">
              <button
                onClick={() => setOutPoint(outPoint === playheadPosition ? null : playheadPosition)}
                className={`px-1.5 h-[19px] text-[10px] font-mono ${
                  outPoint !== null
                    ? "bg-[#2563eb]/30 text-blue-300"
                    : "text-zinc-400 hover:text-white hover:bg-[#26262e]"
                }`}
              >
                {"}"}
              </button>
            </KromaTooltip>
          </div>
        </div>

        {/* Center: Flat Segmented Transport Controls */}
        <div className="flex items-center gap-0.5">
          <KromaTooltip label="Jump to Start" shortcut="Home">
            <button
              onClick={() => setPlayheadPosition(inPoint ?? 0)}
              className="w-6 h-6 rounded-[2px] flex items-center justify-center text-zinc-400 hover:text-white hover:bg-[#2a2a32]"
            >
              <SkipBack size={12} />
            </button>
          </KromaTooltip>
          <KromaTooltip label="Step Back 1 Frame" shortcut="←">
            <button
              onClick={() => stepFrame(-1)}
              className="w-6 h-6 rounded-[2px] flex items-center justify-center text-zinc-400 hover:text-white hover:bg-[#2a2a32]"
            >
              <ChevronLeft size={13} />
            </button>
          </KromaTooltip>
          <KromaTooltip label={isPlaying ? "Pause" : "Play"} shortcut="Space">
            <button
              onClick={handleTogglePlay}
              className={`w-7 h-6 rounded-[2px] flex items-center justify-center border transition-colors ${
                isPlaying
                  ? "bg-[#2563eb] border-[#3b82f6] text-white"
                  : "bg-[#25252d] border-[#34343f] text-zinc-100 hover:bg-[#30303b]"
              }`}
            >
              {isPlaying ? <Pause size={12} /> : <Play size={12} className="ml-0.5" />}
            </button>
          </KromaTooltip>
          <KromaTooltip label="Step Forward 1 Frame" shortcut="→">
            <button
              onClick={() => stepFrame(1)}
              className="w-6 h-6 rounded-[2px] flex items-center justify-center text-zinc-400 hover:text-white hover:bg-[#2a2a32]"
            >
              <ChevronRight size={13} />
            </button>
          </KromaTooltip>
          <KromaTooltip label="Jump to End" shortcut="End">
            <button
              onClick={() => setPlayheadPosition(outPoint ?? totalDuration)}
              className="w-6 h-6 rounded-[2px] flex items-center justify-center text-zinc-400 hover:text-white hover:bg-[#2a2a32]"
            >
              <SkipForward size={12} />
            </button>
          </KromaTooltip>
          <KromaTooltip label="Loop Playback">
            <button
              onClick={toggleLooping}
              className={`w-6 h-6 rounded-[2px] flex items-center justify-center ml-0.5 ${
                isLooping
                  ? "bg-[#2563eb]/25 text-blue-400"
                  : "text-zinc-400 hover:text-white hover:bg-[#2a2a32]"
              }`}
            >
              <Repeat size={11} />
            </button>
          </KromaTooltip>
        </div>

        {/* Right: Duration + Master Volume */}
        <div className="flex items-center gap-2.5">
          <div className="flex items-center gap-1 w-20">
            <button
              onClick={toggleMasterMute}
              title={isMasterMuted ? "Unmute Master" : "Mute Master"}
              className="text-zinc-400 hover:text-white"
            >
              {isMasterMuted || masterVolume === 0 ? (
                <VolumeX size={12} className="text-red-400" />
              ) : (
                <Volume2 size={12} />
              )}
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.02}
              value={isMasterMuted ? 0 : masterVolume}
              onChange={(e) => setMasterVolume(parseFloat(e.target.value))}
              className="kroma-slider w-full"
            />
          </div>
          <span className="font-mono text-[10px] text-zinc-500 hidden sm:inline">
            {formatTimecode(totalDuration, project.fps)}
          </span>
        </div>
      </div>
    </section>
  );
}
