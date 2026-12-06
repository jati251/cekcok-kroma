import { ProjectSettings, Track } from "../types/editor";
import { KromaAudioEngine } from "./audioEngine";
import { KromaCompositor } from "./compositor";

export interface ExportOptions {
  tracks: Track[];
  project: ProjectSettings;
  startTime: number;
  endTime: number;
  videoBitrateMbps: number;
  fileName: string;
  compositor: KromaCompositor;
  audioEngine: KromaAudioEngine;
  onProgress: (percent: number, currentTime: number) => void;
  signal: AbortSignal;
}

/**
 * Real-time hardware-accelerated video exporter using Canvas captureStream + Web Audio + MediaRecorder.
 */
export async function exportSequenceToVideo(opts: ExportOptions): Promise<Blob> {
  const {
    tracks,
    project,
    startTime,
    endTime,
    videoBitrateMbps,
    compositor,
    audioEngine,
    onProgress,
    signal,
  } = opts;

  const duration = Math.max(0.2, endTime - startTime);
  const exportCanvas = document.createElement("canvas");
  exportCanvas.width = project.width;
  exportCanvas.height = project.height;

  const videoStream = exportCanvas.captureStream(project.fps || 30);
  audioEngine.resume();
  const audioStream = audioEngine.getExportStream();

  const combinedTracks: MediaStreamTrack[] = [...videoStream.getVideoTracks()];
  if (audioStream) {
    combinedTracks.push(...audioStream.getAudioTracks());
  }
  const combinedStream = new MediaStream(combinedTracks);

  const preferredMimes = [
    "video/webm;codecs=vp9,opus",
    "video/webm;codecs=vp8,opus",
    "video/webm",
  ];
  const mimeType =
    preferredMimes.find((m) => MediaRecorder.isTypeSupported(m)) || "video/webm";

  const recorder = new MediaRecorder(combinedStream, {
    mimeType,
    videoBitsPerSecond: Math.round(videoBitrateMbps * 1_000_000),
  });

  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };

  // Pre-seek initial frame
  compositor.syncAndRender(exportCanvas, tracks, project, startTime, false);
  audioEngine.sync(tracks, startTime, false, true);
  await new Promise((r) => setTimeout(r, 180));

  return new Promise<Blob>((resolve, reject) => {
    let rafId = 0;
    let finished = false;

    const cleanup = () => {
      cancelAnimationFrame(rafId);
      compositor.pauseAll();
      audioEngine.pauseAll();
      videoStream.getTracks().forEach((t) => t.stop());
    };

    signal.addEventListener("abort", () => {
      if (finished) return;
      finished = true;
      if (recorder.state !== "inactive") recorder.stop();
      cleanup();
      reject(new Error("Export cancelled"));
    });

    recorder.onstop = () => {
      if (finished) return;
      finished = true;
      cleanup();
      resolve(new Blob(chunks, { type: mimeType }));
    };

    recorder.onerror = () => {
      if (finished) return;
      finished = true;
      cleanup();
      reject(new Error("MediaRecorder failed during export"));
    };

    recorder.start(250);
    const startWall = performance.now();

    const tick = (now: number) => {
      if (finished || signal.aborted) return;
      const elapsedSec = (now - startWall) / 1000;
      const currentPos = Math.min(endTime, startTime + elapsedSec);

      compositor.syncAndRender(exportCanvas, tracks, project, currentPos, true);
      audioEngine.sync(tracks, currentPos, true, false);

      const pct = Math.min(100, (elapsedSec / duration) * 100);
      onProgress(pct, currentPos);

      if (elapsedSec >= duration) {
        onProgress(100, endTime);
        if (recorder.state !== "inactive") {
          recorder.stop();
        }
        return;
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
  });
}
