mod engine;
mod commands;
pub mod media_server;
pub mod state;

use tauri::Manager;

use tauri::menu::{MenuBuilder, SubmenuBuilder};
use tauri::Emitter;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    engine::init();
    media_server::init();
    
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            app.manage(state::AppState::default());
            
            // Build Native OS Application Menu (macOS menu bar / Windows window menu)
            let file_menu = SubmenuBuilder::new(app, "File")
                .text("new_project", "New Project\tCmdOrCtrl+N")
                .text("open_project", "Open Project...\tCmdOrCtrl+O")
                .separator()
                .text("save_project", "Save Project\tCmdOrCtrl+S")
                .text("save_project_as", "Save Project As...\tCmdOrCtrl+Shift+S")
                .separator()
                .text("import_media", "Import Media...\tCmdOrCtrl+I")
                .separator()
                .text("export_frame", "Export Frame...\tCmdOrCtrl+Shift+E")
                .separator()
                .close_window()
                .quit()
                .build()?;

            let edit_menu = SubmenuBuilder::new(app, "Edit")
                .text("undo_action", "Undo\tCmdOrCtrl+Z")
                .text("redo_action", "Redo\tCmdOrCtrl+Shift+Z")
                .separator()
                .cut()
                .copy()
                .paste()
                .separator()
                .text("delete_clip", "Delete Clip\tBackspace")
                .build()?;

            let clip_menu = SubmenuBuilder::new(app, "Clip")
                .text("razor_cut", "Razor Cut at Playhead\tC")
                .build()?;

            let seq_menu = SubmenuBuilder::new(app, "Sequence")
                .text("mark_in", "Mark In\t{")
                .text("mark_out", "Mark Out\t}")
                .separator()
                .text("play_pause", "Play / Pause\tSpace")
                .build()?;

            let help_menu = SubmenuBuilder::new(app, "Help")
                .text("about_app", "About Cekcok Kroma")
                .build()?;

            let menu = MenuBuilder::new(app)
                .items(&[&file_menu, &edit_menu, &clip_menu, &seq_menu, &help_menu])
                .build()?;

            app.set_menu(menu)?;

            Ok(())
        })
        .on_menu_event(|app, event| {
            let action_id = event.id().as_ref();
            // Emit menu event to frontend window
            let _ = app.emit("native-menu-action", action_id);
        })
        .register_uri_scheme_protocol("kromavideo", |_app, request| {
            let uri = request.uri().to_string();
            let mut path = "";
            let mut t = "0";
            if let Some(query) = uri.split('?').nth(1) {
                for param in query.split('&') {
                    if param.starts_with("path=") {
                        path = &param[5..];
                    } else if param.starts_with("t=") {
                        t = &param[2..];
                    }
                }
            }
            
            let path = urlencoding::decode(path).unwrap_or(std::borrow::Cow::Borrowed("")).into_owned();

            if path.is_empty() {
                return tauri::http::Response::builder()
                    .status(400)
                    .body(Vec::new())
                    .unwrap();
            }

            let ffmpeg = commands::media::resolve_binary("ffmpeg");
            let output = match commands::media::silent_command(&ffmpeg)
                .args([
                    "-v", "error",
                    "-ss", t,
                    "-noaccurate_seek",
                    "-i", &path,
                    "-vframes", "1",
                    "-s", "160x90",
                    "-threads", "1",
                    "-f", "image2",
                    "-vcodec", "mjpeg",
                    "-"
                ])
                .output()
            {
                Ok(out) if out.status.success() => out.stdout,
                _ => {
                    return tauri::http::Response::builder()
                        .status(500)
                        .body(Vec::new())
                        .unwrap();
                }
            };

            tauri::http::Response::builder()
                .header("Content-Type", "image/jpeg")
                .header("Access-Control-Allow-Origin", "*")
                .body(output)
                .unwrap()
        })
        .invoke_handler(tauri::generate_handler![
            commands::greet,
            commands::get_video_metadata,
            commands::get_audio_waveform,
            commands::export_frame,
            commands::save_project,
            commands::load_project,
            commands::get_state,
            commands::add_media_to_bin,
            commands::add_media_batch_to_bin,
            commands::drop_clip_to_timeline,
            commands::delete_clip,
            commands::undo_action_cmd,
            commands::redo_action_cmd,
            commands::split_clip_cmd,
            commands::trim_clip_cmd,
            commands::get_playback_schedule,
            commands::media::check_ffmpeg_available,
            commands::media::get_media_stream_url,
            commands::media::probe_media_fast,
            commands::media::build_media_proxy,
            commands::media::extract_video_thumbnails,
            commands::media::reveal_in_folder,
            commands::media::cleanup_temp_files,
            commands::media::prepare_media_for_editing,
            commands::media::write_temp_media_raw,
            commands::media::transcode_exported_video,
            commands::native_export::export_sequence_native,
            commands::native_export::cancel_native_export
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
