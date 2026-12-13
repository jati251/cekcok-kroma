use std::collections::{HashMap, VecDeque};
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::thread;
use tauri::{AppHandle, Emitter};

use super::media::{
    append_h264_encoder_args_opts, append_hevc_encoder_args_opts, probe_has_audio, resolve_binary,
    silent_command, TranscodeExportResult,
};

static CANCEL_EXPORT: AtomicBool = AtomicBool::new(false);
static ACTIVE_EXPORT_PID: AtomicU32 = AtomicU32::new(0);

fn kill_pid_immediately(pid: u32) {
    if pid == 0 {
        return;
    }
    #[cfg(unix)]
    {
        let _ = silent_command("kill")
            .args(["-9", &pid.to_string()])
            .status();
    }
    #[cfg(windows)]
    {
        let _ = silent_command("taskkill")
            .args(["/PID", &pid.to_string(), "/F"])
            .status();
    }
}

#[tauri::command]
pub fn cancel_native_export() {
    CANCEL_EXPORT.store(true, Ordering::SeqCst);
    let pid = ACTIVE_EXPORT_PID.swap(0, Ordering::SeqCst);
    kill_pid_immediately(pid);
}

#[derive(serde::Deserialize, Clone, Debug)]
pub struct NativeExportVideoClip {
    pub file_path: String,
    pub kind: String, // "video" | "image" | "overlay_png"
    pub start: f64,   // relative to export start_time
    pub duration: f64,
    pub trim_in: f64,
    pub speed: f64,
    pub opacity: f64, // 0..1
    pub fade_in: f64,
    pub fade_out: f64,
    pub x: f64,
    pub y: f64,
    pub scale: f64, // percentage (100 = 1x)
    #[serde(default)]
    pub rotation: f64, // degrees
    pub flip_h: bool,
    pub flip_v: bool,
    pub brightness: f64, // 100 = default
    pub contrast: f64,   // 100 = default
    pub saturate: f64,   // 100 = default
    pub hue: f64,        // degrees
    pub blur: f64,       // px (in output resolution coordinates)
}

#[derive(serde::Deserialize, Clone, Debug)]
pub struct NativeExportAudioClip {
    pub file_path: String,
    pub start: f64, // relative to export start_time
    pub duration: f64,
    pub trim_in: f64,
    pub speed: f64,
    pub volume: f64,
    pub fade_in: f64,
    pub fade_out: f64,
}

#[derive(serde::Deserialize, Clone, Debug)]
pub struct NativeExportRequest {
    pub output_path: String,
    pub format: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub bitrate_mbps: f64,
    pub duration: f64,
    pub background_color: String,
    pub video_clips: Vec<NativeExportVideoClip>,
    pub audio_clips: Vec<NativeExportAudioClip>,
}

fn format_bg_color(hex: &str) -> String {
    let clean = hex.trim().trim_start_matches('#');
    if clean.len() == 6 && clean.chars().all(|c| c.is_ascii_hexdigit()) {
        format!("0x{}", clean)
    } else if clean.len() == 3 && clean.chars().all(|c| c.is_ascii_hexdigit()) {
        let expanded: String = clean.chars().flat_map(|c| [c, c]).collect();
        format!("0x{}", expanded)
    } else {
        "0x000000".to_string()
    }
}

fn build_atempo_chain(speed: f64) -> Vec<String> {
    let mut filters = Vec::new();
    let mut rem = speed.clamp(0.25, 4.0);
    while rem > 2.0 {
        filters.push("atempo=2.0".to_string());
        rem /= 2.0;
    }
    while rem < 0.5 {
        filters.push("atempo=0.5".to_string());
        rem /= 0.5;
    }
    if (rem - 1.0).abs() > 0.005 {
        filters.push(format!("atempo={:.4}", rem));
    }
    filters
}

/// Returns `true` if the clip requires an alpha channel during compositing
/// (pre-rasterized transparent overlays, partial opacity, fade in/out, rotation,
/// or potentially transparent image formats). Opaque video clips stay in `yuv420p`
/// to avoid ~2x RGBA conversion and memory bandwidth overhead.
fn clip_needs_alpha(clip: &NativeExportVideoClip) -> bool {
    if clip.kind == "overlay_png" {
        return true;
    }
    let opacity = clip.opacity.clamp(0.0, 1.0);
    let dur = clip.duration.max(0.04);
    let fi = clip.fade_in.clamp(0.0, dur);
    let fo = clip.fade_out.clamp(0.0, dur);
    if opacity < 0.999 || fi > 0.01 || fo > 0.01 || clip.rotation.abs() > 0.05 {
        return true;
    }
    if clip.kind == "image" {
        let ext = Path::new(&clip.file_path)
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_lowercase();
        if matches!(ext.as_str(), "png" | "webp" | "gif" | "svg" | "tif" | "tiff") {
            return true;
        }
    }
    false
}

/// Builds the complete FFmpeg CLI argument vector for native multi-layer export.
/// Returns `(args, used_hw_encoder)`.
pub fn build_native_export_args(
    req: &NativeExportRequest,
    ffmpeg: &str,
    ffprobe: &str,
    allow_hw: bool,
) -> Result<(Vec<String>, bool), String> {
    let is_audio_only = matches!(req.format.as_str(), "mp3" | "wav");
    let w = (req.width.max(16) / 2) * 2;
    let h = (req.height.max(16) / 2) * 2;
    let fps = req.fps.clamp(12, 120);
    let total_dur = req.duration.max(0.1);
    let bitrate_k = format!("{}k", (req.bitrate_mbps.max(0.5) * 1000.0).round() as u32);
    let bg = format_bg_color(&req.background_color);

    let mut args: Vec<String> = vec![
        "-y".into(),
        "-threads".into(),
        "0".into(),
        "-progress".into(),
        "pipe:1".into(),
        "-nostats".into(),
    ];

    let mut filter_parts: Vec<String> = Vec::new();
    let mut input_idx: usize = 0;

    // 1. Video inputs + overlay filter graph
    let mut current_video_label = String::new();
    if !is_audio_only {
        let base_fmt = if matches!(req.format.as_str(), "mov-prores" | "gif") {
            "rgba"
        } else {
            "yuv420p"
        };
        filter_parts.push(format!(
            "color=c={}:s={}x{}:r={}:d={:.4},format={}[base0]",
            bg, w, h, fps, total_dur, base_fmt
        ));
        current_video_label = "base0".to_string();

        for (idx, clip) in req.video_clips.iter().enumerate() {
            if !Path::new(&clip.file_path).exists() {
                return Err(format!("Missing source media file: {}", clip.file_path));
            }

            let speed = clip.speed.clamp(0.25, 4.0);
            let dur = clip.duration.max(0.04);
            let src_dur = dur * speed;
            let is_still = clip.kind == "image" || clip.kind == "overlay_png";

            if is_still {
                args.extend([
                    "-loop".into(),
                    "1".into(),
                    "-framerate".into(),
                    fps.to_string(),
                    "-t".into(),
                    format!("{:.4}", dur),
                    "-i".into(),
                    clip.file_path.clone(),
                ]);
            } else {
                let trim_in = clip.trim_in.max(0.0);
                if trim_in > 0.001 {
                    args.extend(["-ss".into(), format!("{:.4}", trim_in)]);
                }
                args.extend([
                    "-t".into(),
                    format!("{:.4}", src_dur + 0.15),
                    "-i".into(),
                    clip.file_path.clone(),
                ]);
            }

            let in_label = format!("{}:v", input_idx);
            input_idx += 1;

            let mut chain: Vec<String> = Vec::new();
            let opacity = clip.opacity.clamp(0.0, 1.0);
            let fi = clip.fade_in.clamp(0.0, dur);
            let fo = clip.fade_out.clamp(0.0, dur);
            let start_s = clip.start.max(0.0);
            let end_s = start_s + dur;
            let end_s_eff = if end_s >= total_dur - 0.002 {
                end_s + 0.05
            } else {
                end_s
            };

            if clip.kind == "overlay_png" {
                // Pre-rasterized full-canvas transparent PNG (e.g. pixel-exact text layer)
                chain.push("setpts=PTS-STARTPTS".to_string());
                chain.push(format!("fps={}", fps));
                chain.push(format!("trim=0:{:.4}", dur));
                chain.push("setpts=PTS-STARTPTS".to_string());
                chain.push(format!("scale={}:{}:flags=lanczos", w, h));
                chain.push("format=rgba".to_string());

                if opacity < 0.999 {
                    chain.push(format!("colorchannelmixer=aa={:.4}", opacity));
                }
                if fi > 0.01 {
                    chain.push(format!("fade=t=in:st=0:d={:.4}:alpha=1", fi));
                }
                if fo > 0.01 {
                    let fo_start = (dur - fo).max(0.0);
                    chain.push(format!("fade=t=out:st={:.4}:d={:.4}:alpha=1", fo_start, fo));
                }
                if start_s > 0.001 {
                    chain.push(format!("setpts=PTS+{:.4}/TB", start_s));
                }

                let clip_label = format!("vc{}", idx);
                filter_parts.push(format!("[{}]{}[{}]", in_label, chain.join(","), clip_label));

                let next_base = format!("base{}", idx + 1);
                filter_parts.push(format!(
                    "[{}][{}]overlay=x=0:y=0:format=auto:enable='gte(t,{:.4})*lt(t,{:.4})':eof_action=pass[{}]",
                    current_video_label, clip_label, start_s, end_s_eff, next_base
                ));
                current_video_label = next_base;
                continue;
            }

            // Standard video or image clip with full transform / color / rotation / fade support
            if !is_still && (speed - 1.0).abs() > 0.005 {
                chain.push(format!("setpts=(PTS-STARTPTS)/{:.4}", speed));
            } else {
                chain.push("setpts=PTS-STARTPTS".to_string());
            }
            chain.push(format!("fps={}", fps));
            chain.push(format!("trim=0:{:.4}", dur));
            chain.push("setpts=PTS-STARTPTS".to_string());

            let scale_factor = (clip.scale / 100.0).clamp(0.05, 8.0);
            let target_w = (((w as f64) * scale_factor).round() as u32).max(2);
            let target_h = (((h as f64) * scale_factor).round() as u32).max(2);
            chain.push(format!(
                "scale={}:{}:force_original_aspect_ratio=decrease:flags=lanczos",
                target_w, target_h
            ));

            if clip.flip_h {
                chain.push("hflip".to_string());
            }
            if clip.flip_v {
                chain.push("vflip".to_string());
            }

            let b_diff = (clip.brightness - 100.0).abs() > 0.5;
            let c_diff = (clip.contrast - 100.0).abs() > 0.5;
            let s_diff = (clip.saturate - 100.0).abs() > 0.5;
            if b_diff || c_diff || s_diff {
                // Scale brightness gently so 120% matches visual lift without washing blacks out
                let b = (((clip.brightness - 100.0) / 100.0) * 0.45).clamp(-1.0, 1.0);
                let c = (clip.contrast / 100.0).clamp(0.0, 3.0);
                let s = (clip.saturate / 100.0).clamp(0.0, 3.0);
                chain.push(format!(
                    "eq=brightness={:.3}:contrast={:.3}:saturation={:.3}",
                    b, c, s
                ));
            }

            if clip.hue.abs() > 0.5 {
                chain.push(format!("hue=h={:.2}", clip.hue));
            }

            if clip.blur > 0.2 {
                let radius = clip.blur.clamp(0.5, 40.0);
                chain.push(format!("gblur=sigma={:.2}", radius));
            }

            let needs_alpha = clip_needs_alpha(clip);
            if needs_alpha {
                chain.push("format=rgba".to_string());

                if clip.rotation.abs() > 0.05 {
                    let rad = clip.rotation * std::f64::consts::PI / 180.0;
                    chain.push(format!(
                        "rotate={:.6}:ow='rotw({:.6})':oh='roth({:.6})':c=0x00000000",
                        rad, rad, rad
                    ));
                }

                if opacity < 0.999 {
                    chain.push(format!("colorchannelmixer=aa={:.4}", opacity));
                }
                if fi > 0.01 {
                    chain.push(format!("fade=t=in:st=0:d={:.4}:alpha=1", fi));
                }
                if fo > 0.01 {
                    let fo_start = (dur - fo).max(0.0);
                    chain.push(format!(
                        "fade=t=out:st={:.4}:d={:.4}:alpha=1",
                        fo_start, fo
                    ));
                }
            } else {
                chain.push("format=yuv420p".to_string());
            }

            if start_s > 0.001 {
                chain.push(format!("setpts=PTS+{:.4}/TB", start_s));
            }

            let clip_label = format!("vc{}", idx);
            filter_parts.push(format!("[{}]{}[{}]", in_label, chain.join(","), clip_label));

            let next_base = format!("base{}", idx + 1);
            let ox = clip.x.round() as i64;
            let oy = clip.y.round() as i64;
            filter_parts.push(format!(
                "[{}][{}]overlay=x=(W-w)/2+({}):y=(H-h)/2+({}):format=auto:enable='gte(t,{:.4})*lt(t,{:.4})':eof_action=pass[{}]",
                current_video_label, clip_label, ox, oy, start_s, end_s_eff, next_base
            ));
            current_video_label = next_base;
        }
    }

    // 2. Audio inputs + mixing graph (safely skipping files without an audio stream)
    let mut audio_labels: Vec<String> = Vec::new();
    let mut has_audio_cache: HashMap<String, bool> = HashMap::new();

    if req.format != "gif" {
        for (idx, aclip) in req.audio_clips.iter().enumerate() {
            if !Path::new(&aclip.file_path).exists() {
                return Err(format!("Missing source audio file: {}", aclip.file_path));
            }

            let file_has_audio = *has_audio_cache
                .entry(aclip.file_path.clone())
                .or_insert_with(|| probe_has_audio(ffprobe, &aclip.file_path));
            if !file_has_audio {
                continue;
            }

            let speed = aclip.speed.clamp(0.25, 4.0);
            let dur = aclip.duration.max(0.04);
            let src_dur = dur * speed;
            let trim_in = aclip.trim_in.max(0.0);

            if trim_in > 0.001 {
                args.extend(["-ss".into(), format!("{:.4}", trim_in)]);
            }
            args.extend([
                "-t".into(),
                format!("{:.4}", src_dur + 0.15),
                "-i".into(),
                aclip.file_path.clone(),
            ]);

            let in_label = format!("{}:a", input_idx);
            input_idx += 1;

            let mut achain: Vec<String> = vec![
                "aformat=sample_rates=48000:channel_layouts=stereo:sample_fmts=fltp".to_string(),
            ];
            achain.extend(build_atempo_chain(speed));
            achain.push(format!("atrim=0:{:.4}", dur));
            achain.push("asetpts=PTS-STARTPTS".to_string());

            let vol = aclip.volume.clamp(0.0, 4.0);
            if (vol - 1.0).abs() > 0.005 {
                achain.push(format!("volume={:.4}", vol));
            }
            let fi = aclip.fade_in.clamp(0.0, dur);
            let fo = aclip.fade_out.clamp(0.0, dur);
            if fi > 0.01 {
                achain.push(format!("afade=t=in:st=0:d={:.4}", fi));
            }
            if fo > 0.01 {
                let fo_start = (dur - fo).max(0.0);
                achain.push(format!("afade=t=out:st={:.4}:d={:.4}", fo_start, fo));
            }

            let delay_ms = (aclip.start.max(0.0) * 1000.0).round() as u64;
            if delay_ms > 0 {
                achain.push(format!("adelay={}|{}", delay_ms, delay_ms));
            }

            let label = format!("ac{}", idx);
            filter_parts.push(format!("[{}]{}[{}]", in_label, achain.join(","), label));
            audio_labels.push(format!("[{}]", label));
        }
    }

    let has_audio_out = if !audio_labels.is_empty() && req.format != "gif" {
        if audio_labels.len() == 1 {
            filter_parts.push(format!(
                "{}apad,atrim=0:{:.4},asetpts=PTS-STARTPTS[aout]",
                audio_labels[0], total_dur
            ));
        } else {
            filter_parts.push(format!(
                "{}amix=inputs={}:duration=longest:dropout_transition=0:normalize=0,alimiter=limit=0.98,apad,atrim=0:{:.4},asetpts=PTS-STARTPTS[aout]",
                audio_labels.join(""),
                audio_labels.len(),
                total_dur
            ));
        }
        true
    } else if is_audio_only {
        filter_parts.push(format!(
            "anullsrc=r=48000:cl=stereo,atrim=0:{:.4}[aout]",
            total_dur
        ));
        true
    } else {
        false
    };

    // 3. Final video pixel format / GIF palette generation
    if !is_audio_only {
        if req.format == "gif" {
            let gif_fps = fps.min(15);
            let gif_w = w.min(720);
            filter_parts.push(format!(
                "[{}]fps={},scale={}:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=256:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3[vout]",
                current_video_label, gif_fps, gif_w
            ));
        } else if req.format == "mov-prores" {
            filter_parts.push(format!("[{}]format=yuv422p10le[vout]", current_video_label));
        } else {
            filter_parts.push(format!("[{}]format=yuv420p[vout]", current_video_label));
        }
    }

    args.extend(["-filter_complex".into(), filter_parts.join(";")]);

    if !is_audio_only {
        args.extend(["-map".into(), "[vout]".into()]);
    }
    if has_audio_out {
        args.extend(["-map".into(), "[aout]".into()]);
    }

    // 4. Format-specific encoder settings
    let mut used_hw = false;
    match req.format.as_str() {
        "mp4-h264" | "mov-h264" => {
            used_hw = append_h264_encoder_args_opts(&mut args, ffmpeg, &bitrate_k, allow_hw);
            args.extend(["-movflags".into(), "+faststart".into()]);
            if has_audio_out {
                args.extend(["-c:a".into(), "aac".into(), "-b:a".into(), "192k".into()]);
            }
        }
        "mp4-h265" => {
            used_hw = append_hevc_encoder_args_opts(&mut args, ffmpeg, &bitrate_k, allow_hw);
            args.extend(["-movflags".into(), "+faststart".into()]);
            if has_audio_out {
                args.extend(["-c:a".into(), "aac".into(), "-b:a".into(), "192k".into()]);
            }
        }
        "mov-prores" => {
            args.extend([
                "-c:v".into(),
                "prores_ks".into(),
                "-profile:v".into(),
                "2".into(),
                "-pix_fmt".into(),
                "yuv422p10le".into(),
            ]);
            if has_audio_out {
                args.extend(["-c:a".into(), "pcm_s16le".into()]);
            }
        }
        "mkv-h264" => {
            used_hw = append_h264_encoder_args_opts(&mut args, ffmpeg, &bitrate_k, allow_hw);
            if has_audio_out {
                args.extend(["-c:a".into(), "aac".into(), "-b:a".into(), "192k".into()]);
            }
        }
        "webm-vp9" => {
            args.extend([
                "-c:v".into(),
                "libvpx-vp9".into(),
                "-b:v".into(),
                bitrate_k,
                "-deadline".into(),
                "realtime".into(),
                "-cpu-used".into(),
                "4".into(),
            ]);
            if has_audio_out {
                args.extend(["-c:a".into(), "libopus".into(), "-b:a".into(), "160k".into()]);
            }
        }
        "avi-mpeg4" => {
            args.extend([
                "-c:v".into(),
                "mpeg4".into(),
                "-b:v".into(),
                bitrate_k,
            ]);
            if has_audio_out {
                args.extend(["-c:a".into(), "libmp3lame".into(), "-b:a".into(), "192k".into()]);
            }
        }
        "gif" => {
            args.push("-an".into());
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

    args.extend(["-t".into(), format!("{:.4}", total_dur), req.output_path.clone()]);
    Ok((args, used_hw))
}

/// Runs FFmpeg with deadlock-free concurrent stderr draining, real-time progress callback,
/// instant PID-based cancellation, and automatic hardware-to-software fallback.
pub fn run_native_export_sync<F>(
    req: &NativeExportRequest,
    mut on_progress: F,
) -> Result<TranscodeExportResult, String>
where
    F: FnMut(f64),
{
    CANCEL_EXPORT.store(false, Ordering::SeqCst);
    let ffmpeg = resolve_binary("ffmpeg");
    let ffprobe = resolve_binary("ffprobe");
    let total_dur = req.duration.max(0.1);

    let run_once = |allow_hw: bool, progress_cb: &mut F| -> Result<bool, String> {
        let (args, used_hw) = build_native_export_args(req, &ffmpeg, &ffprobe, allow_hw)?;

        let mut child = silent_command(&ffmpeg)
            .args(&args)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Failed to start FFmpeg native export: {}", e))?;

        let pid = child.id();
        ACTIVE_EXPORT_PID.store(pid, Ordering::SeqCst);
        if CANCEL_EXPORT.load(Ordering::SeqCst) {
            let _ = child.kill();
        }

        // Drain stderr concurrently on a background thread so FFmpeg can NEVER deadlock on a full pipe
        let stderr_handle = child.stderr.take().map(|stderr| {
            thread::spawn(move || {
                let reader = BufReader::new(stderr);
                let mut tail: VecDeque<String> = VecDeque::with_capacity(40);
                for line in reader.lines().map_while(Result::ok) {
                    if tail.len() >= 40 {
                        tail.pop_front();
                    }
                    tail.push_back(line);
                }
                tail.into_iter().collect::<Vec<_>>().join("\n")
            })
        });

        // Stream real-time progress from FFmpeg stdout (`out_time_us=...`)
        if let Some(stdout) = child.stdout.take() {
            let reader = BufReader::new(stdout);
            let total_us = (total_dur * 1_000_000.0).max(1.0);
            for line in reader.lines().map_while(Result::ok) {
                if CANCEL_EXPORT.load(Ordering::SeqCst) {
                    let _ = child.kill();
                    break;
                }
                if let Some(val) = line.strip_prefix("out_time_us=") {
                    if let Ok(us) = val.trim().parse::<f64>() {
                        if us.is_finite() && us >= 0.0 {
                            let pct = ((us / total_us) * 100.0).clamp(0.0, 99.0);
                            progress_cb(pct);
                        }
                    }
                }
            }
        }

        let status = child
            .wait()
            .map_err(|e| format!("FFmpeg wait error: {}", e))?;
        ACTIVE_EXPORT_PID.compare_exchange(pid, 0, Ordering::SeqCst, Ordering::Relaxed).ok();

        let stderr_tail = stderr_handle
            .and_then(|h| h.join().ok())
            .unwrap_or_default();

        if CANCEL_EXPORT.load(Ordering::SeqCst) {
            let _ = fs::remove_file(&req.output_path);
            return Err("Export cancelled".to_string());
        }

        if !status.success() {
            let err_lines: String = stderr_tail
                .lines()
                .rev()
                .take(10)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect::<Vec<_>>()
                .join("\n");
            if used_hw {
                // Signal caller to retry with software encoder
                let _ = fs::remove_file(&req.output_path);
                return Ok(false);
            }
            return Err(format!("FFmpeg native export failed:\n{}", err_lines));
        }

        Ok(true)
    };

    let succeeded = run_once(true, &mut on_progress)?;
    if !succeeded {
        on_progress(1.0);
        let retry_ok = run_once(false, &mut on_progress)?;
        if !retry_ok {
            return Err("FFmpeg native export failed on software fallback".to_string());
        }
    }

    on_progress(100.0);
    let file_size = fs::metadata(&req.output_path).map(|m| m.len()).unwrap_or(0);
    if file_size == 0 {
        return Err("Export produced an empty file".to_string());
    }
    Ok(TranscodeExportResult {
        output_path: req.output_path.clone(),
        file_size,
    })
}

#[tauri::command]
pub async fn export_sequence_native(
    app: AppHandle,
    req: NativeExportRequest,
) -> Result<TranscodeExportResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        run_native_export_sync(&req, |pct| {
            let _ = app.emit("native-export-progress", pct);
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    #[test]
    fn test_format_bg_color_and_atempo() {
        assert_eq!(format_bg_color("#12abEF"), "0x12abEF");
        assert_eq!(format_bg_color("#0f8"), "0x00ff88");
        assert_eq!(format_bg_color("invalid"), "0x000000");

        assert!(build_atempo_chain(1.0).is_empty());
        assert_eq!(build_atempo_chain(4.0), vec!["atempo=2.0", "atempo=2.0000"]);
        assert_eq!(build_atempo_chain(0.25), vec!["atempo=0.5", "atempo=0.5000"]);
        assert_eq!(build_atempo_chain(1.5), vec!["atempo=1.5000"]);
    }

    #[test]
    fn test_real_ffmpeg_multilayer_export_e2e() {
        let ffmpeg = resolve_binary("ffmpeg");
        let ffprobe = resolve_binary("ffprobe");

        // Skip gracefully only if ffmpeg isn't installed
        let has_ffmpeg = Command::new(&ffmpeg)
            .arg("-version")
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        if !has_ffmpeg {
            eprintln!("Skipping FFmpeg E2E test: ffmpeg binary not found");
            return;
        }

        let test_dir = std::env::temp_dir().join("cekcok-kroma-export-e2e-test");
        let _ = fs::remove_dir_all(&test_dir);
        fs::create_dir_all(&test_dir).expect("create test dir");

        let v1_path = test_dir.join("clip1.mp4");
        let v2_path = test_dir.join("clip2_noaudio.mp4");
        let overlay_png = test_dir.join("overlay_text.png");
        let bgm_path = test_dir.join("bgm.wav");
        let out_mp4 = test_dir.join("final_export.mp4");
        let out_mp3 = test_dir.join("final_audio.mp3");

        // 1. Generate synthetic 3s 640x360 video with 440Hz audio
        let st1 = Command::new(&ffmpeg)
            .args([
                "-y", "-v", "error",
                "-f", "lavfi", "-i", "testsrc=duration=3:size=640x360:rate=30",
                "-f", "lavfi", "-i", "sine=frequency=440:duration=3:sample_rate=48000",
                "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-shortest",
                v1_path.to_str().unwrap(),
            ])
            .status()
            .expect("generate v1");
        assert!(st1.success(), "failed generating v1");

        // 2. Generate synthetic 2s 320x180 PiP video WITHOUT audio
        let st2 = Command::new(&ffmpeg)
            .args([
                "-y", "-v", "error",
                "-f", "lavfi", "-i", "smptebars=duration=2:size=320x180:rate=30",
                "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                "-an",
                v2_path.to_str().unwrap(),
            ])
            .status()
            .expect("generate v2");
        assert!(st2.success(), "failed generating v2");

        // 3. Generate synthetic 1280x720 semi-transparent PNG overlay (simulating rasterized text)
        let st3 = Command::new(&ffmpeg)
            .args([
                "-y", "-v", "error",
                "-f", "lavfi", "-i", "color=c=0x0088ff@0.65:s=1280x720:d=0.1,format=rgba",
                "-frames:v", "1",
                overlay_png.to_str().unwrap(),
            ])
            .status()
            .expect("generate overlay png");
        assert!(st3.success(), "failed generating overlay png");

        // 4. Generate synthetic 3s 660Hz audio track
        let st4 = Command::new(&ffmpeg)
            .args([
                "-y", "-v", "error",
                "-f", "lavfi", "-i", "sine=frequency=660:duration=3:sample_rate=44100",
                bgm_path.to_str().unwrap(),
            ])
            .status()
            .expect("generate bgm");
        assert!(st4.success(), "failed generating bgm");

        // 5. Run full multi-layer native export:
        //    - V1 base video (trimmed, speed 1.2x, color graded, fade in/out)
        //    - V2 PiP video (scaled 45%, offset, rotated 12deg, flipped, opacity 0.9)
        //    - V3 overlay_png (full-canvas transparent text PNG with fade)
        //    - A1 audio from v1 + A2 audio from bgm + deliberately test v2 (no audio stream) graceful skip!
        let req = NativeExportRequest {
            output_path: out_mp4.to_string_lossy().to_string(),
            format: "mp4-h264".to_string(),
            width: 1280,
            height: 720,
            fps: 30,
            bitrate_mbps: 4.0,
            duration: 2.5,
            background_color: "#0a0b0e".to_string(),
            video_clips: vec![
                NativeExportVideoClip {
                    file_path: v1_path.to_string_lossy().to_string(),
                    kind: "video".to_string(),
                    start: 0.0,
                    duration: 2.5,
                    trim_in: 0.2,
                    speed: 1.1,
                    opacity: 1.0,
                    fade_in: 0.3,
                    fade_out: 0.3,
                    x: 0.0,
                    y: 0.0,
                    scale: 100.0,
                    rotation: 0.0,
                    flip_h: false,
                    flip_v: false,
                    brightness: 108.0,
                    contrast: 105.0,
                    saturate: 115.0,
                    hue: 10.0,
                    blur: 0.0,
                },
                NativeExportVideoClip {
                    file_path: v2_path.to_string_lossy().to_string(),
                    kind: "video".to_string(),
                    start: 0.5,
                    duration: 1.5,
                    trim_in: 0.0,
                    speed: 1.0,
                    opacity: 0.85,
                    fade_in: 0.2,
                    fade_out: 0.2,
                    x: 240.0,
                    y: -120.0,
                    scale: 40.0,
                    rotation: 12.0,
                    flip_h: true,
                    flip_v: false,
                    brightness: 100.0,
                    contrast: 100.0,
                    saturate: 100.0,
                    hue: 0.0,
                    blur: 1.5,
                },
                NativeExportVideoClip {
                    file_path: overlay_png.to_string_lossy().to_string(),
                    kind: "overlay_png".to_string(),
                    start: 0.25,
                    duration: 2.0,
                    trim_in: 0.0,
                    speed: 1.0,
                    opacity: 0.9,
                    fade_in: 0.2,
                    fade_out: 0.2,
                    x: 0.0,
                    y: 0.0,
                    scale: 100.0,
                    rotation: 0.0,
                    flip_h: false,
                    flip_v: false,
                    brightness: 100.0,
                    contrast: 100.0,
                    saturate: 100.0,
                    hue: 0.0,
                    blur: 0.0,
                },
            ],
            audio_clips: vec![
                NativeExportAudioClip {
                    file_path: v1_path.to_string_lossy().to_string(),
                    start: 0.0,
                    duration: 2.5,
                    trim_in: 0.2,
                    speed: 1.1,
                    volume: 0.8,
                    fade_in: 0.2,
                    fade_out: 0.2,
                },
                NativeExportAudioClip {
                    file_path: bgm_path.to_string_lossy().to_string(),
                    start: 0.3,
                    duration: 2.0,
                    trim_in: 0.0,
                    speed: 1.0,
                    volume: 0.5,
                    fade_in: 0.2,
                    fade_out: 0.3,
                },
                // Video with NO audio stream — must be skipped safely without crashing!
                NativeExportAudioClip {
                    file_path: v2_path.to_string_lossy().to_string(),
                    start: 0.5,
                    duration: 1.0,
                    trim_in: 0.0,
                    speed: 1.0,
                    volume: 1.0,
                    fade_in: 0.0,
                    fade_out: 0.0,
                },
            ],
        };

        let mut progress_ticks: Vec<f64> = Vec::new();
        let res = run_native_export_sync(&req, |p| progress_ticks.push(p))
            .expect("native multilayer MP4 export should succeed");

        assert!(res.file_size > 10_000, "exported MP4 should be non-trivial size");
        assert!(progress_ticks.contains(&100.0), "should emit 100% progress");

        // Probe exported MP4 to verify video stream, audio stream, resolution, duration
        let probe_out = Command::new(&ffprobe)
            .args([
                "-v", "error",
                "-show_entries", "format=duration:stream=codec_type,codec_name,width,height",
                "-of", "json",
                out_mp4.to_str().unwrap(),
            ])
            .output()
            .expect("ffprobe exported mp4");
        assert!(probe_out.status.success());
        let json: serde_json::Value = serde_json::from_slice(&probe_out.stdout).expect("parse json");
        let dur: f64 = json["format"]["duration"].as_str().unwrap().parse().unwrap();
        assert!((dur - 2.5).abs() < 0.25, "expected ~2.5s duration, got {}", dur);

        let streams = json["streams"].as_array().unwrap();
        let v_stream = streams.iter().find(|s| s["codec_type"] == "video").expect("video stream");
        let a_stream = streams.iter().find(|s| s["codec_type"] == "audio").expect("audio stream");
        assert_eq!(v_stream["codec_name"], "h264");
        assert_eq!(v_stream["width"], 1280);
        assert_eq!(v_stream["height"], 720);
        assert_eq!(a_stream["codec_name"], "aac");

        // 6. Also verify audio-only MP3 export
        let mp3_req = NativeExportRequest {
            output_path: out_mp3.to_string_lossy().to_string(),
            format: "mp3".to_string(),
            video_clips: vec![],
            ..req
        };
        let mp3_res = run_native_export_sync(&mp3_req, |_| {})
            .expect("native MP3 export should succeed");
        assert!(mp3_res.file_size > 5_000);

        let _ = fs::remove_dir_all(&test_dir);
    }

    #[test]
    fn test_opaque_clip_fast_path_avoids_rgba() {
        let dir = std::env::temp_dir().join("cekcok-kroma-opaque-export-test");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create test dir");

        let dummy_video = dir.join("opaque.mp4");
        let dummy_overlay = dir.join("text.png");
        fs::write(&dummy_video, b"stub").expect("write stub video");
        fs::write(&dummy_overlay, b"stub").expect("write stub png");

        let make_clip = |file_path: String, kind: &str| NativeExportVideoClip {
            file_path,
            kind: kind.to_string(),
            start: 0.0,
            duration: 2.0,
            trim_in: 0.0,
            speed: 1.0,
            opacity: 1.0,
            fade_in: 0.0,
            fade_out: 0.0,
            x: 0.0,
            y: 0.0,
            scale: 100.0,
            rotation: 0.0,
            flip_h: false,
            flip_v: false,
            brightness: 100.0,
            contrast: 100.0,
            saturate: 100.0,
            hue: 0.0,
            blur: 0.0,
        };

        let opaque_clip = make_clip(dummy_video.to_string_lossy().to_string(), "video");
        assert!(!clip_needs_alpha(&opaque_clip));

        let mut rotated_clip = opaque_clip.clone();
        rotated_clip.rotation = 5.0;
        assert!(clip_needs_alpha(&rotated_clip));

        let mut faded_clip = opaque_clip.clone();
        faded_clip.fade_in = 0.25;
        assert!(clip_needs_alpha(&faded_clip));

        let mut translucent_clip = opaque_clip.clone();
        translucent_clip.opacity = 0.8;
        assert!(clip_needs_alpha(&translucent_clip));

        let overlay_clip = make_clip(dummy_overlay.to_string_lossy().to_string(), "overlay_png");
        assert!(clip_needs_alpha(&overlay_clip));

        // Verify filter_complex for an opaque MP4 export uses yuv420p and NEVER forces format=rgba
        let req = NativeExportRequest {
            output_path: dir.join("out.mp4").to_string_lossy().to_string(),
            format: "mp4-h264".to_string(),
            width: 1280,
            height: 720,
            fps: 30,
            bitrate_mbps: 4.0,
            duration: 2.0,
            background_color: "#000000".to_string(),
            video_clips: vec![opaque_clip],
            audio_clips: vec![],
        };
        let (args, _) = build_native_export_args(&req, "ffmpeg", "ffprobe", false)
            .expect("build args for opaque clip");
        let fc_idx = args.iter().position(|a| a == "-filter_complex").expect("filter_complex flag");
        let fc = &args[fc_idx + 1];
        assert!(!fc.contains("format=rgba"), "opaque clip filter graph should not force format=rgba: {}", fc);
        assert!(fc.contains("format=yuv420p[vc0]"), "opaque clip should stay in yuv420p: {}", fc);

        // Verify mixed timeline (opaque clip + overlay_png) keeps clip 0 in yuv420p and clip 1 in rgba
        let mixed_req = NativeExportRequest {
            video_clips: vec![
                make_clip(dummy_video.to_string_lossy().to_string(), "video"),
                overlay_clip,
            ],
            ..req
        };
        let (mixed_args, _) = build_native_export_args(&mixed_req, "ffmpeg", "ffprobe", false)
            .expect("build args for mixed clips");
        let mixed_fc_idx = mixed_args.iter().position(|a| a == "-filter_complex").unwrap();
        let mixed_fc = &mixed_args[mixed_fc_idx + 1];
        assert!(mixed_fc.contains("format=yuv420p[vc0]"));
        assert!(mixed_fc.contains("format=rgba[vc1]"));

        let _ = fs::remove_dir_all(&dir);
    }
}
