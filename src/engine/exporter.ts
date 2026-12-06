import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import { MediaAsset, ProjectSettings, TimelineClip, Track } from "../types/editor";
import { KromaAudioEngine } from "./audioEngine";
import { KromaCompositor } from "./compositor";
import { checkFfmpegAvailable, isTauriEnv } from "./mediaLoader";

export type ExportFormatId =
  | "mp4-h264"
  | "mp4-h265"
  | "mov-h264"
  | "mov-prores"
  | "mkv-h264"
  | "webm-vp9"
  | "avi-mpeg4"
  | "gif"
  | "mp3"
  | "wav";

export interface ExportFormatSpec {
  id: ExportFormatId;
  label: string;
  shortLabel: string;
  extension: string;
  description: string;
  category: "video" | "animation" | "audio";
  requiresFfmpeg: boolean;
  browserMimeCandidates?: string[];
}

export const EXPORT_FORMATS: ExportFormatSpec[] = [
  {
    id: "mp4-h264",
    label: "MP4 (H.264 / AAC)",
    shortLabel: "MP4 H.264",
    extension: "mp4",
    description: "Universal — YouTube, TikTok, Instagram, Web",
    category: "video",
    requiresFfmpeg: true,
    browserMimeCandidates: [
      "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
      "video/mp4;codecs=h264,aac",
      "video/mp4",
    ],
  },
  {
    id: "mp4-h265",
    label: "MP4 (HEVC / H.265)",
    shortLabel: "MP4 H.265",
    extension: "mp4",
    description: "High efficiency, smaller files, 4K & Apple",
    category: "video",
    requiresFfmpeg: true,
  },
  {
    id: "mov-h264",
    label: "MOV (QuickTime H.264)",
    shortLabel: "MOV H.264",
    extension: "mov",
    description: "macOS QuickTime & NLE workflows",
    category: "video",
    requiresFfmpeg: true,
  },
  {
    id: "mov-prores",
    label: "MOV (Apple ProRes 422)",
    shortLabel: "ProRes 422",
    extension: "mov",
    description: "Broadcast & high-bitrate 10-bit mastering",
    category: "video",
    requiresFfmpeg: true,
  },
  {
    id: "mkv-h264",
    label: "MKV (Matroska H.264)",
    shortLabel: "MKV H.264",
    extension: "mkv",
    description: "Open-source container, resilient playback",
    category: "video",
    requiresFfmpeg: true,
  },
  {
    id: "webm-vp9",
    label: "WebM (VP9 / Opus)",
    shortLabel: "WebM VP9",
    extension: "webm",
    description: "Lightweight web video (native browser export)",
    category: "video",
    requiresFfmpeg: false,
    browserMimeCandidates: [
      "video/webm;codecs=vp9,opus",
      "video/webm;codecs=vp8,opus",
      "video/webm",
    ],
  },
  {
    id: "avi-mpeg4",
    label: "AVI (MPEG-4 / MP3)",
    shortLabel: "AVI",
    extension: "avi",
    description: "Legacy Windows & hardware media players",
    category: "video",
    requiresFfmpeg: true,
  },
  {
    id: "gif",
    label: "Animated GIF",
    shortLabel: "GIF",
    extension: "gif",
    description: "Palette-optimized looping animation (up to 15fps)",
    category: "animation",
    requiresFfmpeg: true,
  },
  {
    id: "mp3",
    label: "MP3 Audio (320 kbps)",
    shortLabel: "MP3 Audio",
    extension: "mp3",
    description: "High-quality stereo audio track only",
    category: "audio",
    requiresFfmpeg: true,
  },
  {
    id: "wav",
    label: "WAV Audio (48 kHz PCM)",
    shortLabel: "WAV Audio",
    extension: "wav",
    description: "Uncompressed lossless audio track only",
    category: "audio",
    requiresFfmpeg: true,
  },
];

export function getExportFormatSpec(id: ExportFormatId): ExportFormatSpec {
  return EXPORT_FORMATS.find((f) => f.id === id) || EXPORT_FORMATS[0];
}

export function isFormatSupportedInCurrentEnv(spec: ExportFormatSpec): boolean {
  if (isTauriEnv()) return true;
  if (!spec.requiresFfmpeg) return true;
  if (
    typeof MediaRecorder !== "undefined" &&
    spec.browserMimeCandidates?.some((m) => MediaRecorder.isTypeSupported(m))
  ) {
    return true;
  }
  return false;
}

/**
 * Computes aspect-ratio-preserving even export dimensions for a target short-side resolution.
 */
export function computeResolutionDimensions(
  projectWidth: number,
  projectHeight: number,
  presetShortSide: number | null
): { width: number; height: number } {
  const pw = Math.max(16, Math.round(projectWidth));
  const ph = Math.max(16, Math.round(projectHeight));
  const makeEven = (n: number) => Math.max(16, Math.round(n / 2) * 2);

  if (!presetShortSide) {
    return { width: makeEven(pw), height: makeEven(ph) };
  }

  const isPortrait = ph > pw;
  const aspect = pw / ph;
  if (isPortrait) {
    const width = makeEven(presetShortSide);
    const height = makeEven(width / aspect);
    return { width, height };
  } else {
    const height = makeEven(presetShortSide);
    const width = makeEven(height * aspect);
    return { width, height };
  }
}

/**
 * Estimates final exported file size in bytes.
 */
export function estimateExportSizeBytes(opts: {
  format: ExportFormatId;
  durationSec: number;
  videoBitrateMbps: number;
  width: number;
  height: number;
  fps: number;
}): number {
  const dur = Math.max(0, opts.durationSec);
  if (dur <= 0) return 0;

  switch (opts.format) {
    case "mp3":
      return Math.round((320_000 / 8) * dur);
    case "wav":
      // 48 kHz * 2 ch * 16-bit PCM = 192 KB/s
      return Math.round(48_000 * 2 * 2 * dur);
    case "gif": {
      const gifFps = Math.min(15, opts.fps);
      const gifW = Math.min(720, opts.width);
      const gifH = Math.round((opts.height / Math.max(1, opts.width)) * gifW);
      // Rough palette-dithered GIF compression (~0.25 bytes/pixel/frame)
      return Math.round(gifW * gifH * 0.12 * gifFps * dur);
    }
    case "mov-prores": {
      // ProRes 422 ~147 Mbps at 1080p30, scales with pixel rate
      const pxRatio = (opts.width * opts.height * opts.fps) / (1920 * 1080 * 30);
      const mbps = Math.max(18, 147 * pxRatio);
      return Math.round(((mbps * 1_000_000 + 1_536_000) / 8) * dur);
    }
    default: {
      const audioBps = opts.format === "webm-vp9" ? 160_000 : 192_000;
      const videoBps = opts.videoBitrateMbps * 1_000_000;
      return Math.round(((videoBps + audioBps) / 8) * dur * 1.03);
    }
  }
}

export async function revealExportedFile(filePath: string): Promise<void> {
  if (!isTauriEnv() || !filePath) return;
  await invoke("reveal_in_folder", { path: filePath });
}

export interface ExportOptions {
  tracks: Track[];
  assets?: MediaAsset[];
  project: ProjectSettings;
  startTime: number;
  endTime: number;
  width: number;
  height: number;
  fps: number;
  videoBitrateMbps: number;
  format: ExportFormatId;
  fileName: string;
  compositor: KromaCompositor;
  audioEngine: KromaAudioEngine;
  onProgress: (percent: number, phase: string) => void;
  signal: AbortSignal;
}

export interface ExportResult {
  savedPath?: string;
  fileName: string;
  fileSize: number;
  engine: "native-ffmpeg" | "browser-canvas";
  elapsedMs: number;
}

function hexToRgba(hex: string, alphaPercent: number): string {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16) || 0;
  const g = parseInt(clean.slice(2, 4), 16) || 0;
  const b = parseInt(clean.slice(4, 6), 16) || 0;
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, alphaPercent / 100))})`;
}

/**
 * Rasterizes a text clip to a pixel-exact full-canvas transparent PNG matching `compositor.ts`.
 * This works identically on every FFmpeg build (even without libfreetype/drawtext) and preserves
 * exact fonts, emoji, multiline alignment, rounded pill box, drop shadow, scale, and rotation!
 */
async function rasterizeTextClipToPng(
  clip: TimelineClip,
  project: ProjectSettings,
  exportWidth: number,
  exportHeight: number
): Promise<Uint8Array | null> {
  const style = clip.textStyle;
  if (!style || !style.text.trim()) return null;

  const canvas = document.createElement("canvas");
  canvas.width = exportWidth;
  canvas.height = exportHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const scaleX = exportWidth / Math.max(1, project.width);
  const scaleY = exportHeight / Math.max(1, project.height);

  ctx.save();
  ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);

  const { x, y, scale, rotation, flipH, flipV } = clip.transform;
  const scaleFactor = scale / 100;

  ctx.translate(project.width / 2 + x, project.height / 2 + y);
  if (rotation !== 0) ctx.rotate((rotation * Math.PI) / 180);
  ctx.scale(scaleFactor * (flipH ? -1 : 1), scaleFactor * (flipV ? -1 : 1));

  ctx.font = `${style.fontWeight} ${style.fontSize}px ${style.fontFamily}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = style.align;

  const lines = style.text.split("\n");
  const lineHeight = style.fontSize * 1.24;
  const totalH = lines.length * lineHeight;

  let maxLineW = 0;
  for (const line of lines) {
    const m = ctx.measureText(line);
    if (m.width > maxLineW) maxLineW = m.width;
  }

  if (style.backgroundOpacity > 0) {
    const padX = style.fontSize * 0.45;
    const padY = style.fontSize * 0.25;
    const boxW = maxLineW + padX * 2;
    const boxH = totalH + padY * 2;
    let boxX = -boxW / 2;
    if (style.align === "left") boxX = -padX;
    if (style.align === "right") boxX = -boxW + padX;

    ctx.fillStyle = hexToRgba(style.backgroundColor, style.backgroundOpacity);
    ctx.beginPath();
    ctx.roundRect(boxX, -boxH / 2, boxW, boxH, Math.min(24, style.fontSize * 0.25));
    ctx.fill();
  }

  if (style.shadow) {
    ctx.shadowColor = "rgba(0, 0, 0, 0.72)";
    ctx.shadowBlur = Math.max(4, style.fontSize * 0.14);
    ctx.shadowOffsetY = Math.max(2, style.fontSize * 0.05);
  }

  ctx.fillStyle = style.color;
  lines.forEach((line, i) => {
    const ly = -totalH / 2 + lineHeight * (i + 0.5);
    ctx.fillText(line, 0, ly);
  });

  ctx.restore();

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((b) => resolve(b), "image/png")
  );
  if (!blob) return null;
  return new Uint8Array(await blob.arrayBuffer());
}

async function writeTempPng(bytes: Uint8Array, name: string): Promise<string> {
  return invoke<string>("write_temp_media_raw", bytes, {
    headers: {
      "x-file-name": encodeURIComponent(name),
    },
  });
}

async function materializeImageSrcToTemp(
  src: string,
  name: string
): Promise<string | null> {
  try {
    const res = await fetch(src);
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    if (buf.byteLength === 0) return null;
    return writeTempPng(new Uint8Array(buf), name);
  } catch {
    return null;
  }
}

/**
 * Captures the composited sequence canvas + Web Audio mix via MediaRecorder (browser fallback).
 */
async function renderSequenceToBlob(opts: {
  tracks: Track[];
  project: ProjectSettings;
  startTime: number;
  endTime: number;
  width: number;
  height: number;
  fps: number;
  videoBitrateMbps: number;
  preferredMimes: string[];
  compositor: KromaCompositor;
  audioEngine: KromaAudioEngine;
  onProgress: (percent: number) => void;
  signal: AbortSignal;
}): Promise<{ blob: Blob; mimeType: string }> {
  const {
    tracks,
    project,
    startTime,
    endTime,
    width,
    height,
    fps,
    videoBitrateMbps,
    preferredMimes,
    compositor,
    audioEngine,
    onProgress,
    signal,
  } = opts;

  const duration = Math.max(0.2, endTime - startTime);
  const exportCanvas = document.createElement("canvas");
  exportCanvas.width = width;
  exportCanvas.height = height;

  const renderProject: ProjectSettings = {
    ...project,
    width,
    height,
    fps,
  };

  const videoStream = exportCanvas.captureStream(fps || 30);
  audioEngine.resume();
  const audioStream = audioEngine.getExportStream();

  const combinedTracks: MediaStreamTrack[] = [...videoStream.getVideoTracks()];
  if (audioStream) {
    combinedTracks.push(...audioStream.getAudioTracks());
  }
  const combinedStream = new MediaStream(combinedTracks);

  const mimeType =
    preferredMimes.find((m) => MediaRecorder.isTypeSupported(m)) || "video/webm";

  const recorder = new MediaRecorder(combinedStream, {
    mimeType,
    videoBitsPerSecond: Math.round(videoBitrateMbps * 1_000_000),
    audioBitsPerSecond: 192_000,
  });

  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };

  // Pre-seek initial frame
  compositor.syncAndRender(exportCanvas, tracks, renderProject, startTime, false);
  audioEngine.sync(tracks, startTime, false, true);
  await new Promise((r) => setTimeout(r, 180));

  return new Promise<{ blob: Blob; mimeType: string }>((resolve, reject) => {
    let rafId = 0;
    let finished = false;

    const cleanup = () => {
      cancelAnimationFrame(rafId);
      compositor.pauseAll();
      audioEngine.pauseAll();
      videoStream.getTracks().forEach((t) => t.stop());
    };

    const onAbort = () => {
      if (finished) return;
      finished = true;
      if (recorder.state !== "inactive") recorder.stop();
      cleanup();
      reject(new Error("Export cancelled"));
    };

    signal.addEventListener("abort", onAbort, { once: true });

    recorder.onstop = () => {
      if (finished) return;
      finished = true;
      signal.removeEventListener("abort", onAbort);
      cleanup();
      resolve({ blob: new Blob(chunks, { type: mimeType }), mimeType });
    };

    recorder.onerror = () => {
      if (finished) return;
      finished = true;
      signal.removeEventListener("abort", onAbort);
      cleanup();
      reject(new Error("MediaRecorder failed during export"));
    };

    recorder.start(250);
    const startWall = performance.now();

    const tick = (now: number) => {
      if (finished || signal.aborted) return;
      const elapsedSec = (now - startWall) / 1000;
      const currentPos = Math.min(endTime, startTime + elapsedSec);

      compositor.syncAndRender(exportCanvas, tracks, renderProject, currentPos, true);
      audioEngine.sync(tracks, currentPos, true, false);

      const pct = Math.min(100, (elapsedSec / duration) * 100);
      onProgress(pct);

      if (elapsedSec >= duration) {
        onProgress(100);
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

interface NativeExportVideoClipPayload {
  file_path: string;
  kind: "video" | "image" | "overlay_png";
  start: number;
  duration: number;
  trim_in: number;
  speed: number;
  opacity: number;
  fade_in: number;
  fade_out: number;
  x: number;
  y: number;
  scale: number;
  rotation: number;
  flip_h: boolean;
  flip_v: boolean;
  brightness: number;
  contrast: number;
  saturate: number;
  hue: number;
  blur: number;
}

interface NativeExportAudioClipPayload {
  file_path: string;
  start: number;
  duration: number;
  trim_in: number;
  speed: number;
  volume: number;
  fade_in: number;
  fade_out: number;
}

interface BuiltNativePayload {
  payload: {
    output_path: string;
    format: string;
    width: number;
    height: number;
    fps: number;
    bitrate_mbps: number;
    duration: number;
    background_color: string;
    video_clips: NativeExportVideoClipPayload[];
    audio_clips: NativeExportAudioClipPayload[];
  };
  tempFiles: string[];
}

/**
 * Builds a complete native FFmpeg export request directly from original full-res source files.
 * Handles multi-layer video, images (including data-URL template backdrops), rotated clips,
 * AND pixel-exact rasterized text overlays — so 100% of native timelines run natively in FFmpeg!
 */
async function buildNativeExportPayload(
  opts: ExportOptions,
  targetSavePath: string
): Promise<BuiltNativePayload | null> {
  const assetPathById = new Map<string, string>();
  for (const a of opts.assets ?? []) {
    if (a.filePath) assetPathById.set(a.id, a.filePath);
  }

  const isAudioOnly = opts.format === "mp3" || opts.format === "wav";
  const exportDur = Math.max(0.1, opts.endTime - opts.startTime);
  const scaleX = opts.width / Math.max(1, opts.project.width);
  const scaleY = opts.height / Math.max(1, opts.project.height);
  const scaleAvg = (scaleX + scaleY) * 0.5;

  const tempFiles: string[] = [];
  const materializedImageCache = new Map<string, string>();

  const videoClips: NativeExportVideoClipPayload[] = [];
  if (!isAudioOnly) {
    // Bottom-to-top track order (V1 below V2)
    const videoTracks = opts.tracks.filter((t) => t.type === "video" && !t.isHidden).reverse();
    let textIdx = 0;

    for (const track of videoTracks) {
      for (const clip of track.items) {
        if (opts.signal.aborted) {
          throw new Error("Export cancelled");
        }
        const clipEnd = clip.start + clip.duration;
        if (clipEnd <= opts.startTime + 0.005 || clip.start >= opts.endTime - 0.005) {
          continue;
        }

        const clampedStart = Math.max(clip.start, opts.startTime);
        const clampedEnd = Math.min(clipEnd, opts.endTime);
        const relStart = clampedStart - opts.startTime;
        const relDur = clampedEnd - clampedStart;
        if (relDur < 0.03) continue;

        const trimmedHead = clampedStart - clip.start;
        const trimmedTail = clipEnd - clampedEnd;
        const fadeIn = Math.max(0, clip.transition.fadeIn - trimmedHead);
        const fadeOut = Math.max(0, clip.transition.fadeOut - trimmedTail);

        // Text clips -> rasterize to pixel-exact full-canvas transparent PNG overlay
        if (clip.kind === "text") {
          const pngBytes = await rasterizeTextClipToPng(
            clip,
            opts.project,
            opts.width,
            opts.height
          );
          if (!pngBytes) continue;
          const pngPath = await writeTempPng(pngBytes, `export_text_${textIdx++}.png`);
          tempFiles.push(pngPath);
          videoClips.push({
            file_path: pngPath,
            kind: "overlay_png",
            start: relStart,
            duration: relDur,
            trim_in: 0,
            speed: 1,
            opacity: Math.max(0, Math.min(1, clip.transform.opacity / 100)),
            fade_in: fadeIn,
            fade_out: fadeOut,
            x: 0,
            y: 0,
            scale: 100,
            rotation: 0,
            flip_h: false,
            flip_v: false,
            brightness: 100,
            contrast: 100,
            saturate: 100,
            hue: 0,
            blur: 0,
          });
          continue;
        }

        let filePath = clip.assetId ? assetPathById.get(clip.assetId) : undefined;

        // Materialize in-memory data-URL / blob images (e.g. template backdrops or demo badges)
        if (!filePath && clip.kind === "image" && clip.src) {
          const cached = materializedImageCache.get(clip.src);
          if (cached) {
            filePath = cached;
          } else {
            const tempPath = await materializeImageSrcToTemp(
              clip.src,
              `export_img_${materializedImageCache.size}.png`
            );
            if (tempPath) {
              materializedImageCache.set(clip.src, tempPath);
              tempFiles.push(tempPath);
              filePath = tempPath;
            }
          }
        }

        if (!filePath) {
          // In-memory blob video (e.g. demo video without native path) -> clean up temp PNGs and fall back
          if (tempFiles.length > 0) {
            void invoke("cleanup_temp_files", { paths: tempFiles }).catch(() => {});
          }
          return null;
        }

        videoClips.push({
          file_path: filePath,
          kind: clip.kind === "image" ? "image" : "video",
          start: relStart,
          duration: relDur,
          trim_in: clip.trimIn + trimmedHead * clip.speed,
          speed: clip.speed,
          opacity: Math.max(0, Math.min(1, clip.transform.opacity / 100)),
          fade_in: fadeIn,
          fade_out: fadeOut,
          x: clip.transform.x * scaleX,
          y: clip.transform.y * scaleY,
          scale: clip.transform.scale,
          rotation: clip.transform.rotation,
          flip_h: clip.transform.flipH,
          flip_v: clip.transform.flipV,
          brightness: clip.colorGrade.brightness,
          contrast: clip.colorGrade.contrast,
          saturate: clip.colorGrade.saturate,
          hue: clip.colorGrade.hue,
          blur: clip.colorGrade.blur * scaleAvg,
        });
      }
    }
  }

  const audioClips: NativeExportAudioClipPayload[] = [];
  if (opts.format !== "gif") {
    const audioTracks = opts.tracks.filter((t) => t.type === "audio");
    const hasSolo = audioTracks.some((t) => t.isSolo);
    for (const track of audioTracks) {
      if (track.isMuted || (hasSolo && !track.isSolo)) continue;
      for (const clip of track.items) {
        if (clip.muted || clip.volume <= 0.001) continue;
        const clipEnd = clip.start + clip.duration;
        if (clipEnd <= opts.startTime + 0.005 || clip.start >= opts.endTime - 0.005) {
          continue;
        }
        const filePath = clip.assetId ? assetPathById.get(clip.assetId) : undefined;
        if (!filePath) {
          if (tempFiles.length > 0) {
            void invoke("cleanup_temp_files", { paths: tempFiles }).catch(() => {});
          }
          return null;
        }

        const clampedStart = Math.max(clip.start, opts.startTime);
        const clampedEnd = Math.min(clipEnd, opts.endTime);
        const relStart = clampedStart - opts.startTime;
        const relDur = clampedEnd - clampedStart;
        if (relDur < 0.03) continue;

        const trimmedHead = clampedStart - clip.start;
        const trimmedTail = clipEnd - clampedEnd;
        audioClips.push({
          file_path: filePath,
          start: relStart,
          duration: relDur,
          trim_in: clip.trimIn + trimmedHead * clip.speed,
          speed: clip.speed,
          volume: clip.volume,
          fade_in: Math.max(0, clip.transition.fadeIn - trimmedHead),
          fade_out: Math.max(0, clip.transition.fadeOut - trimmedTail),
        });
      }
    }
  }

  return {
    payload: {
      output_path: targetSavePath,
      format: opts.format,
      width: opts.width,
      height: opts.height,
      fps: opts.fps,
      bitrate_mbps: opts.videoBitrateMbps,
      duration: exportDur,
      background_color: opts.project.backgroundColor || "#000000",
      video_clips: videoClips,
      audio_clips: audioClips,
    },
    tempFiles,
  };
}

/**
 * Full multi-format export pipeline:
 * - In Tauri desktop: uses Native Rust FFmpeg filter_complex export directly from full-res
 *   original files (with hardware acceleration + safe software fallback, pixel-exact text PNG overlays,
 *   rotation, multi-track audio mix, instant cancel). Falls back to Canvas2D MediaRecorder + FFmpeg
 *   only for in-memory blob videos (e.g. demo clips without disk paths).
 * - In Browser: renders directly to WebM or native MP4 and triggers download.
 */
export async function exportSequenceToVideo(opts: ExportOptions): Promise<ExportResult> {
  const startWallMs = performance.now();
  const spec = getExportFormatSpec(opts.format);
  const cleanName = (opts.fileName || "cekcok_export").replace(/\.[^.]+$/, "");
  const fullFileName = `${cleanName}.${spec.extension}`;
  const inTauri = isTauriEnv();

  let targetSavePath: string | null = null;
  if (inTauri) {
    targetSavePath = await saveDialog({
      title: `Export ${spec.label}`,
      defaultPath: fullFileName,
      filters: [
        {
          name: spec.label,
          extensions: [spec.extension],
        },
      ],
    });
    if (!targetSavePath) {
      throw new Error("Export cancelled");
    }

    const ffmpegCap = await checkFfmpegAvailable();
    if (ffmpegCap.available) {
      opts.onProgress(1, "Preparing native FFmpeg render...");
      const built = await buildNativeExportPayload(opts, targetSavePath);
      if (built) {
        const hwNote = ffmpegCap.hw_h264 && (opts.format === "mp4-h264" || opts.format === "mov-h264" || opts.format === "mkv-h264")
          ? " (GPU)"
          : "";
        opts.onProgress(2, `Encoding ${spec.shortLabel}${hwNote}...`);
        const unlisten = await listen<number>("native-export-progress", (ev) => {
          opts.onProgress(ev.payload, `Encoding ${spec.shortLabel}${hwNote}...`);
        });
        const onAbort = () => {
          invoke("cancel_native_export").catch(() => {});
        };
        opts.signal.addEventListener("abort", onAbort, { once: true });

        try {
          const result = await invoke<{ output_path: string; file_size: number }>(
            "export_sequence_native",
            { req: built.payload }
          );
          opts.onProgress(100, "Export complete!");
          return {
            savedPath: result.output_path,
            fileName: fullFileName,
            fileSize: result.file_size,
            engine: "native-ffmpeg",
            elapsedMs: Math.round(performance.now() - startWallMs),
          };
        } finally {
          unlisten();
          opts.signal.removeEventListener("abort", onAbort);
          if (built.tempFiles.length > 0) {
            void invoke("cleanup_temp_files", { paths: built.tempFiles }).catch(() => {});
          }
        }
      }
    }
  }

  // Fallback path: Canvas2D MediaRecorder (+ FFmpeg transcode on Tauri)
  const intermediateBitrate = inTauri
    ? Math.max(opts.videoBitrateMbps * 1.5, 10)
    : opts.videoBitrateMbps;

  const preferredMimes =
    !inTauri && spec.browserMimeCandidates?.length
      ? spec.browserMimeCandidates
      : [
          "video/webm;codecs=vp9,opus",
          "video/webm;codecs=vp8,opus",
          "video/webm",
          "video/mp4",
        ];

  const renderWeight = inTauri ? 0.78 : 1.0;

  const { blob, mimeType } = await renderSequenceToBlob({
    tracks: opts.tracks,
    project: opts.project,
    startTime: opts.startTime,
    endTime: opts.endTime,
    width: opts.width,
    height: opts.height,
    fps: opts.fps,
    videoBitrateMbps: intermediateBitrate,
    preferredMimes,
    compositor: opts.compositor,
    audioEngine: opts.audioEngine,
    onProgress: (pct) => {
      opts.onProgress(pct * renderWeight, "Rendering sequence...");
    },
    signal: opts.signal,
  });

  if (opts.signal.aborted) {
    throw new Error("Export cancelled");
  }

  if (inTauri && targetSavePath) {
    opts.onProgress(82, `Encoding ${spec.shortLabel} with FFmpeg...`);
    const intermediateExt = mimeType.includes("mp4") ? "mp4" : "webm";
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const tempInputPath = await invoke<string>("write_temp_media_raw", bytes, {
      headers: {
        "x-file-name": encodeURIComponent(`export_intermediate.${intermediateExt}`),
      },
    });

    if (opts.signal.aborted) {
      throw new Error("Export cancelled");
    }

    opts.onProgress(88, `Transcoding to .${spec.extension}...`);
    const result = await invoke<{ output_path: string; file_size: number }>(
      "transcode_exported_video",
      {
        req: {
          input_path: tempInputPath,
          output_path: targetSavePath,
          format: opts.format,
          width: opts.width,
          height: opts.height,
          fps: opts.fps,
          bitrate_mbps: opts.videoBitrateMbps,
        },
      }
    );

    opts.onProgress(100, "Export complete!");
    return {
      savedPath: result.output_path,
      fileName: fullFileName,
      fileSize: result.file_size,
      engine: "native-ffmpeg",
      elapsedMs: Math.round(performance.now() - startWallMs),
    };
  }

  // Browser download
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fullFileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);

  return {
    fileName: fullFileName,
    fileSize: blob.size,
    engine: "browser-canvas",
    elapsedMs: Math.round(performance.now() - startWallMs),
  };
}
