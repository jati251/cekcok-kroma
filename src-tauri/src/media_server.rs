use std::collections::HashMap;
use std::fs::File;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::{OnceLock, RwLock};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

struct MediaServerState {
    port: u16,
    token: String,
    path_prefix: String,
    files: RwLock<HashMap<String, PathBuf>>,
    reverse: RwLock<HashMap<PathBuf, String>>,
}

static MEDIA_SERVER: OnceLock<&'static MediaServerState> = OnceLock::new();

fn generate_token() -> String {
    use std::collections::hash_map::RandomState;
    use std::hash::{BuildHasher, Hasher};

    let s1 = RandomState::new();
    let s2 = RandomState::new();
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id() as u64;

    let mut h1 = s1.build_hasher();
    h1.write_u128(nanos);
    h1.write_u64(pid);

    let mut h2 = s2.build_hasher();
    h2.write_u64(h1.finish());
    h2.write_u128(nanos.wrapping_add(0x9e3779b97f4a7c15));

    format!("{:016x}{:016x}", h1.finish(), h2.finish())
}

fn path_id(path: &Path) -> String {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    let mut h = DefaultHasher::new();
    path.to_string_lossy().hash(&mut h);
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("bin")
        .to_lowercase();
    let safe_ext: String = ext
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(8)
        .collect();
    if safe_ext.is_empty() {
        format!("{:016x}", h.finish())
    } else {
        format!("{:016x}.{}", h.finish(), safe_ext)
    }
}

fn mime_for_path(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    match ext.as_str() {
        "mp4" | "m4v" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "ogv" => "video/ogg",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "m4a" | "aac" => "audio/mp4",
        "ogg" | "opus" => "audio/ogg",
        "flac" => "audio/flac",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        _ => "application/octet-stream",
    }
}

fn parse_range_header(header_val: &str, file_len: u64) -> Option<(u64, u64)> {
    let trimmed = header_val.trim();
    let spec = trimmed.strip_prefix("bytes=")?;
    // Only handle first range if multiple are requested
    let first = spec.split(',').next()?.trim();
    let (start_str, end_str) = first.split_once('-')?;

    if file_len == 0 {
        return None;
    }

    if start_str.is_empty() {
        // Suffix range: bytes=-500
        let suffix: u64 = end_str.trim().parse().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = file_len.saturating_sub(suffix);
        return Some((start, file_len - 1));
    }

    let start: u64 = start_str.trim().parse().ok()?;
    if start >= file_len {
        return None;
    }

    let end = if end_str.trim().is_empty() {
        file_len - 1
    } else {
        let parsed: u64 = end_str.trim().parse().ok()?;
        parsed.min(file_len - 1)
    };

    if end < start {
        return None;
    }
    Some((start, end))
}

fn handle_connection(mut stream: TcpStream, state: &'static MediaServerState) {
    let _ = stream.set_nodelay(true);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(15)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(30)));

    let Ok(read_clone) = stream.try_clone() else {
        return;
    };
    let mut reader = BufReader::new(read_clone);
    // Reuse a single streaming buffer per keep-alive connection (avoids 256 KB heap alloc per Range request)
    let mut stream_buf: Option<Vec<u8>> = None;
    let mut request_line = String::with_capacity(128);
    let mut header_line = String::with_capacity(128);

    loop {
        request_line.clear();
        match reader.read_line(&mut request_line) {
            Ok(0) | Err(_) => return,
            Ok(_) => {}
        }

        let trimmed = request_line.trim();
        if trimmed.is_empty() {
            continue;
        }

        let mut parts = trimmed.split_whitespace();
        let method = parts.next().unwrap_or("");
        let target = parts.next().unwrap_or("");
        let version = parts.next().unwrap_or("HTTP/1.1");

        let mut range_header: Option<String> = None;
        let mut connection_close = version.eq_ignore_ascii_case("HTTP/1.0");
        let mut header_count: usize = 0;
        const MAX_HTTP_HEADERS: usize = 64;

        loop {
            header_line.clear();
            match reader.read_line(&mut header_line) {
                Ok(0) | Err(_) => return,
                Ok(_) => {}
            }
            let h = header_line.trim();
            if h.is_empty() {
                break;
            }
            header_count += 1;
            if header_count > MAX_HTTP_HEADERS {
                return;
            }
            if let Some((k, v)) = h.split_once(':') {
                if k.eq_ignore_ascii_case("range") {
                    range_header = Some(v.trim().to_string());
                } else if k.eq_ignore_ascii_case("connection") {
                    if v.eq_ignore_ascii_case("close")
                        || v.to_ascii_lowercase().contains("close")
                    {
                        connection_close = true;
                    } else if v.eq_ignore_ascii_case("keep-alive")
                        || v.to_ascii_lowercase().contains("keep-alive")
                    {
                        connection_close = false;
                    }
                }
            }
        }

        let conn_hdr = if connection_close { "close" } else { "keep-alive" };

        if method == "OPTIONS" {
            let resp = format!(
                "HTTP/1.1 204 No Content\r\n\
                 Access-Control-Allow-Origin: *\r\n\
                 Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n\
                 Access-Control-Allow-Headers: Range\r\n\
                 Access-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges\r\n\
                 Connection: {}\r\n\r\n",
                conn_hdr
            );
            if stream.write_all(resp.as_bytes()).is_err() || connection_close {
                return;
            }
            continue;
        }

        if method != "GET" && method != "HEAD" {
            let resp = format!(
                "HTTP/1.1 405 Method Not Allowed\r\nContent-Length: 0\r\nConnection: {}\r\n\r\n",
                conn_hdr
            );
            let _ = stream.write_all(resp.as_bytes());
            if connection_close {
                return;
            }
            continue;
        }

        // Route format: /m/<token>/<id>
        let path_part = target.split('?').next().unwrap_or("");
        let file_path = path_part.strip_prefix(&state.path_prefix).and_then(|id| {
            state
                .files
                .read()
                .ok()
                .and_then(|map| map.get(id).cloned())
        });

        let Some(path) = file_path else {
            let resp = format!(
                "HTTP/1.1 404 Not Found\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: 0\r\nConnection: {}\r\n\r\n",
                conn_hdr
            );
            if stream.write_all(resp.as_bytes()).is_err() || connection_close {
                return;
            }
            continue;
        };

        let Ok(mut file) = File::open(&path) else {
            let resp = format!(
                "HTTP/1.1 404 Not Found\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: 0\r\nConnection: {}\r\n\r\n",
                conn_hdr
            );
            if stream.write_all(resp.as_bytes()).is_err() || connection_close {
                return;
            }
            continue;
        };

        let Ok(meta) = file.metadata() else {
            return;
        };
        let file_len = meta.len();
        let mime = mime_for_path(&path);

        let (status_line, start, end, extra_headers) = if let Some(ref rh) = range_header {
            match parse_range_header(rh, file_len) {
                Some((s, e)) => (
                    "HTTP/1.1 206 Partial Content",
                    s,
                    e,
                    format!("Content-Range: bytes {}-{}/{}\r\n", s, e, file_len),
                ),
                None => {
                    let resp = format!(
                        "HTTP/1.1 416 Range Not Satisfiable\r\n\
                         Content-Range: bytes */{}\r\n\
                         Access-Control-Allow-Origin: *\r\n\
                         Content-Length: 0\r\n\
                         Connection: {}\r\n\r\n",
                        file_len, conn_hdr
                    );
                    if stream.write_all(resp.as_bytes()).is_err() || connection_close {
                        return;
                    }
                    continue;
                }
            }
        } else {
            (
                "HTTP/1.1 200 OK",
                0,
                file_len.saturating_sub(1),
                String::new(),
            )
        };

        let content_len = if file_len == 0 { 0 } else { end - start + 1 };
        let header = format!(
            "{}\r\n\
             Content-Type: {}\r\n\
             Content-Length: {}\r\n\
             Accept-Ranges: bytes\r\n\
             {}\
             Cache-Control: public, max-age=3600\r\n\
             Access-Control-Allow-Origin: *\r\n\
             Access-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges\r\n\
             Connection: {}\r\n\r\n",
            status_line, mime, content_len, extra_headers, conn_hdr
        );

        if stream.write_all(header.as_bytes()).is_err() {
            return;
        }

        if method == "GET" && content_len > 0 {
            if file.seek(SeekFrom::Start(start)).is_err() {
                return;
            }
            let buf = stream_buf.get_or_insert_with(|| vec![0u8; 64 * 1024]);
            let mut remaining = content_len;
            while remaining > 0 {
                let to_read = (remaining as usize).min(buf.len());
                match file.read(&mut buf[..to_read]) {
                    Ok(0) => {
                        // Early EOF (e.g. file truncated): close keep-alive socket to avoid HTTP desync
                        return;
                    }
                    Ok(n) => {
                        if stream.write_all(&buf[..n]).is_err() {
                            return;
                        }
                        remaining -= n as u64;
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(_) => return,
                }
            }
        }

        if connection_close {
            return;
        }
    }
}

fn ensure_server() -> &'static MediaServerState {
    MEDIA_SERVER.get_or_init(|| {
        let listener =
            TcpListener::bind("127.0.0.1:0").expect("failed to bind local media server");
        let port = listener
            .local_addr()
            .expect("failed to read media server addr")
            .port();
        let token = generate_token();
        let path_prefix = format!("/m/{}/", token);

        let state_ref: &'static MediaServerState = Box::leak(Box::new(MediaServerState {
            port,
            token,
            path_prefix,
            files: RwLock::new(HashMap::new()),
            reverse: RwLock::new(HashMap::new()),
        }));

        thread::Builder::new()
            .name("kroma-media-http".into())
            .spawn(move || {
                for stream in listener.incoming().flatten() {
                    let s = state_ref;
                    thread::spawn(move || handle_connection(stream, s));
                }
            })
            .expect("failed to spawn media server thread");

        state_ref
    })
}

/// Initializes the local loopback HTTP Range streaming server (idempotent).
pub fn init() {
    let _ = ensure_server();
}

/// Registers a local filesystem path in the server allowlist and returns its fast
/// `http://127.0.0.1:<port>/m/<token>/<id>` URL with full HTTP 206 byte-range support.
///
/// Using localhost HTTP instead of Tauri's `asset://` WKURLSchemeHandler allows macOS
/// WKWebView / AVFoundation to engage its native multi-threaded hardware streaming
/// & VideoToolbox decode pipeline with zero main-thread IPC stalls.
pub fn register_path(path: &Path) -> String {
    let state = ensure_server();
    let canonical = path.to_path_buf();

    if let Ok(rev) = state.reverse.read() {
        if let Some(existing_id) = rev.get(&canonical) {
            return format!(
                "http://127.0.0.1:{}/m/{}/{}",
                state.port, state.token, existing_id
            );
        }
    }

    let id = path_id(&canonical);
    if let Ok(mut files) = state.files.write() {
        files.insert(id.clone(), canonical.clone());
    }
    if let Ok(mut rev) = state.reverse.write() {
        rev.insert(canonical, id.clone());
    }

    format!("http://127.0.0.1:{}/m/{}/{}", state.port, state.token, id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_local_http_range_streaming() {
        let tmp = std::env::temp_dir().join("kroma_range_test.bin");
        let payload: Vec<u8> = (0u8..=255u8).cycle().take(64 * 1024).collect();
        std::fs::write(&tmp, &payload).unwrap();

        let url = register_path(&tmp);
        assert!(url.starts_with("http://127.0.0.1:"));

        // Parse port & path from url
        let rest = url.strip_prefix("http://127.0.0.1:").unwrap();
        let (port_str, req_path) = rest.split_once('/').unwrap();
        let port: u16 = port_str.parse().unwrap();

        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        let req = format!(
            "GET /{} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nRange: bytes=100-199\r\nConnection: close\r\n\r\n",
            req_path, port
        );
        stream.write_all(req.as_bytes()).unwrap();

        let mut resp = Vec::new();
        stream.read_to_end(&mut resp).unwrap();

        let sep = resp
            .windows(4)
            .position(|w| w == b"\r\n\r\n")
            .expect("missing http header separator");
        let headers = String::from_utf8_lossy(&resp[..sep]);
        let body = &resp[sep + 4..];

        assert!(headers.starts_with("HTTP/1.1 206 Partial Content"));
        assert!(headers.contains("Accept-Ranges: bytes"));
        assert!(headers.contains("Content-Range: bytes 100-199/65536"));
        assert!(headers.contains("Access-Control-Allow-Origin: *"));
        assert_eq!(body.len(), 100);
        assert_eq!(body, &payload[100..200]);

        let _ = std::fs::remove_file(&tmp);
    }
}
