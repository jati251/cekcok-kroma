use std::collections::hash_map::DefaultHasher;
use std::fs::{self, File};
use std::hash::{Hash, Hasher};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::ipc::{InvokeBody, Request};

static FFMPEG_BIN: OnceLock<String> = OnceLock::new();
static FFPROBE_BIN: OnceLock<String> = OnceLock::new();
static HW_H264_ENCODER: OnceLock<Option<&'static str>> = OnceLock::new();
static HW_HEVC_ENCODER: OnceLock<Option<&'static str>> = OnceLock::new();
static LAST_PRUNE_EPOCH_SECS: AtomicU64 = AtomicU64::new(0);

/// Creates a `std::process::Command` that never flashes a black console window on Windows.
pub fn silent_command(program: &str) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

fn probe_hw_encoder(ffmpeg: &str, candidates: &[&'static str]) -> Option<&'static str> {
    let encoders_out = silent_command(ffmpeg)
        .args(["-hide_banner", "-encoders"])
        .output()
        .ok()
        .filter(|o| o.status.success())?;
    let encoders_text = String::from_utf8_lossy(&encoders_out.stdout);

    for &enc in candidates {
        if !encoders_text.contains(enc) {
            continue;
        }
        // Verify the hardware driver/GPU actually initializes with a tiny 1-frame null encode
        let ok = silent_command(ffmpeg)
            .args([
                "-y",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=black:s=128x128:d=0.05",
                "-frames:v",
                "1",
                "-pix_fmt",
                "yuv420p",
                "-c:v",
                enc,
                "-f",
                "null",
                "-",
            ])
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        if ok {
            return Some(enc);
        }
    }
    None
}

pub fn detect_hw_h264_encoder(ffmpeg: &str) -> Option<&'static str> {
    *HW_H264_ENCODER.get_or_init(|| {
        #[cfg(target_os = "macos")]
        let candidates: &[&'static str] = &["h264_videotoolbox"];
        #[cfg(target_os = "windows")]
        let candidates: &[&'static str] = &["h264_nvenc", "h264_qsv", "h264_amf"];
        #[cfg(target_os = "linux")]
        let candidates: &[&'static str] = &["h264_nvenc", "h264_qsv"];
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
        let candidates: &[&'static str] = &[];

        probe_hw_encoder(ffmpeg, candidates)
    })
}

pub fn detect_hw_hevc_encoder(ffmpeg: &str) -> Option<&'static str> {
    *HW_HEVC_ENCODER.get_or_init(|| {
        #[cfg(target_os = "macos")]
        let candidates: &[&'static str] = &["hevc_videotoolbox"];
        #[cfg(target_os = "windows")]
        let candidates: &[&'static str] = &["hevc_nvenc", "hevc_qsv", "hevc_amf"];
        #[cfg(target_os = "linux")]
        let candidates: &[&'static str] = &["hevc_nvenc", "hevc_qsv"];
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
        let candidates: &[&'static str] = &[];

        probe_hw_encoder(ffmpeg, candidates)
    })
}

/// Appends optimal H.264 video encoder flags, preferring verified GPU hardware encoders
/// when `allow_hw` is true and falling back to fast software `libx264`.
/// Returns `true` if a hardware encoder was selected.
pub fn append_h264_encoder_args_opts(
    args: &mut Vec<String>,
    ffmpeg: &str,
    bitrate_k: &str,
    allow_hw: bool,
) -> bool {
    let hw = if allow_hw {
        detect_hw_h264_encoder(ffmpeg)
    } else {
        None
    };

    match hw {
        Some("h264_videotoolbox") => {
            args.extend([
                "-c:v".into(),
                "h264_videotoolbox".into(),
                "-b:v".into(),
                bitrate_k.into(),
                "-pix_fmt".into(),
                "yuv420p".into(),
                "-allow_sw".into(),
                "1".into(),
            ]);
            true
        }
        Some("h264_nvenc") => {
            args.extend([
                "-c:v".into(),
                "h264_nvenc".into(),
                "-preset".into(),
                "p4".into(),
                "-b:v".into(),
                bitrate_k.into(),
                "-pix_fmt".into(),
                "yuv420p".into(),
            ]);
            true
        }
        Some("h264_qsv") => {
            args.extend([
                "-c:v".into(),
                "h264_qsv".into(),
                "-preset".into(),
                "veryfast".into(),
                "-b:v".into(),
                bitrate_k.into(),
                "-pix_fmt".into(),
                "yuv420p".into(),
            ]);
            true
        }
        Some("h264_amf") => {
            args.extend([
                "-c:v".into(),
                "h264_amf".into(),
                "-quality".into(),
                "speed".into(),
                "-b:v".into(),
                bitrate_k.into(),
                "-pix_fmt".into(),
                "yuv420p".into(),
            ]);
            true
        }
        _ => {
            args.extend([
                "-c:v".into(),
                "libx264".into(),
                "-preset".into(),
                "veryfast".into(),
                "-b:v".into(),
                bitrate_k.into(),
                "-pix_fmt".into(),
                "yuv420p".into(),
            ]);
            false
        }
    }
}

#[allow(dead_code)]
pub fn append_h264_encoder_args(args: &mut Vec<String>, ffmpeg: &str, bitrate_k: &str) {
    append_h264_encoder_args_opts(args, ffmpeg, bitrate_k, true);
}

/// Appends optimal HEVC (H.265) video encoder flags, preferring verified GPU hardware encoders
/// when `allow_hw` is true and falling back to fast software `libx265`.
/// Returns `true` if a hardware encoder was selected.
pub fn append_hevc_encoder_args_opts(
    args: &mut Vec<String>,
    ffmpeg: &str,
    bitrate_k: &str,
    allow_hw: bool,
) -> bool {
    let hw = if allow_hw {
        detect_hw_hevc_encoder(ffmpeg)
    } else {
        None
    };

    match hw {
        Some("hevc_videotoolbox") => {
            args.extend([
                "-c:v".into(),
                "hevc_videotoolbox".into(),
                "-b:v".into(),
                bitrate_k.into(),
                "-pix_fmt".into(),
                "yuv420p".into(),
                "-tag:v".into(),
                "hvc1".into(),
            ]);
            true
        }
        Some("hevc_nvenc") => {
            args.extend([
                "-c:v".into(),
                "hevc_nvenc".into(),
                "-preset".into(),
                "p4".into(),
                "-b:v".into(),
                bitrate_k.into(),
                "-pix_fmt".into(),
                "yuv420p".into(),
                "-tag:v".into(),
                "hvc1".into(),
            ]);
            true
        }
        Some("hevc_qsv") => {
            args.extend([
                "-c:v".into(),
                "hevc_qsv".into(),
                "-preset".into(),
                "veryfast".into(),
                "-b:v".into(),
                bitrate_k.into(),
                "-pix_fmt".into(),
                "yuv420p".into(),
                "-tag:v".into(),
                "hvc1".into(),
            ]);
            true
        }
        Some("hevc_amf") => {
            args.extend([
                "-c:v".into(),
                "hevc_amf".into(),
                "-quality".into(),
                "speed".into(),
                "-b:v".into(),
                bitrate_k.into(),
                "-pix_fmt".into(),
                "yuv420p".into(),
                "-tag:v".into(),
                "hvc1".into(),
            ]);
            true
        }
        _ => {
            args.extend([
                "-c:v".into(),
                "libx265".into(),
                "-preset".into(),
                "veryfast".into(),
                "-b:v".into(),
                bitrate_k.into(),
                "-pix_fmt".into(),
                "yuv420p".into(),
                "-tag:v".into(),
                "hvc1".into(),
            ]);
            false
        }
    }
}

#[allow(dead_code)]
pub fn append_hevc_encoder_args(args: &mut Vec<String>, ffmpeg: &str, bitrate_k: &str) {
    append_hevc_encoder_args_opts(args, ffmpeg, bitrate_k, true);
}

fn locate_binary_uncached(name: &str) -> String {
    let mut candidates: Vec<PathBuf> = Vec::new();

    #[cfg(target_os = "windows")]
    let exe_name = format!("{}.exe", name);
    #[cfg(not(target_os = "windows"))]
    let exe_name = name.to_string();

    // 1. Check alongside app executable (supports portable/bundled ffmpeg)
    if let Ok(curr) = std::env::current_exe() {
        if let Some(dir) = curr.parent() {
            candidates.push(dir.join(&exe_name));
            candidates.push(dir.join("bin").join(&exe_name));
        }
    }

    // 2. Common platform installation directories (GUI apps often miss shell PATH updates)
    #[cfg(target_os = "windows")]
    {
        if let Ok(local_app) = std::env::var("LOCALAPPDATA") {
            candidates.push(
                PathBuf::from(&local_app)
                    .join("Microsoft")
                    .join("WinGet")
                    .join("Links")
                    .join(&exe_name),
            );
        }
        if let Ok(profile) = std::env::var("USERPROFILE") {
            candidates.push(
                PathBuf::from(&profile)
                    .join("scoop")
                    .join("shims")
                    .join(&exe_name),
            );
        }
        candidates.push(PathBuf::from(r"C:\ProgramData\chocolatey\bin").join(&exe_name));
        candidates.push(PathBuf::from(r"C:\ffmpeg\bin").join(&exe_name));
        candidates.push(PathBuf::from(r"C:\Program Files\ffmpeg\bin").join(&exe_name));
        candidates.push(PathBuf::from(r"C:\Program Files (x86)\ffmpeg\bin").join(&exe_name));
    }

    #[cfg(not(target_os = "windows"))]
    {
        candidates.push(PathBuf::from(format!("/opt/homebrew/bin/{}", name)));
        candidates.push(PathBuf::from(format!("/usr/local/bin/{}", name)));
        candidates.push(PathBuf::from(format!("/usr/bin/{}", name)));
    }

    for c in &candidates {
        if c.is_file() {
            return c.to_string_lossy().to_string();
        }
    }

    if silent_command(&exe_name)
        .arg("-version")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
    {
        return exe_name;
    }

    name.to_string()
}

/// Locate an executable (ffmpeg / ffprobe) with process-wide OnceLock caching
/// so media import and waveform generation never waste time re-spawning `-version`.
pub fn resolve_binary(name: &str) -> String {
    match name {
        "ffmpeg" => FFMPEG_BIN
            .get_or_init(|| locate_binary_uncached("ffmpeg"))
            .clone(),
        "ffprobe" => FFPROBE_BIN
            .get_or_init(|| locate_binary_uncached("ffprobe"))
            .clone(),
        other => locate_binary_uncached(other),
    }
}

const MAX_CACHE_BYTES: u64 = 1024 * 1024 * 1024; // 1 GB cap for temp media cache
const PRUNE_INTERVAL_SECS: u64 = 300; // prune at most once every 5 minutes

fn prune_cache_dir_if_needed(dir: &Path) {
    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let last = LAST_PRUNE_EPOCH_SECS.load(Ordering::Relaxed);
    if now_secs.saturating_sub(last) < PRUNE_INTERVAL_SECS {
        return;
    }
    if LAST_PRUNE_EPOCH_SECS
        .compare_exchange(last, now_secs, Ordering::SeqCst, Ordering::Relaxed)
        .is_err()
    {
        return;
    }

    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut files: Vec<(PathBuf, u64, SystemTime)> = Vec::new();
    let mut total_size: u64 = 0;

    for entry in entries.flatten() {
        let path = entry.path();
        if let Ok(meta) = entry.metadata() {
            if meta.is_file() {
                let len = meta.len();
                let modified = meta.modified().unwrap_or(UNIX_EPOCH);
                total_size = total_size.saturating_add(len);
                files.push((path, len, modified));
            }
        }
    }

    if total_size <= MAX_CACHE_BYTES {
        return;
    }

    files.sort_by_key(|(_, _, m)| *m);
    let target = (MAX_CACHE_BYTES * 3) / 4;
    for (path, len, _) in files {
        if total_size <= target {
            break;
        }
        if fs::remove_file(&path).is_ok() {
            total_size = total_size.saturating_sub(len);
        }
    }
}

pub fn cache_dir() -> Result<PathBuf, String> {
    let dir = std::env::temp_dir().join("cekcok-kroma-media-cache");
    fs::create_dir_all(&dir).map_err(|e| format!("Failed to create cache dir: {}", e))?;
    prune_cache_dir_if_needed(&dir);
    Ok(dir)
}

fn sanitize_filename(name: &str) -> String {
    name.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

pub fn hash_file_signature(path: &Path) -> u64 {
    let mut hasher = DefaultHasher::new();
    path.to_string_lossy().hash(&mut hasher);
    if let Ok(meta) = fs::metadata(path) {
        meta.len().hash(&mut hasher);
        if let Ok(modified) = meta.modified() {
            if let Ok(dur) = modified.duration_since(UNIX_EPOCH) {
                dur.as_secs().hash(&mut hasher);
            }
        }
    }
    hasher.finish()
}

/// Pure-Rust instant image header parser (PNG, JPEG, GIF, WebP, BMP) — takes <0.2ms
/// with zero subprocess spawn. Falls back to ffprobe for exotic image formats.
fn parse_image_dimensions_fast(path: &Path) -> Option<(u32, u32)> {
    let mut file = File::open(path).ok()?;
    let mut buf = [0u8; 65536];
    let n = file.read(&mut buf).ok()?;
    let data = &buf[..n];

    // PNG: 8-byte signature + IHDR chunk (width at 16..20, height at 20..24)
    if data.len() >= 24 && &data[0..8] == b"\x89PNG\r\n\x1a\n" {
        let w = u32::from_be_bytes([data[16], data[17], data[18], data[19]]);
        let h = u32::from_be_bytes([data[20], data[21], data[22], data[23]]);
        if w > 0 && h > 0 {
            return Some((w, h));
        }
    }

    // GIF: "GIF87a" or "GIF89a", width u16 LE at 6..8, height u16 LE at 8..10
    if data.len() >= 10 && (&data[0..6] == b"GIF87a" || &data[0..6] == b"GIF89a") {
        let w = u16::from_le_bytes([data[6], data[7]]) as u32;
        let h = u16::from_le_bytes([data[8], data[9]]) as u32;
        if w > 0 && h > 0 {
            return Some((w, h));
        }
    }

    // BMP: "BM", width i32 LE at 18..22, height i32 LE at 22..26
    if data.len() >= 26 && &data[0..2] == b"BM" {
        let w = i32::from_le_bytes([data[18], data[19], data[20], data[21]]).unsigned_abs();
        let h = i32::from_le_bytes([data[22], data[23], data[24], data[25]]).unsigned_abs();
        if w > 0 && h > 0 {
            return Some((w, h));
        }
    }

    // WebP: RIFF....WEBP
    if data.len() >= 30 && &data[0..4] == b"RIFF" && &data[8..12] == b"WEBP" {
        let chunk = &data[12..16];
        if chunk == b"VP8X" && data.len() >= 30 {
            let w = 1 + (data[24] as u32 | ((data[25] as u32) << 8) | ((data[26] as u32) << 16));
            let h = 1 + (data[27] as u32 | ((data[28] as u32) << 8) | ((data[29] as u32) << 16));
            return Some((w, h));
        } else if chunk == b"VP8 " && data.len() >= 30 {
            let w = (u16::from_le_bytes([data[26], data[27]]) & 0x3fff) as u32;
            let h = (u16::from_le_bytes([data[28], data[29]]) & 0x3fff) as u32;
            if w > 0 && h > 0 {
                return Some((w, h));
            }
        } else if chunk == b"VP8L" && data.len() >= 25 {
            let bits = u32::from_le_bytes([data[21], data[22], data[23], data[24]]);
            let w = (bits & 0x3fff) + 1;
            let h = ((bits >> 14) & 0x3fff) + 1;
            return Some((w, h));
        }
    }

    // JPEG: scan SOF0..SOF3 markers
    if data.len() >= 4 && data[0] == 0xFF && data[1] == 0xD8 {
        let mut i = 2;
        while i + 9 < data.len() {
            if data[i] != 0xFF {
                i += 1;
                continue;
            }
            while i < data.len() && data[i] == 0xFF {
                i += 1;
            }
            if i >= data.len() {
                break;
            }
            let marker = data[i];
            i += 1;
            if marker == 0xD9 || marker == 0xDA {
                break;
            }
            if i + 2 > data.len() {
                break;
            }
            let seg_len = u16::from_be_bytes([data[i], data[i + 1]]) as usize;
            if seg_len < 2 {
                break;
            }
            if matches!(
                marker,
                0xC0 | 0xC1 | 0xC2 | 0xC3 | 0xC5 | 0xC6 | 0xC7 | 0xC9 | 0xCA | 0xCB | 0xCD | 0xCE | 0xCF
            ) {
                if i + 7 <= data.len() {
                    let h = u16::from_be_bytes([data[i + 3], data[i + 4]]) as u32;
                    let w = u16::from_be_bytes([data[i + 5], data[i + 6]]) as u32;
                    if w > 0 && h > 0 {
                        return Some((w, h));
                    }
                }
                break;
            }
            i = i.saturating_add(seg_len);
        }
    }

    None
}

#[derive(serde::Serialize)]
pub struct FfmpegCapabilities {
    pub available: bool,
    pub version: String,
    pub hw_h264: Option<String>,
}

#[tauri::command]
pub async fn check_ffmpeg_available() -> FfmpegCapabilities {
    tauri::async_runtime::spawn_blocking(|| {
        let bin = resolve_binary("ffmpeg");
        match silent_command(&bin).arg("-version").output() {
            Ok(out) if out.status.success() => {
                let first_line = String::from_utf8_lossy(&out.stdout)
                    .lines()
                    .next()
                    .unwrap_or("ffmpeg")
                    .to_string();
                let hw_h264 = detect_hw_h264_encoder(&bin).map(|s| s.to_string());
                FfmpegCapabilities {
                    available: true,
                    version: first_line,
                    hw_h264,
                }
            }
            _ => FfmpegCapabilities {
                available: false,
                version: String::new(),
                hw_h264: None,
            },
        }
    })
    .await
    .unwrap_or(FfmpegCapabilities {
        available: false,
        version: String::new(),
        hw_h264: None,
    })
}

#[derive(serde::Serialize)]
pub struct PreparedMediaResult {
    pub original_path: String,
    pub playable_path: String,
    pub stream_url: String,
    pub is_proxy: bool,
    pub kind: String,
    pub format: String,
    pub video_codec: String,
    pub audio_codec: String,
    pub duration: f64,
    pub width: u32,
    pub height: u32,
    pub has_audio: bool,
    pub file_size: u64,
}

#[derive(serde::Serialize)]
pub struct ProbedMediaResult {
    pub original_path: String,
    pub playable_path: String,
    pub stream_url: String,
    pub is_proxy: bool,
    pub needs_proxy: bool,
    pub is_playable_now: bool,
    pub kind: String,
    pub format: String,
    pub video_codec: String,
    pub audio_codec: String,
    pub duration: f64,
    pub width: u32,
    pub height: u32,
    pub has_audio: bool,
    pub file_size: u64,
}

#[derive(serde::Serialize)]
pub struct ProxyBuildResult {
    pub original_path: String,
    pub playable_path: String,
    pub stream_url: String,
    pub is_proxy: bool,
}

/// Registers a local media file with the multi-threaded localhost HTTP Range server
/// and returns its streaming URL (bypasses WKWebView `asset://` IPC bottlenecks).
#[tauri::command]
pub fn get_media_stream_url(path: String) -> String {
    crate::media_server::register_path(Path::new(&path))
}

pub fn probe_has_audio(ffprobe: &str, path: &str) -> bool {
    let output = silent_command(ffprobe)
        .args([
            "-v",
            "error",
            "-select_streams",
            "a:0",
            "-show_entries",
            "stream=codec_type",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            path,
        ])
        .output();
    match output {
        Ok(o) => o.status.success() && !String::from_utf8_lossy(&o.stdout).trim().is_empty(),
        Err(_) => false,
    }
}

fn probe_media(ffprobe: &str, path: &str) -> (f64, u32, u32, bool, String, String) {
    let output = silent_command(ffprobe)
        .args([
            "-v",
            "error",
            "-probesize",
            "5000000",
            "-analyzeduration",
            "3000000",
            "-show_entries",
            "format=duration:stream=codec_type,codec_name,width,height",
            "-of",
            "json",
            path,
        ])
        .output()
        .ok()
        .filter(|o| o.status.success());

    let mut duration: f64 = 10.0;
    let mut video_codec = String::new();
    let mut audio_codec = String::new();
    let mut width: u32 = 1920;
    let mut height: u32 = 1080;

    if let Some(out) = output {
        if let Ok(json) = serde_json::from_slice::<serde_json::Value>(&out.stdout) {
            if let Some(d_str) = json
                .get("format")
                .and_then(|f| f.get("duration"))
                .and_then(|d| d.as_str())
            {
                if let Ok(d) = d_str.parse::<f64>() {
                    if d.is_finite() && d > 0.0 {
                        duration = d;
                    }
                }
            }

            if let Some(streams) = json.get("streams").and_then(|s| s.as_array()) {
                for stream in streams {
                    let ctype = stream
                        .get("codec_type")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let cname = stream
                        .get("codec_name")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .trim()
                        .to_lowercase();

                    if ctype == "video" && video_codec.is_empty() {
                        video_codec = cname;
                        if let Some(w) = stream.get("width").and_then(|v| v.as_u64()) {
                            if w > 0 {
                                width = w as u32;
                            }
                        }
                        if let Some(h) = stream.get("height").and_then(|v| v.as_u64()) {
                            if h > 0 {
                                height = h as u32;
                            }
                        }
                    } else if ctype == "audio" && audio_codec.is_empty() {
                        audio_codec = cname;
                    }
                }
            }
        }
    }

    let has_audio = !audio_codec.is_empty();
    (duration, width, height, has_audio, video_codec, audio_codec)
}

fn is_webview_native_video(ext: &str, vcodec: &str, acodec: &str) -> bool {
    let container_ok = matches!(ext, "mp4" | "m4v" | "webm" | "mov");
    if !container_ok {
        return false;
    }
    let v_ok = match ext {
        "webm" => matches!(vcodec, "vp8" | "vp9" | "av1"),
        _ => {
            #[cfg(target_os = "macos")]
            {
                // WKWebView on macOS natively decodes H.264 & HEVC via VideoToolbox
                matches!(
                    vcodec,
                    "h264" | "avc1" | "hevc" | "h265" | "hev1" | "hvc1" | "vp8" | "vp9"
                )
            }
            #[cfg(not(target_os = "macos"))]
            {
                matches!(vcodec, "h264" | "avc1" | "vp8" | "vp9")
            }
        }
    };
    let a_ok = acodec.is_empty()
        || matches!(
            acodec,
            "aac" | "mp3" | "opus" | "vorbis" | "flac" | "alac" | "pcm_s16le" | "pcm_s24le" | "pcm_f32le"
        );
    v_ok && a_ok
}

fn is_webview_native_audio(ext: &str) -> bool {
    matches!(ext, "mp3" | "wav" | "ogg" | "aac" | "m4a" | "flac" | "opus")
}

fn is_image_ext(ext: &str) -> bool {
    matches!(
        ext,
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "svg" | "bmp" | "avif" | "tiff" | "tif" | "heic" | "heif"
    )
}

fn is_audio_ext(ext: &str) -> bool {
    matches!(
        ext,
        "mp3"
            | "wav"
            | "ogg"
            | "aac"
            | "m4a"
            | "flac"
            | "opus"
            | "wma"
            | "aiff"
            | "aif"
            | "alac"
            | "ac3"
            | "dts"
            | "amr"
            | "mka"
    )
}

fn expected_proxy_path(path: &Path, kind: &str, low_res_proxy: bool) -> Result<PathBuf, String> {
    let sig = hash_file_signature(path);
    let dir = cache_dir()?;
    match kind {
        "image" => Ok(dir.join(format!("img_{:x}.png", sig))),
        "audio" => Ok(dir.join(format!("audio_{:x}.m4a", sig))),
        _ => {
            if low_res_proxy {
                Ok(dir.join(format!("proxy540_nob_{:x}.mp4", sig)))
            } else {
                Ok(dir.join(format!("edit720_nob_{:x}.mp4", sig)))
            }
        }
    }
}

/// Determines whether a video needs a background proxy.
/// Native hardware-decodable videos (`is_webview_native_video`) decode directly on GPU
/// (VideoToolbox on macOS, Media Foundation on Windows) and return `false` by default
/// (zero background transcoding on import), unless `low_res_proxy` is explicitly enabled
/// or the file is not natively decodable.
fn wants_edit_proxy(
    width: u32,
    height: u32,
    ext: &str,
    video_codec: &str,
    audio_codec: &str,
    low_res_proxy: bool,
) -> bool {
    let is_native = is_webview_native_video(ext, video_codec, audio_codec);
    if !is_native {
        return true;
    }
    if low_res_proxy {
        return width > 960 || height > 540 || !matches!(video_codec, "h264" | "avc1");
    }
    false
}

/// Instant non-blocking media probe (<30ms for video/audio, <1ms for common images).
/// Never runs FFmpeg transcoding — reports whether a background proxy is needed or already cached.
fn probe_media_fast_sync(path_str: String, low_res_proxy: bool) -> Result<ProbedMediaResult, String> {
    let path = PathBuf::from(&path_str);
    if !path.exists() {
        return Err(format!("Media file not found: {}", path_str));
    }

    let file_size = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    let format_label = ext.to_uppercase();

    // Fast path for images: pure-Rust header read (no subprocess spawn)
    if is_image_ext(&ext) {
        let needs_convert = matches!(ext.as_str(), "tiff" | "tif" | "heic" | "heif" | "bmp");
        let cached = expected_proxy_path(&path, "image", false).ok();
        let cached_exists = cached.as_ref().map(|p| p.exists()).unwrap_or(false);

        let (playable_path, is_proxy, needs_proxy, is_playable_now) = if needs_convert {
            if cached_exists {
                (cached.unwrap().to_string_lossy().to_string(), true, false, true)
            } else {
                (path_str.clone(), false, true, false)
            }
        } else {
            (path_str.clone(), false, false, true)
        };

        let (width, height) = parse_image_dimensions_fast(&path).unwrap_or_else(|| {
            let ffprobe = resolve_binary("ffprobe");
            let (_, w, h, _, _, _) = probe_media(&ffprobe, &playable_path);
            (w, h)
        });

        let stream_url = crate::media_server::register_path(Path::new(&playable_path));
        return Ok(ProbedMediaResult {
            original_path: path_str,
            playable_path,
            stream_url,
            is_proxy,
            needs_proxy,
            is_playable_now,
            kind: "image".to_string(),
            format: format_label,
            video_codec: ext,
            audio_codec: String::new(),
            duration: 5.0,
            width,
            height,
            has_audio: false,
            file_size,
        });
    }

    let ffprobe = resolve_binary("ffprobe");
    let (duration, width, height, has_audio, video_codec, audio_codec) =
        probe_media(&ffprobe, &path_str);

    // Audio-only handling
    if is_audio_ext(&ext) || (video_codec.is_empty() && has_audio) {
        let native_ok = is_webview_native_audio(&ext);
        let cached = expected_proxy_path(&path, "audio", false).ok();
        let cached_exists = cached.as_ref().map(|p| p.exists()).unwrap_or(false);

        let (playable_path, is_proxy, needs_proxy, is_playable_now) = if native_ok {
            (path_str.clone(), false, false, true)
        } else if cached_exists {
            (cached.unwrap().to_string_lossy().to_string(), true, false, true)
        } else {
            (path_str.clone(), false, true, false)
        };

        let stream_url = crate::media_server::register_path(Path::new(&playable_path));
        return Ok(ProbedMediaResult {
            original_path: path_str,
            playable_path,
            stream_url,
            is_proxy,
            needs_proxy,
            is_playable_now,
            kind: "audio".to_string(),
            format: format_label,
            video_codec: String::new(),
            audio_codec,
            duration,
            width: 0,
            height: 0,
            has_audio: true,
            file_size,
        });
    }

    // Video handling
    let native_ok = is_webview_native_video(&ext, &video_codec, &audio_codec);
    let wants_edit = wants_edit_proxy(width, height, &ext, &video_codec, &audio_codec, low_res_proxy);
    let needs_any_proxy = !native_ok || wants_edit;

    if !needs_any_proxy {
        let stream_url = crate::media_server::register_path(Path::new(&path_str));
        return Ok(ProbedMediaResult {
            original_path: path_str.clone(),
            playable_path: path_str,
            stream_url,
            is_proxy: false,
            needs_proxy: false,
            is_playable_now: true,
            kind: "video".to_string(),
            format: format_label,
            video_codec,
            audio_codec,
            duration,
            width,
            height,
            has_audio,
            file_size,
        });
    }

    let cached = expected_proxy_path(&path, "video", low_res_proxy).ok();
    if let Some(cp) = cached {
        if cp.exists() {
            let cp_str = cp.to_string_lossy().to_string();
            let stream_url = crate::media_server::register_path(&cp);
            return Ok(ProbedMediaResult {
                original_path: path_str,
                playable_path: cp_str,
                stream_url,
                is_proxy: true,
                needs_proxy: false,
                is_playable_now: true,
                kind: "video".to_string(),
                format: format_label,
                video_codec,
                audio_codec,
                duration,
                width,
                height,
                has_audio,
                file_size,
            });
        }
    }

    let stream_url = crate::media_server::register_path(Path::new(&path_str));
    Ok(ProbedMediaResult {
        original_path: path_str.clone(),
        playable_path: path_str,
        stream_url,
        is_proxy: false,
        needs_proxy: true,
        is_playable_now: native_ok,
        kind: "video".to_string(),
        format: format_label,
        video_codec,
        audio_codec,
        duration,
        width,
        height,
        has_audio,
        file_size,
    })
}

#[tauri::command]
pub async fn probe_media_fast(
    path: String,
    low_res_proxy: Option<bool>,
) -> Result<ProbedMediaResult, String> {
    let use_low_res = low_res_proxy.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || probe_media_fast_sync(path, use_low_res))
        .await
        .map_err(|e| e.to_string())?
}

fn prepare_media_sync(path_str: String, low_res_proxy: bool) -> Result<PreparedMediaResult, String> {
    let path = PathBuf::from(&path_str);
    if !path.exists() {
        return Err(format!("Media file not found: {}", path_str));
    }

    let file_size = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    let format_label = ext.to_uppercase();

    let ffprobe = resolve_binary("ffprobe");
    let ffmpeg = resolve_binary("ffmpeg");

    // Image handling
    if is_image_ext(&ext) {
        let needs_convert = matches!(ext.as_str(), "tiff" | "tif" | "heic" | "heif" | "bmp");
        let mut playable_path = path_str.clone();
        let mut is_proxy = false;

        if needs_convert {
            let out_path = expected_proxy_path(&path, "image", false)?;
            if !out_path.exists() {
                let tmp_path = out_path.with_extension("tmp.png");
                let status = silent_command(&ffmpeg)
                    .args(["-y", "-i", &path_str, "-frames:v", "1"])
                    .arg(&tmp_path)
                    .output();
                if let Ok(o) = status {
                    if o.status.success() && tmp_path.exists() {
                        let _ = fs::rename(&tmp_path, &out_path);
                        playable_path = out_path.to_string_lossy().to_string();
                        is_proxy = true;
                    } else {
                        let _ = fs::remove_file(&tmp_path);
                    }
                }
            } else {
                playable_path = out_path.to_string_lossy().to_string();
                is_proxy = true;
            }
        }

        let (width, height) = parse_image_dimensions_fast(Path::new(&playable_path)).unwrap_or_else(|| {
            let (_, w, h, _, _, _) = probe_media(&ffprobe, &playable_path);
            (w, h)
        });
        let stream_url = crate::media_server::register_path(Path::new(&playable_path));
        return Ok(PreparedMediaResult {
            original_path: path_str,
            playable_path,
            stream_url,
            is_proxy,
            kind: "image".to_string(),
            format: format_label,
            video_codec: ext,
            audio_codec: String::new(),
            duration: 5.0,
            width,
            height,
            has_audio: false,
            file_size,
        });
    }

    let (duration, width, height, has_audio, video_codec, audio_codec) =
        probe_media(&ffprobe, &path_str);

    // Audio-only handling
    if is_audio_ext(&ext) || (video_codec.is_empty() && has_audio) {
        let mut playable_path = path_str.clone();
        let mut is_proxy = false;

        if !is_webview_native_audio(&ext) {
            let out_path = expected_proxy_path(&path, "audio", false)?;
            if !out_path.exists() {
                let tmp_path = out_path.with_extension("tmp.m4a");
                let output = silent_command(&ffmpeg)
                    .args([
                        "-y",
                        "-i",
                        &path_str,
                        "-vn",
                        "-c:a",
                        "aac",
                        "-b:a",
                        "192k",
                        "-movflags",
                        "+faststart",
                    ])
                    .arg(&tmp_path)
                    .output()
                    .map_err(|e| format!("FFmpeg failed to convert audio: {}", e))?;

                if !output.status.success() {
                    let _ = fs::remove_file(&tmp_path);
                    return Err(format!(
                        "FFmpeg audio conversion failed: {}",
                        String::from_utf8_lossy(&output.stderr)
                    ));
                }
                let _ = fs::rename(&tmp_path, &out_path);
            }
            playable_path = out_path.to_string_lossy().to_string();
            is_proxy = true;
        }

        let stream_url = crate::media_server::register_path(Path::new(&playable_path));
        return Ok(PreparedMediaResult {
            original_path: path_str,
            playable_path,
            stream_url,
            is_proxy,
            kind: "audio".to_string(),
            format: format_label,
            video_codec: String::new(),
            audio_codec,
            duration,
            width: 0,
            height: 0,
            has_audio: true,
            file_size,
        });
    }

    let wants_edit = wants_edit_proxy(width, height, &ext, &video_codec, &audio_codec, low_res_proxy);

    if !wants_edit && is_webview_native_video(&ext, &video_codec, &audio_codec) {
        let stream_url = crate::media_server::register_path(Path::new(&path_str));
        return Ok(PreparedMediaResult {
            original_path: path_str.clone(),
            playable_path: path_str,
            stream_url,
            is_proxy: false,
            kind: "video".to_string(),
            format: format_label,
            video_codec,
            audio_codec,
            duration,
            width,
            height,
            has_audio,
            file_size,
        });
    }

    let out_path = expected_proxy_path(&path, "video", low_res_proxy)?;
    if !out_path.exists() {
        let tmp_path = out_path.with_extension("tmp.mp4");
        // Direct-remux non-native H.264 containers (e.g. MKV -> MP4) when low-res proxy is not requested
        let can_remux_video = !low_res_proxy && matches!(video_codec.as_str(), "h264" | "avc1");
        let mut remux_ok = false;

        if can_remux_video {
            let mut args = vec![
                "-y".to_string(),
                "-i".to_string(),
                path_str.clone(),
                "-map".to_string(),
                "0:v:0".to_string(),
                "-map".to_string(),
                "0:a:0?".to_string(),
                "-c:v".to_string(),
                "copy".to_string(),
            ];
            if has_audio {
                let copy_audio = matches!(audio_codec.as_str(), "aac" | "mp3");
                if copy_audio {
                    args.extend(["-c:a".to_string(), "copy".to_string()]);
                } else {
                    args.extend([
                        "-c:a".to_string(),
                        "aac".to_string(),
                        "-b:a".to_string(),
                        "192k".to_string(),
                    ]);
                }
            } else {
                args.push("-an".to_string());
            }
            args.extend([
                "-movflags".to_string(),
                "+faststart".to_string(),
                tmp_path.to_string_lossy().to_string(),
            ]);

            if let Ok(o) = silent_command(&ffmpeg).args(&args).output() {
                if o.status.success() && tmp_path.exists() {
                    let _ = fs::rename(&tmp_path, &out_path);
                    remux_ok = true;
                } else {
                    let _ = fs::remove_file(&tmp_path);
                }
            }
        }

        if !remux_ok {
            let vf = if low_res_proxy {
                "scale='min(960,iw)':-2".to_string()
            } else {
                "scale='min(1280,iw)':-2".to_string()
            };

            let run_proxy_transcode = |allow_hw: bool| -> Result<std::process::Output, String> {
                let mut args = vec![
                    "-y".to_string(),
                    "-threads".to_string(),
                    "2".to_string(),
                    "-i".to_string(),
                    path_str.clone(),
                    "-map".to_string(),
                    "0:v:0".to_string(),
                    "-map".to_string(),
                    "0:a:0?".to_string(),
                ];

                let hw_enc = if allow_hw {
                    detect_hw_h264_encoder(&ffmpeg)
                } else {
                    None
                };

                if let Some(enc) = hw_enc {
                    args.extend([
                        "-c:v".to_string(),
                        enc.to_string(),
                        "-b:v".to_string(),
                        if low_res_proxy { "1800k" } else { "3200k" }.to_string(),
                        "-g".to_string(),
                        "15".to_string(),
                        "-bf".to_string(),
                        "0".to_string(),
                        "-pix_fmt".to_string(),
                        "yuv420p".to_string(),
                        "-vf".to_string(),
                        vf.clone(),
                    ]);
                    if enc == "h264_videotoolbox" {
                        args.extend(["-allow_sw".to_string(), "1".to_string()]);
                    }
                } else {
                    let crf = if low_res_proxy { "25" } else { "22" };
                    args.extend([
                        "-c:v".to_string(),
                        "libx264".to_string(),
                        "-preset".to_string(),
                        "ultrafast".to_string(),
                        "-tune".to_string(),
                        "fastdecode".to_string(),
                        "-crf".to_string(),
                        crf.to_string(),
                        "-g".to_string(),
                        "15".to_string(),
                        "-bf".to_string(),
                        "0".to_string(),
                        "-pix_fmt".to_string(),
                        "yuv420p".to_string(),
                        "-vf".to_string(),
                        vf.clone(),
                    ]);
                }
                if has_audio {
                    args.extend([
                        "-c:a".to_string(),
                        "aac".to_string(),
                        "-b:a".to_string(),
                        "128k".to_string(),
                    ]);
                } else {
                    args.push("-an".to_string());
                }
                args.extend([
                    "-movflags".to_string(),
                    "+faststart".to_string(),
                    tmp_path.to_string_lossy().to_string(),
                ]);

                silent_command(&ffmpeg)
                    .args(&args)
                    .output()
                    .map_err(|e| format!("Failed to launch FFmpeg: {}", e))
            };

            let mut output = run_proxy_transcode(true)?;
            if !output.status.success() && detect_hw_h264_encoder(&ffmpeg).is_some() {
                let _ = fs::remove_file(&tmp_path);
                output = run_proxy_transcode(false)?;
            }

            if !output.status.success() {
                let _ = fs::remove_file(&tmp_path);
                let err_tail: String = String::from_utf8_lossy(&output.stderr)
                    .lines()
                    .rev()
                    .take(6)
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                    .collect::<Vec<_>>()
                    .join("\n");
                return Err(format!("FFmpeg proxy transcode failed:\n{}", err_tail));
            }
            let _ = fs::rename(&tmp_path, &out_path);
        }
    }

    let out_str = out_path.to_string_lossy().to_string();
    let stream_url = crate::media_server::register_path(&out_path);
    Ok(PreparedMediaResult {
        original_path: path_str,
        playable_path: out_str,
        stream_url,
        is_proxy: true,
        kind: "video".to_string(),
        format: format_label,
        video_codec,
        audio_codec,
        duration,
        width,
        height,
        has_audio,
        file_size,
    })
}

#[tauri::command]
pub async fn prepare_media_for_editing(
    path: String,
    low_res_proxy: Option<bool>,
) -> Result<PreparedMediaResult, String> {
    let use_low_res = low_res_proxy.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || prepare_media_sync(path, use_low_res))
        .await
        .map_err(|e| e.to_string())?
}

/// Builds an edit-ready proxy asynchronously in the background after instant probe.
#[tauri::command]
pub async fn build_media_proxy(
    path: String,
    low_res_proxy: Option<bool>,
) -> Result<ProxyBuildResult, String> {
    let use_low_res = low_res_proxy.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        let prepared = prepare_media_sync(path, use_low_res)?;
        Ok(ProxyBuildResult {
            original_path: prepared.original_path,
            playable_path: prepared.playable_path,
            stream_url: prepared.stream_url,
            is_proxy: prepared.is_proxy,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Extracts cached low-res JPEG thumbnails via fast input-side FFmpeg keyframe seeking.
/// Returns local filesystem paths (served via `convertFileSrc`) so zero base64 blobs
/// sit in JS memory and repeated imports hit disk cache instantly.
#[tauri::command]
pub async fn extract_video_thumbnails(
    path: String,
    duration: f64,
    count: Option<usize>,
) -> Result<Vec<String>, String> {
    let n = count.unwrap_or(6).clamp(1, 12);
    tauri::async_runtime::spawn_blocking(move || {
        let src_path = PathBuf::from(&path);
        if !src_path.exists() {
            return Err("Video file not found".to_string());
        }

        let dir = cache_dir()?;
        let sig = hash_file_signature(&src_path);
        let ffmpeg = resolve_binary("ffmpeg");
        let safe_dur = duration.max(0.2);

        let jobs: Vec<(usize, f64, PathBuf)> = (0..n)
            .map(|i| {
                let ts = (((i as f64) + 0.5) / (n as f64) * safe_dur)
                    .min((safe_dur - 0.05).max(0.0))
                    .max(0.0);
                let out = dir.join(format!("thumb_{:x}_{}_{}.jpg", sig, n, i));
                (i, ts, out)
            })
            .collect();

        // Extract missing thumbnails with bounded concurrency (up to 2 parallel ffmpeg seeks)
        let missing: Vec<&(usize, f64, PathBuf)> =
            jobs.iter().filter(|(_, _, p)| !p.exists()).collect();

        if !missing.is_empty() {
            for chunk in missing.chunks(2) {
                std::thread::scope(|s| {
                    for (_, ts, out_path) in chunk {
                        let ffmpeg_ref = &ffmpeg;
                        let path_ref = &path;
                        s.spawn(move || {
                            let ts_str = format!("{:.3}", ts);
                            let tmp_path = out_path.with_extension("tmp.jpg");
                            // Fast keyframe-only seek first to minimize CPU decode work
                            let fast_ok = silent_command(ffmpeg_ref)
                                .args([
                                    "-y",
                                    "-v",
                                    "error",
                                    "-skip_frame",
                                    "nokey",
                                    "-ss",
                                    &ts_str,
                                    "-noaccurate_seek",
                                    "-i",
                                    path_ref,
                                    "-an",
                                    "-sn",
                                    "-dn",
                                    "-frames:v",
                                    "1",
                                    "-vf",
                                    "scale=160:90:force_original_aspect_ratio=increase,crop=160:90",
                                    "-q:v",
                                    "6",
                                    "-threads",
                                    "1",
                                ])
                                .arg(&tmp_path)
                                .output()
                                .map(|o| o.status.success() && tmp_path.exists())
                                .unwrap_or(false);

                            if fast_ok {
                                let _ = fs::rename(&tmp_path, out_path);
                                return;
                            }
                            let _ = fs::remove_file(&tmp_path);

                            // Fallback without -skip_frame nokey if seek landed past the last keyframe
                            let fallback_ok = silent_command(ffmpeg_ref)
                                .args([
                                    "-y",
                                    "-v",
                                    "error",
                                    "-ss",
                                    &ts_str,
                                    "-noaccurate_seek",
                                    "-i",
                                    path_ref,
                                    "-an",
                                    "-sn",
                                    "-dn",
                                    "-frames:v",
                                    "1",
                                    "-vf",
                                    "scale=160:90:force_original_aspect_ratio=increase,crop=160:90",
                                    "-q:v",
                                    "6",
                                    "-threads",
                                    "1",
                                ])
                                .arg(&tmp_path)
                                .output()
                                .map(|o| o.status.success() && tmp_path.exists())
                                .unwrap_or(false);

                            if fallback_ok {
                                let _ = fs::rename(&tmp_path, out_path);
                            } else {
                                let _ = fs::remove_file(&tmp_path);
                            }
                        });
                    }
                });
            }
        }

        let mut results = Vec::with_capacity(n);
        for (_, _, out_path) in jobs {
            if out_path.exists() {
                results.push(out_path.to_string_lossy().to_string());
            }
        }
        Ok(results)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Reveals a file in Finder (macOS), Explorer (Windows), or default file manager (Linux).
#[tauri::command]
pub async fn reveal_in_folder(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = PathBuf::from(&path);
        if !p.exists() {
            return Err(format!("Path does not exist: {}", path));
        }

        #[cfg(target_os = "macos")]
        {
            Command::new("open")
                .args(["-R", &path])
                .spawn()
                .map_err(|e| format!("Failed to reveal in Finder: {}", e))?;
        }

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            let win_path = path.replace('/', "\\");
            Command::new("explorer")
                .raw_arg(format!("/select,\"{}\"", win_path))
                .spawn()
                .map_err(|e| format!("Failed to reveal in Explorer: {}", e))?;
        }

        #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
        {
            let target = p
                .parent()
                .map(|d| d.to_string_lossy().to_string())
                .unwrap_or(path);
            Command::new("xdg-open")
                .arg(&target)
                .spawn()
                .map_err(|e| format!("Failed to open folder: {}", e))?;
        }

        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Safely removes temporary files created inside our cache directory (e.g. export text overlay PNGs).
#[tauri::command]
pub async fn cleanup_temp_files(paths: Vec<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Ok(base) = cache_dir() else {
            return Ok(());
        };
        let Ok(canon_base) = fs::canonicalize(&base) else {
            return Ok(());
        };
        for p_str in paths {
            let p = PathBuf::from(&p_str);
            if let Ok(canon_p) = fs::canonicalize(&p) {
                if canon_p.starts_with(&canon_base) && canon_p.is_file() {
                    let _ = fs::remove_file(&canon_p);
                }
            }
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Receives raw binary bytes over Tauri v2 IPC (zero JSON serialization overhead)
/// and writes them into the temp cache directory, returning the saved path.
#[tauri::command]
pub async fn write_temp_media_raw(request: Request<'_>) -> Result<String, String> {
    let raw_name = request
        .headers()
        .get("x-file-name")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("temp_media.bin")
        .to_string();

    let bytes = match request.body() {
        InvokeBody::Raw(data) => data.clone(),
        InvokeBody::Json(_) => {
            return Err("Expected raw binary body for write_temp_media_raw".to_string())
        }
    };

    tauri::async_runtime::spawn_blocking(move || {
        let mut hasher = DefaultHasher::new();
        raw_name.hash(&mut hasher);
        bytes.len().hash(&mut hasher);
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        stamp.hash(&mut hasher);

        let safe_name = sanitize_filename(&raw_name);
        let target = cache_dir()?.join(format!("raw_{:x}_{}", hasher.finish(), safe_name));
        fs::write(&target, &bytes).map_err(|e| format!("Failed to write temp media: {}", e))?;
        Ok(target.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(serde::Deserialize)]
pub struct TranscodeExportRequest {
    pub input_path: String,
    pub output_path: String,
    pub format: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub bitrate_mbps: f64,
}

#[derive(serde::Serialize)]
pub struct TranscodeExportResult {
    pub output_path: String,
    pub file_size: u64,
}

#[tauri::command]
pub async fn transcode_exported_video(
    req: TranscodeExportRequest,
) -> Result<TranscodeExportResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let ffmpeg = resolve_binary("ffmpeg");
        let bitrate_k = format!("{}k", (req.bitrate_mbps.max(1.0) * 1000.0).round() as u32);
        let fps_str = req.fps.clamp(12, 120).to_string();
        let w = (req.width.max(16) / 2) * 2;
        let h = (req.height.max(16) / 2) * 2;
        let scale_vf = format!("scale={}:{}:flags=lanczos", w, h);

        let build_args = |allow_hw: bool| -> Result<(Vec<String>, bool), String> {
            let mut args: Vec<String> = vec![
                "-y".into(),
                "-threads".into(),
                "0".into(),
                "-i".into(),
                req.input_path.clone(),
            ];
            let mut used_hw = false;

            match req.format.as_str() {
                "mp4-h264" | "mov-h264" => {
                    args.extend(["-vf".into(), scale_vf.clone(), "-r".into(), fps_str.clone()]);
                    used_hw = append_h264_encoder_args_opts(&mut args, &ffmpeg, &bitrate_k, allow_hw);
                    args.extend([
                        "-c:a".into(),
                        "aac".into(),
                        "-b:a".into(),
                        "192k".into(),
                        "-movflags".into(),
                        "+faststart".into(),
                    ]);
                }
                "mp4-h265" => {
                    args.extend(["-vf".into(), scale_vf.clone(), "-r".into(), fps_str.clone()]);
                    used_hw = append_hevc_encoder_args_opts(&mut args, &ffmpeg, &bitrate_k, allow_hw);
                    args.extend([
                        "-c:a".into(),
                        "aac".into(),
                        "-b:a".into(),
                        "192k".into(),
                        "-movflags".into(),
                        "+faststart".into(),
                    ]);
                }
                "mov-prores" => {
                    args.extend([
                        "-vf".into(),
                        scale_vf.clone(),
                        "-r".into(),
                        fps_str.clone(),
                        "-c:v".into(),
                        "prores_ks".into(),
                        "-profile:v".into(),
                        "2".into(),
                        "-pix_fmt".into(),
                        "yuv422p10le".into(),
                        "-c:a".into(),
                        "pcm_s16le".into(),
                    ]);
                }
                "mkv-h264" => {
                    args.extend(["-vf".into(), scale_vf.clone(), "-r".into(), fps_str.clone()]);
                    used_hw = append_h264_encoder_args_opts(&mut args, &ffmpeg, &bitrate_k, allow_hw);
                    args.extend(["-c:a".into(), "aac".into(), "-b:a".into(), "192k".into()]);
                }
                "webm-vp9" => {
                    args.extend([
                        "-vf".into(),
                        scale_vf.clone(),
                        "-r".into(),
                        fps_str.clone(),
                        "-c:v".into(),
                        "libvpx-vp9".into(),
                        "-b:v".into(),
                        bitrate_k.clone(),
                        "-deadline".into(),
                        "good".into(),
                        "-cpu-used".into(),
                        "2".into(),
                        "-c:a".into(),
                        "libopus".into(),
                        "-b:a".into(),
                        "160k".into(),
                    ]);
                }
                "avi-mpeg4" => {
                    args.extend([
                        "-vf".into(),
                        scale_vf.clone(),
                        "-r".into(),
                        fps_str.clone(),
                        "-c:v".into(),
                        "mpeg4".into(),
                        "-b:v".into(),
                        bitrate_k.clone(),
                        "-c:a".into(),
                        "libmp3lame".into(),
                        "-b:a".into(),
                        "192k".into(),
                    ]);
                }
                "gif" => {
                    let gif_fps = req.fps.min(15);
                    let gif_w = w.min(720);
                    let filter = format!(
                        "fps={},scale={}:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=256[p];[s1][p]paletteuse=dither=bayer",
                        gif_fps, gif_w
                    );
                    args.extend(["-vf".into(), filter, "-an".into()]);
                }
                "mp3" => {
                    args.extend([
                        "-vn".into(),
                        "-c:a".into(),
                        "libmp3lame".into(),
                        "-b:a".into(),
                        "320k".into(),
                    ]);
                }
                "wav" => {
                    args.extend([
                        "-vn".into(),
                        "-c:a".into(),
                        "pcm_s16le".into(),
                        "-ar".into(),
                        "48000".into(),
                    ]);
                }
                other => {
                    return Err(format!("Unsupported export format: {}", other));
                }
            }

            args.push(req.output_path.clone());
            Ok((args, used_hw))
        };

        let (args, used_hw) = build_args(true)?;
        let mut output = silent_command(&ffmpeg)
            .args(&args)
            .output()
            .map_err(|e| format!("Failed to execute FFmpeg: {}", e))?;

        if !output.status.success() && used_hw {
            let (sw_args, _) = build_args(false)?;
            output = silent_command(&ffmpeg)
                .args(&sw_args)
                .output()
                .map_err(|e| format!("Failed to execute FFmpeg software fallback: {}", e))?;
        }

        let _ = fs::remove_file(&req.input_path);

        if !output.status.success() {
            let err_tail: String = String::from_utf8_lossy(&output.stderr)
                .lines()
                .rev()
                .take(8)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect::<Vec<_>>()
                .join("\n");
            return Err(format!("FFmpeg export failed:\n{}", err_tail));
        }

        let file_size = fs::metadata(&req.output_path).map(|m| m.len()).unwrap_or(0);
        Ok(TranscodeExportResult {
            output_path: req.output_path,
            file_size,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[test]
    fn test_fast_probe_and_image_header_parser() {
        let ffmpeg = resolve_binary("ffmpeg");
        let has_ffmpeg = Command::new(&ffmpeg)
            .arg("-version")
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        if !has_ffmpeg {
            return;
        }

        let dir = std::env::temp_dir().join("cekcok-kroma-media-probe-test");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create test dir");

        let png_path = dir.join("sample.png");
        let mp4_path = dir.join("sample.mp4");

        // Create a 320x180 PNG and a 2s 1280x720 H.264/AAC MP4
        let s1 = Command::new(&ffmpeg)
            .args([
                "-y", "-v", "error",
                "-f", "lavfi", "-i", "color=c=blue:s=320x180:d=0.1",
                "-frames:v", "1",
                png_path.to_str().unwrap(),
            ])
            .status()
            .expect("create png");
        assert!(s1.success());

        let s2 = Command::new(&ffmpeg)
            .args([
                "-y", "-v", "error",
                "-f", "lavfi", "-i", "testsrc=duration=2:size=1280x720:rate=30",
                "-f", "lavfi", "-i", "sine=frequency=440:duration=2:sample_rate=48000",
                "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-shortest",
                mp4_path.to_str().unwrap(),
            ])
            .status()
            .expect("create mp4");
        assert!(s2.success());

        // 1. Pure-Rust PNG header read (<5ms)
        let t0 = Instant::now();
        let dims = parse_image_dimensions_fast(&png_path);
        let img_ms = t0.elapsed().as_millis();
        assert_eq!(dims, Some((320, 180)));
        assert!(img_ms < 50, "PNG header read should be instant, took {}ms", img_ms);

        // 2. Instant probe on H.264/AAC MP4 (no transcode, playable immediately)
        // Warm cached ffprobe binary first
        let _ = resolve_binary("ffprobe");
        let t1 = Instant::now();
        let probed = probe_media_fast_sync(mp4_path.to_string_lossy().to_string(), false)
            .expect("probe mp4");
        let probe_ms = t1.elapsed().as_millis();
        assert_eq!(probed.kind, "video");
        assert_eq!(probed.width, 1280);
        assert_eq!(probed.height, 720);
        assert!(probed.has_audio);
        assert!(probed.is_playable_now);
        assert!(!probed.needs_proxy);
        assert!((probed.duration - 2.0).abs() < 0.25);
        println!("Fast probe MP4 latency: {}ms | PNG header latency: {}ms", probe_ms, img_ms);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_wants_edit_proxy_default_behavior() {
        // Native hardware-decodable MP4s (1080p, 4K) must NOT trigger background proxy by default
        assert!(!wants_edit_proxy(1920, 1080, "mp4", "h264", "aac", false));
        assert!(!wants_edit_proxy(3840, 2160, "mp4", "h264", "aac", false));
        assert!(!wants_edit_proxy(1920, 1080, "webm", "vp9", "opus", false));

        #[cfg(target_os = "macos")]
        assert!(!wants_edit_proxy(3840, 2160, "mov", "hevc", "aac", false));

        // Explicit Proxy mode (low_res_proxy = true) builds proxy for >540p or non-H.264
        assert!(wants_edit_proxy(1920, 1080, "mp4", "h264", "aac", true));
        assert!(wants_edit_proxy(1280, 720, "webm", "vp9", "opus", true));
        // Already low-res H.264 doesn't need proxy even when low_res_proxy = true
        assert!(!wants_edit_proxy(854, 480, "mp4", "h264", "aac", true));

        // Truly non-native containers or codecs still require proxy/remux by default
        assert!(wants_edit_proxy(1920, 1080, "mkv", "h264", "aac", false));
        assert!(wants_edit_proxy(1920, 1080, "avi", "mpeg4", "mp3", false));
        assert!(wants_edit_proxy(1920, 1080, "mov", "prores", "pcm_s16le", false));
    }
}
