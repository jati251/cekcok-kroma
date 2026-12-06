import { MediaAsset } from "../types/editor";

const VIDEO_EXTS = new Set(["mp4", "webm", "mov", "mkv", "m4v", "ogv"]);
const AUDIO_EXTS = new Set(["mp3", "wav", "ogg", "aac", "m4a", "flac", "opus"]);
const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "gif", "svg"]);

export function isTauriEnv(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function detectKind(file: File): "video" | "audio" | "image" | null {
  if (file.type.startsWith("video/")) return "video";
  if (file.type.startsWith("audio/")) return "audio";
  if (file.type.startsWith("image/")) return "image";

  const ext = file.name.split(".").pop()?.toLowerCase() || "";
  if (VIDEO_EXTS.has(ext)) return "video";
  if (AUDIO_EXTS.has(ext)) return "audio";
  if (IMAGE_EXTS.has(ext)) return "image";
  return null;
}

function loadVideoMetadata(src: string): Promise<{
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
}> {
  return new Promise((resolve) => {
    const video = document.createElement("video");
    video.preload = "metadata";
    video.muted = true;
    video.playsInline = true;
    video.src = src;

    const cleanup = () => {
      video.onloadedmetadata = null;
      video.onerror = null;
    };

    video.onloadedmetadata = () => {
      const duration =
        Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 10;
      const width = video.videoWidth || 1920;
      const height = video.videoHeight || 1080;
      // Detect audio tracks when supported, default true for video
      const vAny = video as HTMLVideoElement & {
        mozHasAudio?: boolean;
        webkitAudioDecodedByteCount?: number;
        audioTracks?: { length: number };
      };
      let hasAudio = true;
      if (typeof vAny.mozHasAudio === "boolean") {
        hasAudio = vAny.mozHasAudio;
      } else if (vAny.audioTracks && typeof vAny.audioTracks.length === "number") {
        hasAudio = vAny.audioTracks.length > 0;
      }
      cleanup();
      resolve({ duration, width, height, hasAudio });
    };

    video.onerror = () => {
      cleanup();
      resolve({ duration: 10, width: 1920, height: 1080, hasAudio: true });
    };
  });
}

function loadAudioMetadata(src: string): Promise<{ duration: number }> {
  return new Promise((resolve) => {
    const audio = document.createElement("audio");
    audio.preload = "metadata";
    audio.src = src;
    audio.onloadedmetadata = () => {
      const duration =
        Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 10;
      resolve({ duration });
    };
    audio.onerror = () => resolve({ duration: 10 });
  });
}

function loadImageMetadata(src: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth || 1920, height: img.naturalHeight || 1080 });
    img.onerror = () => resolve({ width: 1920, height: 1080 });
    img.src = src;
  });
}

/**
 * Extracts evenly spaced low-res JPEG thumbnails from a video for Media Bin & Timeline filmstrip.
 */
export async function generateVideoThumbnails(
  src: string,
  duration: number,
  count = 6
): Promise<string[]> {
  return new Promise((resolve) => {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.crossOrigin = "anonymous";
    video.src = src;

    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = 90;
    const ctx = canvas.getContext("2d");
    const thumbs: string[] = [];

    if (!ctx) {
      resolve([]);
      return;
    }

    const timestamps: number[] = [];
    const safeDur = Math.max(0.2, duration);
    for (let i = 0; i < count; i++) {
      timestamps.push(Math.min(safeDur - 0.05, ((i + 0.5) / count) * safeDur));
    }

    let idx = 0;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      video.onloadeddata = null;
      video.onseeked = null;
      video.onerror = null;
      video.src = "";
      resolve(thumbs);
    };

    const timeout = setTimeout(finish, 8000);

    const captureNext = () => {
      if (idx >= timestamps.length) {
        clearTimeout(timeout);
        finish();
        return;
      }
      try {
        video.currentTime = Math.max(0, timestamps[idx]);
      } catch {
        clearTimeout(timeout);
        finish();
      }
    };

    video.onseeked = () => {
      try {
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        thumbs.push(canvas.toDataURL("image/jpeg", 0.62));
      } catch {
        // Ignore cross-origin or blank frame errors
      }
      idx++;
      captureNext();
    };

    video.onloadeddata = () => {
      captureNext();
    };

    video.onerror = () => {
      clearTimeout(timeout);
      finish();
    };
  });
}

/**
 * Extracts normalized 0..1 audio waveform peaks via Web Audio API.
 * Skips decoding files > 45MB in browser to keep memory ultra-lightweight.
 */
export async function extractAudioWaveform(
  fileOrUrl: File | string,
  points = 96
): Promise<number[]> {
  try {
    let arrayBuffer: ArrayBuffer;
    if (typeof fileOrUrl === "string") {
      const res = await fetch(fileOrUrl);
      arrayBuffer = await res.arrayBuffer();
    } else {
      if (fileOrUrl.size > 45 * 1024 * 1024) {
        return createFallbackWaveform(points);
      }
      arrayBuffer = await fileOrUrl.arrayBuffer();
    }

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const audioCtx = new AudioCtx();
    try {
      const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
      const channelData = audioBuffer.getChannelData(0);
      const blockSize = Math.max(1, Math.floor(channelData.length / points));
      const peaks: number[] = [];
      let maxPeak = 0.001;

      for (let i = 0; i < points; i++) {
        const start = i * blockSize;
        let peak = 0;
        const step = Math.max(1, Math.floor(blockSize / 64));
        for (let j = 0; j < blockSize && start + j < channelData.length; j += step) {
          const v = Math.abs(channelData[start + j]);
          if (v > peak) peak = v;
        }
        peaks.push(peak);
        if (peak > maxPeak) maxPeak = peak;
      }

      return peaks.map((p) => Math.max(0.08, p / maxPeak));
    } finally {
      await audioCtx.close().catch(() => {});
    }
  } catch {
    return createFallbackWaveform(points);
  }
}

function createFallbackWaveform(points: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < points; i++) {
    const v = 0.25 + 0.55 * Math.abs(Math.sin(i * 0.37) * Math.cos(i * 0.13));
    out.push(Number(v.toFixed(2)));
  }
  return out;
}

/**
 * Ingests browser File objects into MediaAssets immediately,
 * then lazily enriches thumbnails & waveforms via onEnrich callback.
 */
export async function ingestFiles(
  files: FileList | File[],
  onEnrich?: (assetId: string, patch: Partial<MediaAsset>) => void
): Promise<MediaAsset[]> {
  const fileArr = Array.from(files);
  const assets: MediaAsset[] = [];

  for (let i = 0; i < fileArr.length; i++) {
    const file = fileArr[i];
    const kind = detectKind(file);
    if (!kind) continue;

    const src = URL.createObjectURL(file);
    const id = `asset-${Date.now().toString(36)}-${i}-${Math.random().toString(36).slice(2, 5)}`;

    if (kind === "video") {
      const meta = await loadVideoMetadata(src);
      const asset: MediaAsset = {
        id,
        name: file.name,
        kind: "video",
        src,
        duration: meta.duration,
        width: meta.width,
        height: meta.height,
        hasAudio: meta.hasAudio,
        fileSize: file.size,
      };
      assets.push(asset);

      // Background enrichment so UI stays instant
      if (onEnrich) {
        generateVideoThumbnails(src, meta.duration, 6).then((thumbs) => {
          if (thumbs.length > 0) {
            onEnrich(id, { thumbnail: thumbs[0], thumbnails: thumbs });
          }
        });
        if (meta.hasAudio) {
          extractAudioWaveform(file, 96).then((wf) => {
            onEnrich(id, { waveform: wf });
          });
        }
      }
    } else if (kind === "audio") {
      const meta = await loadAudioMetadata(src);
      const asset: MediaAsset = {
        id,
        name: file.name,
        kind: "audio",
        src,
        duration: meta.duration,
        width: 0,
        height: 0,
        hasAudio: true,
        fileSize: file.size,
      };
      assets.push(asset);

      if (onEnrich) {
        extractAudioWaveform(file, 96).then((wf) => {
          onEnrich(id, { waveform: wf });
        });
      }
    } else if (kind === "image") {
      const meta = await loadImageMetadata(src);
      assets.push({
        id,
        name: file.name,
        kind: "image",
        src,
        duration: 5,
        width: meta.width,
        height: meta.height,
        hasAudio: false,
        fileSize: file.size,
        thumbnail: src,
      });
    }
  }

  return assets;
}

/**
 * Generates lightweight playable sample video + image assets in-memory
 * so the user can test editing, effects, trimming, splitting, and export immediately.
 */
export async function generateDemoAssets(
  onEnrich?: (assetId: string, patch: Partial<MediaAsset>) => void
): Promise<MediaAsset[]> {
  const results: MediaAsset[] = [];

  // Helper to synthesize a crisp 4-second WebM video with animated canvas graphics
  const createDemoVideo = async (
    name: string,
    palette: [string, string, string],
    label: string,
    durationSec = 4
  ): Promise<MediaAsset | null> => {
    try {
      const canvas = document.createElement("canvas");
      canvas.width = 640;
      canvas.height = 360;
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;

      const stream = canvas.captureStream(30);
      const mimeType = MediaRecorder.isTypeSupported("video/webm;codecs=vp9")
        ? "video/webm;codecs=vp9"
        : "video/webm";
      const recorder = new MediaRecorder(stream, {
        mimeType,
        videoBitsPerSecond: 1_500_000,
      });
      const chunks: Blob[] = [];
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data);
      };

      const done = new Promise<Blob>((resolve) => {
        recorder.onstop = () => resolve(new Blob(chunks, { type: "video/webm" }));
      });

      recorder.start();
      const startMs = performance.now();
      const totalMs = durationSec * 1000;

      await new Promise<void>((resolve) => {
        const draw = (now: number) => {
          const elapsed = Math.max(0, now - startMs);
          const p = Math.min(1, elapsed / totalMs);

          const grad = ctx.createLinearGradient(
            0,
            0,
            canvas.width * (0.6 + 0.4 * Math.sin(p * Math.PI * 2)),
            canvas.height
          );
          grad.addColorStop(0, palette[0]);
          grad.addColorStop(0.5, palette[1]);
          grad.addColorStop(1, palette[2]);
          ctx.fillStyle = grad;
          ctx.fillRect(0, 0, canvas.width, canvas.height);

          // Animated orbs
          for (let k = 0; k < 4; k++) {
            const cx = canvas.width * (0.2 + 0.2 * k) + Math.sin(p * Math.PI * 2 + k) * 55;
            const cy = canvas.height * 0.5 + Math.cos(p * Math.PI * 2 + k * 1.4) * 70;
            ctx.beginPath();
            ctx.arc(cx, cy, 42 + k * 8, 0, Math.PI * 2);
            ctx.fillStyle = "rgba(255,255,255,0.12)";
            ctx.fill();
          }

          // Clean HUD text
          ctx.fillStyle = "rgba(255,255,255,0.92)";
          ctx.font = "700 32px Inter, sans-serif";
          ctx.textAlign = "center";
          ctx.fillText(label, canvas.width / 2, canvas.height / 2 - 6);
          ctx.fillStyle = "rgba(255,255,255,0.65)";
          ctx.font = "500 15px monospace";
          ctx.fillText(
            `00:00:0${Math.floor(elapsed / 1000)}:${Math.floor(((elapsed % 1000) / 1000) * 30)
              .toString()
              .padStart(2, "0")}`,
            canvas.width / 2,
            canvas.height / 2 + 26
          );

          if (elapsed < totalMs) {
            requestAnimationFrame(draw);
          } else {
            recorder.stop();
            resolve();
          }
        };
        requestAnimationFrame(draw);
      });

      const blob = await done;
      const src = URL.createObjectURL(blob);
      const id = `demo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;

      const asset: MediaAsset = {
        id,
        name,
        kind: "video",
        src,
        duration: durationSec,
        width: 640,
        height: 360,
        hasAudio: false,
        fileSize: blob.size,
      };

      if (onEnrich) {
        generateVideoThumbnails(src, durationSec, 5).then((thumbs) => {
          if (thumbs.length > 0) {
            onEnrich(id, { thumbnail: thumbs[0], thumbnails: thumbs });
          }
        });
      }
      return asset;
    } catch {
      return null;
    }
  };

  // Generate a crisp PNG badge overlay image
  const imgCanvas = document.createElement("canvas");
  imgCanvas.width = 480;
  imgCanvas.height = 180;
  const ictx = imgCanvas.getContext("2d");
  if (ictx) {
    ictx.fillStyle = "rgba(15, 23, 42, 0.85)";
    ictx.beginPath();
    ictx.roundRect(16, 16, 448, 148, 18);
    ictx.fill();
    ictx.strokeStyle = "#3b82f6";
    ictx.lineWidth = 3;
    ictx.stroke();
    ictx.fillStyle = "#ffffff";
    ictx.font = "700 30px Inter, sans-serif";
    ictx.textAlign = "center";
    ictx.fillText("CEKCOK KROMA", 240, 86);
    ictx.fillStyle = "#93c5fd";
    ictx.font = "500 16px Inter, sans-serif";
    ictx.fillText("Lightweight Pro NLE Overlay", 240, 122);

    const imgUrl = imgCanvas.toDataURL("image/png");
    results.push({
      id: `demo-img-${Date.now().toString(36)}`,
      name: "Kroma_Badge.png",
      kind: "image",
      src: imgUrl,
      duration: 5,
      width: 480,
      height: 180,
      hasAudio: false,
      thumbnail: imgUrl,
    });
  }

  const [v1, v2] = await Promise.all([
    createDemoVideo("Neon_Intro.webm", ["#0f172a", "#1d4ed8", "#7c3aed"], "SCENE 01 — NEON", 3.5),
    createDemoVideo("Sunset_Broll.webm", ["#451a03", "#c2410c", "#db2777"], "SCENE 02 — SUNSET", 3.5),
  ]);
  if (v1) results.unshift(v1);
  if (v2) results.splice(1, 0, v2);

  return results;
}
