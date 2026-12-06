import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { MediaAsset } from "../types/editor";
import { isLivePlaying } from "./playbackClock";

export const SUPPORTED_VIDEO_EXTS = [
  "mp4",
  "mov",
  "mkv",
  "webm",
  "avi",
  "flv",
  "wmv",
  "m4v",
  "mpg",
  "mpeg",
  "ts",
  "mts",
  "m2ts",
  "ogv",
  "3gp",
  "3g2",
  "vob",
  "mxf",
  "f4v",
  "asf",
  "rm",
  "rmvb",
  "divx",
] as const;

export const SUPPORTED_AUDIO_EXTS = [
  "mp3",
  "wav",
  "ogg",
  "aac",
  "m4a",
  "flac",
  "opus",
  "wma",
  "aiff",
  "aif",
  "alac",
  "ac3",
  "dts",
  "amr",
  "mka",
] as const;

export const SUPPORTED_IMAGE_EXTS = [
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "svg",
  "bmp",
  "avif",
  "tiff",
  "tif",
  "heic",
  "heif",
] as const;

const VIDEO_EXTS = new Set<string>(SUPPORTED_VIDEO_EXTS);
const AUDIO_EXTS = new Set<string>(SUPPORTED_AUDIO_EXTS);
const IMAGE_EXTS = new Set<string>(SUPPORTED_IMAGE_EXTS);

export const ACCEPT_MEDIA_STRING = [
  "video/*",
  "audio/*",
  "image/*",
  ...SUPPORTED_VIDEO_EXTS.map((e) => `.${e}`),
  ...SUPPORTED_AUDIO_EXTS.map((e) => `.${e}`),
  ...SUPPORTED_IMAGE_EXTS.map((e) => `.${e}`),
].join(",");

export interface FfmpegCapabilities {
  available: boolean;
  version: string;
  hw_h264?: string | null;
}

interface ProbedMediaResult {
  original_path: string;
  playable_path: string;
  stream_url: string;
  is_proxy: boolean;
  needs_proxy: boolean;
  is_playable_now: boolean;
  kind: "video" | "audio" | "image";
  format: string;
  video_codec: string;
  audio_codec: string;
  duration: number;
  width: number;
  height: number;
  has_audio: boolean;
  file_size: number;
}

interface ProxyBuildResult {
  original_path: string;
  playable_path: string;
  stream_url: string;
  is_proxy: boolean;
}

interface PreparedMediaResult {
  original_path: string;
  playable_path: string;
  stream_url: string;
  is_proxy: boolean;
  kind: "video" | "audio" | "image";
  format: string;
  video_codec: string;
  audio_codec: string;
  duration: number;
  width: number;
  height: number;
  has_audio: boolean;
  file_size: number;
}

export function isTauriEnv(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

let ffmpegCapPromise: Promise<FfmpegCapabilities> | null = null;

export function checkFfmpegAvailable(): Promise<FfmpegCapabilities> {
  if (!isTauriEnv()) {
    return Promise.resolve({ available: false, version: "", hw_h264: null });
  }
  if (!ffmpegCapPromise) {
    ffmpegCapPromise = invoke<FfmpegCapabilities>("check_ffmpeg_available").catch(() => ({
      available: false,
      version: "",
      hw_h264: null,
    }));
  }
  return ffmpegCapPromise;
}

async function reportBgTask(
  id: string,
  label: string | null,
  progress?: number
): Promise<void> {
  try {
    const { useEditorStore } = await import("../stores/useEditorStore");
    const store = useEditorStore.getState();
    if (label === null) {
      store.removeBackgroundTask(id);
    } else {
      store.upsertBackgroundTask({ id, label, progress });
    }
  } catch {
    // Ignore outside app runtime
  }
}

function getExtension(name: string): string {
  const idx = name.lastIndexOf(".");
  return idx >= 0 ? name.slice(idx + 1).toLowerCase() : "";
}

function getBaseName(filePath: string): string {
  const parts = filePath.split(/[/\\]/);
  return parts[parts.length - 1] || filePath;
}

function detectKind(file: File): "video" | "audio" | "image" | null {
  const ext = getExtension(file.name);
  if (VIDEO_EXTS.has(ext)) return "video";
  if (AUDIO_EXTS.has(ext)) return "audio";
  if (IMAGE_EXTS.has(ext)) return "image";

  if (file.type.startsWith("video/")) return "video";
  if (file.type.startsWith("audio/")) return "audio";
  if (file.type.startsWith("image/")) return "image";
  return null;
}

function makeAssetId(index: number): string {
  return `asset-${Date.now().toString(36)}-${index}-${Math.random().toString(36).slice(2, 6)}`;
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
  return results;
}

function loadVideoMetadata(src: string): Promise<{
  ok: boolean;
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

    let settled = false;
    const finish = (res: {
      ok: boolean;
      duration: number;
      width: number;
      height: number;
      hasAudio: boolean;
    }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.onloadedmetadata = null;
      video.onerror = null;
      video.removeAttribute("src");
      video.load();
      resolve(res);
    };

    const timer = setTimeout(
      () => finish({ ok: false, duration: 10, width: 1920, height: 1080, hasAudio: true }),
      2800
    );

    video.onloadedmetadata = () => {
      const duration =
        Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 10;
      const width = video.videoWidth || 0;
      const height = video.videoHeight || 0;
      if (width === 0 || height === 0) {
        finish({ ok: false, duration, width: 1920, height: 1080, hasAudio: true });
        return;
      }

      const vAny = video as HTMLVideoElement & {
        mozHasAudio?: boolean;
        audioTracks?: { length: number };
      };
      let hasAudio = true;
      if (typeof vAny.mozHasAudio === "boolean") {
        hasAudio = vAny.mozHasAudio;
      } else if (vAny.audioTracks && typeof vAny.audioTracks.length === "number") {
        hasAudio = vAny.audioTracks.length > 0;
      }
      finish({ ok: true, duration, width, height, hasAudio });
    };

    video.onerror = () => {
      finish({ ok: false, duration: 10, width: 1920, height: 1080, hasAudio: true });
    };
  });
}

function loadAudioMetadata(src: string): Promise<{ ok: boolean; duration: number }> {
  return new Promise((resolve) => {
    const audio = document.createElement("audio");
    audio.preload = "metadata";
    audio.src = src;
    let settled = false;
    const finish = (res: { ok: boolean; duration: number }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      audio.onloadedmetadata = null;
      audio.onerror = null;
      audio.removeAttribute("src");
      audio.load();
      resolve(res);
    };
    const timer = setTimeout(() => finish({ ok: false, duration: 10 }), 2500);
    audio.onloadedmetadata = () => {
      const duration =
        Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 10;
      finish({ ok: true, duration });
    };
    audio.onerror = () => finish({ ok: false, duration: 10 });
  });
}

function loadImageMetadata(src: string): Promise<{ ok: boolean; width: number; height: number }> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () =>
      resolve({
        ok: true,
        width: img.naturalWidth || 1920,
        height: img.naturalHeight || 1080,
      });
    img.onerror = () => resolve({ ok: false, width: 1920, height: 1080 });
    img.src = src;
  });
}

// ============================================================================
// Non-blocking background queues (yield when live playback is active)
// ============================================================================

async function waitUntilNotPlaying(): Promise<void> {
  while (isLivePlaying()) {
    await new Promise((r) => setTimeout(r, 250));
  }
}

function createSerialQueue(yieldWhilePlaying: boolean) {
  const queue: Array<() => Promise<void>> = [];
  let running = false;

  const drain = async () => {
    while (queue.length > 0) {
      if (yieldWhilePlaying) {
        await waitUntilNotPlaying();
      }
      const job = queue.shift();
      if (!job) break;
      try {
        await job();
      } catch {
        // Ignore single job failure so queue keeps moving
      }
    }
    running = false;
  };

  return (job: () => Promise<void>) => {
    queue.push(job);
    if (!running) {
      running = true;
      void drain();
    }
  };
}

const enqueueJsThumbJob = createSerialQueue(true);
const enqueueWaveformJob = createSerialQueue(true);
const enqueueProxyJob = createSerialQueue(true);
const enqueueNativeThumbJob = createSerialQueue(true);

/**
 * Extracts evenly spaced low-res JPEG thumbnails from a video for Media Bin & Timeline filmstrip.
 * In browser mode: uses `preload="metadata"`, captures frame 0 immediately via `onFirstThumb`,
 * and yields while live preview is playing so thumbnails never starve playback.
 */
export function generateVideoThumbnails(
  src: string,
  duration: number,
  count = 6,
  onFirstThumb?: (thumb: string) => void
): Promise<string[]> {
  return new Promise((resolve) => {
    enqueueJsThumbJob(async () => {
      const thumbs = await extractVideoThumbnailsNow(src, duration, count, onFirstThumb);
      resolve(thumbs);
    });
  });
}

function extractVideoThumbnailsNow(
  src: string,
  duration: number,
  count: number,
  onFirstThumb?: (thumb: string) => void
): Promise<string[]> {
  return new Promise((resolve) => {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "metadata";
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
      clearTimeout(timeout);
      video.onloadedmetadata = null;
      video.onseeked = null;
      video.onerror = null;
      try {
        video.pause();
        video.removeAttribute("src");
        video.load();
      } catch {
        // ignore
      }
      resolve(thumbs);
    };

    const timeout = setTimeout(finish, 7000);

    const captureNext = async () => {
      if (settled) return;
      if (idx >= timestamps.length) {
        finish();
        return;
      }
      if (idx > 0 && isLivePlaying()) {
        await waitUntilNotPlaying();
        if (settled) return;
      }
      try {
        video.currentTime = Math.max(0, timestamps[idx]);
      } catch {
        finish();
      }
    };

    video.onseeked = () => {
      try {
        // Cover-crop onto 160x90 canvas so portrait/ultrawide videos look crisp
        const vw = video.videoWidth || 160;
        const vh = video.videoHeight || 90;
        const scale = Math.max(canvas.width / vw, canvas.height / vh);
        const dw = vw * scale;
        const dh = vh * scale;
        ctx.drawImage(video, (canvas.width - dw) / 2, (canvas.height - dh) / 2, dw, dh);
        const dataUrl = canvas.toDataURL("image/jpeg", 0.6);
        thumbs.push(dataUrl);
        if (idx === 0 && onFirstThumb) {
          onFirstThumb(dataUrl);
        }
      } catch {
        // Ignore cross-origin or blank frame errors
      }
      idx++;
      // Yield a tick between seeks so UI stays responsive
      setTimeout(() => void captureNext(), 16);
    };

    video.onloadedmetadata = () => {
      void captureNext();
    };

    video.onerror = () => {
      finish();
    };
  });
}

/**
 * Extracts normalized 0..1 audio waveform peaks.
 * - On Tauri: uses fast cached async Rust FFmpeg 1kHz mono PCM peak extractor (~30ms).
 * - On Browser: only decodes files <= 16 MB in a serialized idle queue so large videos never spike RAM.
 */
export function extractAudioWaveform(
  fileOrUrl: File | string,
  points = 96,
  nativePath?: string
): Promise<number[]> {
  return new Promise((resolve) => {
    enqueueWaveformJob(async () => {
      const wf = await extractAudioWaveformNow(fileOrUrl, points, nativePath);
      resolve(wf);
    });
  });
}

async function extractAudioWaveformNow(
  fileOrUrl: File | string,
  points: number,
  nativePath?: string
): Promise<number[]> {
  if (nativePath && isTauriEnv()) {
    try {
      const peaks = await invoke<number[]>("get_audio_waveform", {
        path: nativePath,
        points,
      });
      if (Array.isArray(peaks) && peaks.length > 0) {
        return peaks;
      }
    } catch {
      // Never fetch huge native video files into WebView RAM if FFmpeg failed
      return createFallbackWaveform(points);
    }
  }

  // Browser-only lightweight decode with strict memory cap
  if (typeof fileOrUrl === "string") {
    return createFallbackWaveform(points);
  }

  const maxDecodeBytes = fileOrUrl.type.startsWith("audio/")
    ? 16 * 1024 * 1024
    : 12 * 1024 * 1024;
  if (fileOrUrl.size > maxDecodeBytes) {
    return createFallbackWaveform(points);
  }

  try {
    const arrayBuffer = await fileOrUrl.arrayBuffer();
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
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
 * Schedules non-blocking native FFmpeg thumbnails, audio waveform peaks, and smart background
 * proxy generation (only when needed) without ever delaying asset appearance in Media Bin.
 */
function scheduleNativeEnrichment(
  assetId: string,
  displayName: string,
  probed: ProbedMediaResult,
  lowResProxy: boolean,
  onEnrich?: (assetId: string, patch: Partial<MediaAsset>) => void
): void {
  if (!onEnrich) return;

  // 1. Native FFmpeg video thumbnails (cached on disk, zero WebView decoder contention)
  if (probed.kind === "video") {
    enqueueNativeThumbJob(async () => {
      try {
        const thumbPaths = await invoke<string[]>("extract_video_thumbnails", {
          path: probed.playable_path,
          duration: probed.duration,
          count: 6,
        });
        if (Array.isArray(thumbPaths) && thumbPaths.length > 0) {
          const urls = thumbPaths.map((p) => convertFileSrc(p));
          onEnrich(assetId, { thumbnail: urls[0], thumbnails: urls });
          return;
        }
      } catch {
        // Fallback to JS thumbnailer if FFmpeg thumbnailing fails
      }
      if (probed.is_playable_now) {
        const src = probed.stream_url || convertFileSrc(probed.playable_path);
        const thumbs = await generateVideoThumbnails(src, probed.duration, 6, (first) => {
          onEnrich(assetId, { thumbnail: first });
        });
        if (thumbs.length > 0) {
          onEnrich(assetId, { thumbnail: thumbs[0], thumbnails: thumbs });
        }
      }
    });
  }

  // 2. Native FFmpeg fast 1kHz mono audio waveform
  if (probed.has_audio && (probed.kind === "video" || probed.kind === "audio")) {
    extractAudioWaveform("", 96, probed.original_path).then((wf) => {
      if (wf.length > 0) {
        onEnrich(assetId, { waveform: wf });
      }
    });
  }

  // 3. Background smart edit proxy (zero-B-frame short-GOP for smooth multi-layer playback & cuts)
  if (probed.needs_proxy) {
    enqueueProxyJob(async () => {
      const taskId = `proxy-${assetId}`;
      const label = lowResProxy
        ? `Building 540p edit proxy: ${displayName}`
        : `Optimizing edit proxy: ${displayName}`;
      void reportBgTask(taskId, label);
      try {
        const built = await invoke<ProxyBuildResult>("build_media_proxy", {
          path: probed.original_path,
          lowResProxy,
        });
        const proxyUrl = built.stream_url || convertFileSrc(built.playable_path);
        const patch: Partial<MediaAsset> = {
          src: proxyUrl,
          proxySrc: proxyUrl,
          isProxy: built.is_proxy,
          status: "ready",
        };
        if (probed.kind === "image") {
          patch.thumbnail = proxyUrl;
        }
        onEnrich(assetId, patch);
      } catch {
        onEnrich(assetId, {
          status: probed.is_playable_now ? "ready" : "error",
        });
      } finally {
        void reportBgTask(taskId, null);
      }
    });
  }
}

/**
 * Instant-import native filesystem paths in Tauri:
 * - Probes all files concurrently in <200ms (pure-Rust image headers + fast ffprobe).
 * - Returns MediaAssets immediately so Media Bin populates with zero stall.
 * - Generates thumbnails, audio waveforms, and optional proxies asynchronously in background.
 */
export async function ingestNativePaths(
  paths: string[],
  onEnrich?: (assetId: string, patch: Partial<MediaAsset>) => void,
  onStatus?: (message: string | null) => void,
  lowResProxy = false
): Promise<MediaAsset[]> {
  const validPaths = paths.filter((filePath) => {
    const ext = getExtension(getBaseName(filePath));
    return VIDEO_EXTS.has(ext) || AUDIO_EXTS.has(ext) || IMAGE_EXTS.has(ext);
  });

  if (validPaths.length === 0) {
    onStatus?.(null);
    return [];
  }

  if (validPaths.length > 1) {
    onStatus?.(`Probing ${validPaths.length} media files...`);
  }

  const probedList = await mapWithConcurrency(validPaths, 6, async (filePath, i): Promise<MediaAsset | null> => {
    const name = getBaseName(filePath);
    const ext = getExtension(name);
    const id = makeAssetId(i);

    try {
      const probed = await invoke<ProbedMediaResult>("probe_media_fast", {
        path: filePath,
        lowResProxy,
      });

      const src = probed.stream_url || convertFileSrc(probed.playable_path);
      const asset: MediaAsset = {
        id,
        name,
        kind: probed.kind,
        src,
        filePath: probed.original_path,
        format: probed.format || ext.toUpperCase(),
        codec: probed.video_codec || probed.audio_codec || undefined,
        isProxy: probed.is_proxy,
        proxySrc: probed.is_proxy ? src : undefined,
        status: probed.needs_proxy && !probed.is_playable_now ? "loading" : "ready",
        duration: probed.duration,
        width: probed.width,
        height: probed.height,
        hasAudio: probed.has_audio,
        fileSize: probed.file_size,
        thumbnail: probed.kind === "image" && probed.is_playable_now ? src : undefined,
      };

      scheduleNativeEnrichment(id, name, probed, lowResProxy, onEnrich);
      return asset;
    } catch {
      // Fallback: direct asset URL if ffprobe isn't installed
      const src = convertFileSrc(filePath);
      if (VIDEO_EXTS.has(ext)) {
        const meta = await loadVideoMetadata(src);
        if (!meta.ok) return null;
        if (onEnrich) {
          generateVideoThumbnails(src, meta.duration, 6, (first) => {
            onEnrich(id, { thumbnail: first });
          }).then((thumbs) => {
            if (thumbs.length > 0) onEnrich(id, { thumbnail: thumbs[0], thumbnails: thumbs });
          });
        }
        return {
          id,
          name,
          kind: "video",
          src,
          filePath,
          format: ext.toUpperCase(),
          status: "ready",
          duration: meta.duration,
          width: meta.width,
          height: meta.height,
          hasAudio: meta.hasAudio,
        };
      } else if (AUDIO_EXTS.has(ext)) {
        const meta = await loadAudioMetadata(src);
        if (!meta.ok) return null;
        return {
          id,
          name,
          kind: "audio",
          src,
          filePath,
          format: ext.toUpperCase(),
          status: "ready",
          duration: meta.duration,
          width: 0,
          height: 0,
          hasAudio: true,
        };
      } else if (IMAGE_EXTS.has(ext)) {
        const meta = await loadImageMetadata(src);
        if (!meta.ok) return null;
        return {
          id,
          name,
          kind: "image",
          src,
          filePath,
          format: ext.toUpperCase(),
          status: "ready",
          duration: 5,
          width: meta.width,
          height: meta.height,
          hasAudio: false,
          thumbnail: src,
        };
      }
      return null;
    }
  });

  onStatus?.(null);
  return probedList.filter((a): a is MediaAsset => a !== null);
}

/**
 * Opens the native Tauri multi-format file picker dialog and ingests selected files.
 * Returns null if the user cancelled or if not running in Tauri.
 */
export async function importMediaWithNativeDialog(
  onEnrich?: (assetId: string, patch: Partial<MediaAsset>) => void,
  onStatus?: (message: string | null) => void,
  lowResProxy = false
): Promise<MediaAsset[] | null> {
  if (!isTauriEnv()) return null;

  const selected = await openDialog({
    multiple: true,
    title: "Import Media",
    filters: [
      {
        name: "All Supported Media",
        extensions: [
          ...SUPPORTED_VIDEO_EXTS,
          ...SUPPORTED_AUDIO_EXTS,
          ...SUPPORTED_IMAGE_EXTS,
        ],
      },
      {
        name: "Video Files",
        extensions: [...SUPPORTED_VIDEO_EXTS],
      },
      {
        name: "Audio Files",
        extensions: [...SUPPORTED_AUDIO_EXTS],
      },
      {
        name: "Image Files",
        extensions: [...SUPPORTED_IMAGE_EXTS],
      },
    ],
  });

  if (!selected) return null;
  const paths = Array.isArray(selected) ? selected : [selected];
  if (paths.length === 0) return null;

  return ingestNativePaths(paths, onEnrich, onStatus, lowResProxy);
}

/**
 * Background conversion for browser File drops in Tauri whose codec isn't WebView-native.
 */
function scheduleDroppedFileTranscodeInTauri(
  file: File,
  assetId: string,
  onEnrich?: (assetId: string, patch: Partial<MediaAsset>) => void
): void {
  if (!isTauriEnv() || !onEnrich) return;
  enqueueProxyJob(async () => {
    const taskId = `drop-transcode-${assetId}`;
    void reportBgTask(taskId, `Converting ${file.name}...`);
    try {
      const buf = await file.arrayBuffer();
      const tempPath = await invoke<string>("write_temp_media_raw", new Uint8Array(buf), {
        headers: {
          "x-file-name": encodeURIComponent(file.name),
        },
      });
      const prepared = await invoke<PreparedMediaResult>("prepare_media_for_editing", {
        path: tempPath,
      });
      const playableUrl = prepared.stream_url || convertFileSrc(prepared.playable_path);
      onEnrich(assetId, {
        src: playableUrl,
        proxySrc: prepared.is_proxy ? playableUrl : undefined,
        filePath: prepared.original_path,
        isProxy: prepared.is_proxy,
        codec: prepared.video_codec || prepared.audio_codec || undefined,
        duration: prepared.duration,
        width: prepared.width,
        height: prepared.height,
        hasAudio: prepared.has_audio,
        status: "ready",
        ...(prepared.kind === "image" ? { thumbnail: playableUrl } : {}),
      });
      if (prepared.kind === "video") {
        const thumbPaths = await invoke<string[]>("extract_video_thumbnails", {
          path: prepared.playable_path,
          duration: prepared.duration,
          count: 6,
        }).catch(() => [] as string[]);
        if (thumbPaths.length > 0) {
          const urls = thumbPaths.map((p) => convertFileSrc(p));
          onEnrich(assetId, { thumbnail: urls[0], thumbnails: urls });
        }
      }
      if (prepared.has_audio) {
        const wf = await extractAudioWaveform("", 96, prepared.original_path);
        if (wf.length > 0) onEnrich(assetId, { waveform: wf });
      }
    } catch {
      onEnrich(assetId, { status: "error" });
    } finally {
      void reportBgTask(taskId, null);
    }
  });
}

/**
 * Concurrently ingests browser File objects (from drag-and-drop or <input type="file">).
 * Appears in Media Bin immediately with progressive thumbnails, waveforms, and background Tauri transcode.
 */
export async function ingestFiles(
  files: FileList | File[],
  onEnrich?: (assetId: string, patch: Partial<MediaAsset>) => void,
  onStatus?: (message: string | null) => void
): Promise<MediaAsset[]> {
  const fileArr = Array.from(files).filter((f) => detectKind(f) !== null);
  if (fileArr.length === 0) {
    onStatus?.(null);
    return [];
  }

  const results = await mapWithConcurrency(fileArr, 4, async (file, i): Promise<MediaAsset | null> => {
    const kind = detectKind(file);
    if (!kind) return null;

    const ext = getExtension(file.name).toUpperCase();
    const src = URL.createObjectURL(file);
    const id = makeAssetId(i);

    if (kind === "video") {
      const meta = await loadVideoMetadata(src);

      if (!meta.ok && isTauriEnv()) {
        URL.revokeObjectURL(src);
        scheduleDroppedFileTranscodeInTauri(file, id, onEnrich);
        return {
          id,
          name: file.name,
          kind: "video",
          src: "",
          format: ext || "VIDEO",
          status: "loading",
          duration: 10,
          width: 1920,
          height: 1080,
          hasAudio: true,
          fileSize: file.size,
        };
      }

      if (onEnrich) {
        generateVideoThumbnails(src, meta.duration, 6, (first) => {
          onEnrich(id, { thumbnail: first });
        }).then((thumbs) => {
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

      return {
        id,
        name: file.name,
        kind: "video",
        src,
        format: ext || "VIDEO",
        status: "ready",
        duration: meta.duration,
        width: meta.width,
        height: meta.height,
        hasAudio: meta.hasAudio,
        fileSize: file.size,
      };
    } else if (kind === "audio") {
      const meta = await loadAudioMetadata(src);

      if (!meta.ok && isTauriEnv()) {
        URL.revokeObjectURL(src);
        scheduleDroppedFileTranscodeInTauri(file, id, onEnrich);
        return {
          id,
          name: file.name,
          kind: "audio",
          src: "",
          format: ext || "AUDIO",
          status: "loading",
          duration: 10,
          width: 0,
          height: 0,
          hasAudio: true,
          fileSize: file.size,
        };
      }

      if (onEnrich) {
        extractAudioWaveform(file, 96).then((wf) => {
          onEnrich(id, { waveform: wf });
        });
      }

      return {
        id,
        name: file.name,
        kind: "audio",
        src,
        format: ext || "AUDIO",
        status: "ready",
        duration: meta.duration,
        width: 0,
        height: 0,
        hasAudio: true,
        fileSize: file.size,
      };
    } else {
      const meta = await loadImageMetadata(src);

      if (!meta.ok && isTauriEnv()) {
        URL.revokeObjectURL(src);
        scheduleDroppedFileTranscodeInTauri(file, id, onEnrich);
        return {
          id,
          name: file.name,
          kind: "image",
          src: "",
          format: ext || "IMAGE",
          status: "loading",
          duration: 5,
          width: 1920,
          height: 1080,
          hasAudio: false,
          fileSize: file.size,
        };
      }

      return {
        id,
        name: file.name,
        kind: "image",
        src,
        format: ext || "IMAGE",
        status: "ready",
        duration: 5,
        width: meta.width,
        height: meta.height,
        hasAudio: false,
        fileSize: file.size,
        thumbnail: src,
      };
    }
  });

  onStatus?.(null);
  return results.filter((a): a is MediaAsset => a !== null);
}

/**
 * Generates lightweight playable sample video + image assets in-memory
 * so the user can test editing, effects, trimming, splitting, and export immediately.
 */
export async function generateDemoAssets(
  onEnrich?: (assetId: string, patch: Partial<MediaAsset>) => void
): Promise<MediaAsset[]> {
  const results: MediaAsset[] = [];

  const createDemoVideo = async (
    name: string,
    palette: [string, string, string],
    label: string,
    durationSec = 2.5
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

          for (let k = 0; k < 4; k++) {
            const cx = canvas.width * (0.2 + 0.2 * k) + Math.sin(p * Math.PI * 2 + k) * 55;
            const cy = canvas.height * 0.5 + Math.cos(p * Math.PI * 2 + k * 1.4) * 70;
            ctx.beginPath();
            ctx.arc(cx, cy, 42 + k * 8, 0, Math.PI * 2);
            ctx.fillStyle = "rgba(255,255,255,0.12)";
            ctx.fill();
          }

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
        format: "WEBM",
        status: "ready",
        duration: durationSec,
        width: 640,
        height: 360,
        hasAudio: false,
        fileSize: blob.size,
      };

      if (onEnrich) {
        generateVideoThumbnails(src, durationSec, 5, (first) => {
          onEnrich(id, { thumbnail: first });
        }).then((thumbs) => {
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
      format: "PNG",
      status: "ready",
      duration: 5,
      width: 480,
      height: 180,
      hasAudio: false,
      thumbnail: imgUrl,
    });
  }

  const [v1, v2] = await Promise.all([
    createDemoVideo("Neon_Intro.webm", ["#0f172a", "#1d4ed8", "#7c3aed"], "SCENE 01 — NEON", 2.5),
    createDemoVideo("Sunset_Broll.webm", ["#451a03", "#c2410c", "#db2777"], "SCENE 02 — SUNSET", 2.5),
  ]);
  if (v1) results.unshift(v1);
  if (v2) results.splice(1, 0, v2);

  return results;
}
