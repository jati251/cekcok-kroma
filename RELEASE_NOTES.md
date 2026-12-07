# Cekcok Kroma Release Notes

## v0.2.1
- **Check for Updates & Startup Auto-Check**: Added native *Help → Check for Updates...* and app menu trigger, silent startup update check, interactive download/signature-verification progress modal (`UpdateModal`), and automatic restart & apply via `tauri-plugin-process`.

## v0.2.0
- **GPU WebGL2 Single-Canvas Compositor**: Replaced stacked DOM `<video>` & CSS filters with a WebGL2 shader pipeline (transform, color grading, opacity/fade, 9-tap GPU blur, cached text textures, Canvas2D fallback) and `src`-pooled decoders across split cuts.
- **Virtualized Canvas Timeline**: Replaced DOM ruler ticks and SVG waveforms with HiDPI `<canvas>` renderers, added horizontal clip virtualization, single shared context menu, zero-rerender drag/trim via DOM refs, and cached `sequenceDuration`.
- **Zero-Stall Rust Media & Export Pipeline**: Disabled forced background proxy transcoding for native hardware-decodable videos (H.264/HEVC), switched audio waveform extraction to streaming O(N) memory, capped thumbnail concurrency, and added `yuv420p` opaque fast-path in native FFmpeg export.
- **Codebase Cleanup & Native Menu**: Removed unused legacy Rust modules/commands and `kromavideo://` protocol, unified duplicate engine/text/timeline utilities, wired macOS/Windows native menu actions, and split Vite vendor chunks.

## v0.1.0-alpha
- Initial project scaffold and setup.
- Configured Tauri v2 with Rust backend architecture.
- Feature-driven frontend with React 19, Vite, and TailwindCSS v4.
- Added Framer Motion for smooth animations and custom drag-and-drop interactions across panels (Media Bin, Program Monitor, Timeline).
- Set up automated CI/CD deployment using GitHub Actions and MinIO S3 for auto-updating capabilities.
