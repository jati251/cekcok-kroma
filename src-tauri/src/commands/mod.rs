pub mod media;
pub mod native_export;

use std::io::Read;
use std::process::Stdio;

/// Fixed-memory O(target_points) streaming PCM s16le peak reducer.
/// Processes arbitrary-sized byte chunks without ever buffering the full audio track in RAM.
struct StreamingPeakReducer {
    target_points: usize,
    max_buckets: usize,
    buckets: Vec<i16>,
    samples_per_bucket: usize,
    current_max: i16,
    current_count: usize,
    carry_byte: Option<u8>,
    total_samples: usize,
}

impl StreamingPeakReducer {
    fn new(target_points: usize) -> Self {
        let max_buckets = (target_points * 4).max(64);
        Self {
            target_points,
            max_buckets,
            buckets: Vec::with_capacity(max_buckets),
            samples_per_bucket: 1,
            current_max: 0,
            current_count: 0,
            carry_byte: None,
            total_samples: 0,
        }
    }

    #[inline]
    fn push_sample(&mut self, sample: i16) {
        self.total_samples += 1;
        let abs_val = sample.saturating_abs();
        if abs_val > self.current_max {
            self.current_max = abs_val;
        }
        self.current_count += 1;
        if self.current_count >= self.samples_per_bucket {
            self.buckets.push(self.current_max);
            self.current_max = 0;
            self.current_count = 0;
            if self.buckets.len() == self.max_buckets {
                let half = self.max_buckets / 2;
                for i in 0..half {
                    self.buckets[i] = self.buckets[2 * i].max(self.buckets[2 * i + 1]);
                }
                self.buckets.truncate(half);
                self.samples_per_bucket *= 2;
            }
        }
    }

    fn push_s16le_bytes(&mut self, bytes: &[u8]) {
        let mut idx = 0;
        if let Some(prev) = self.carry_byte.take() {
            if let Some(&first) = bytes.first() {
                self.push_sample(i16::from_le_bytes([prev, first]));
                idx = 1;
            } else {
                self.carry_byte = Some(prev);
                return;
            }
        }
        while idx + 1 < bytes.len() {
            let sample = i16::from_le_bytes([bytes[idx], bytes[idx + 1]]);
            self.push_sample(sample);
            idx += 2;
        }
        if idx < bytes.len() {
            self.carry_byte = Some(bytes[idx]);
        }
    }

    fn finish(mut self) -> Vec<f32> {
        if self.total_samples == 0 {
            return vec![0.08; self.target_points];
        }
        if self.current_count > 0 {
            self.buckets.push(self.current_max);
        }
        let bucket_count = self.buckets.len();
        if bucket_count == 0 {
            return vec![0.08; self.target_points];
        }

        let mut raw_peaks = Vec::with_capacity(self.target_points);
        let mut global_max: f32 = 1.0;

        for chunk_idx in 0..self.target_points {
            let start_b = (chunk_idx * bucket_count) / self.target_points;
            let end_b = (((chunk_idx + 1) * bucket_count) / self.target_points)
                .max(start_b + 1)
                .min(bucket_count);

            let mut max_amp: i16 = 0;
            for &val in &self.buckets[start_b..end_b] {
                if val > max_amp {
                    max_amp = val;
                }
            }
            let amp = max_amp as f32;
            if amp > global_max {
                global_max = amp;
            }
            raw_peaks.push(amp);
        }

        let norm_div = global_max.max(512.0);
        raw_peaks
            .into_iter()
            .map(|p| (p / norm_div).clamp(0.06, 1.0))
            .collect()
    }
}

#[tauri::command]
pub async fn get_audio_waveform(path: String, points: usize) -> Result<Vec<f32>, String> {
    let target_points = if points == 0 { 96 } else { points.clamp(16, 512) };

    tauri::async_runtime::spawn_blocking(move || {
        let src_path = std::path::PathBuf::from(&path);
        let cache_file = media::cache_dir().ok().map(|dir| {
            let sig = media::hash_file_signature(&src_path);
            dir.join(format!("wf_{:x}_{}.json", sig, target_points))
        });

        if let Some(ref cf) = cache_file {
            if let Ok(cached_str) = std::fs::read_to_string(cf) {
                if let Ok(cached_peaks) = serde_json::from_str::<Vec<f32>>(&cached_str) {
                    if cached_peaks.len() == target_points {
                        return Ok(cached_peaks);
                    }
                }
            }
        }

        let ffmpeg = media::resolve_binary("ffmpeg");
        // Fast 1000 Hz mono PCM decode streamed in 32 KB chunks (O(target_points) RAM)
        let mut child = media::silent_command(&ffmpeg)
            .args([
                "-v", "error",
                "-threads", "2",
                "-i", &path,
                "-vn",
                "-ac", "1",
                "-ar", "1000",
                "-f", "s16le",
                "-",
            ])
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;

        let mut reducer = StreamingPeakReducer::new(target_points);
        let mut total_bytes: usize = 0;

        if let Some(mut stdout) = child.stdout.take() {
            let mut buf = [0u8; 32 * 1024];
            loop {
                match stdout.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        total_bytes = total_bytes.saturating_add(n);
                        reducer.push_s16le_bytes(&buf[..n]);
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(e) => {
                        let _ = child.kill();
                        let _ = child.wait();
                        return Err(format!("Failed reading waveform PCM stream: {}", e));
                    }
                }
            }
        }

        let status = child.wait().map_err(|e| e.to_string())?;
        if !status.success() || total_bytes == 0 {
            return Err("No audio stream available for waveform".to_string());
        }

        let waveform = reducer.finish();

        if let Some(ref cf) = cache_file {
            if let Ok(json_str) = serde_json::to_string(&waveform) {
                let _ = std::fs::write(cf, json_str);
            }
        }

        Ok(waveform)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_streaming_peak_reducer_bounded_memory_and_odd_chunks() {
        // Simulate a 120-second 1000 Hz track (120,000 samples = 240 KB) fed in odd 1023-byte chunks
        // with a loud impulse in the middle and quiet regions elsewhere.
        let total_samples = 120_000usize;
        let mut pcm = Vec::with_capacity(total_samples * 2);
        for i in 0..total_samples {
            let val: i16 = if (58_000..62_000).contains(&i) {
                30_000
            } else if i % 2 == 0 {
                3_000
            } else {
                -3_000
            };
            pcm.extend_from_slice(&val.to_le_bytes());
        }

        let target = 64;
        let mut reducer = StreamingPeakReducer::new(target);
        for chunk in pcm.chunks(1023) {
            reducer.push_s16le_bytes(chunk);
        }
        assert!(reducer.buckets.len() <= target * 4);

        let peaks = reducer.finish();
        assert_eq!(peaks.len(), target);
        // Middle bucket should hit normalized 1.0
        assert!((peaks[target / 2] - 1.0).abs() < 0.01);
        // Outer buckets should be ~0.1 (3000 / 30000)
        assert!((peaks[0] - 0.1).abs() < 0.02);
        assert!((peaks[target - 1] - 0.1).abs() < 0.02);
    }
}
