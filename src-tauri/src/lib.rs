mod commands;
pub mod media_server;

use tauri::menu::{MenuBuilder, SubmenuBuilder};
use tauri::Emitter;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    media_server::init();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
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
                .text("check_updates", "Check for Updates...")
                .separator()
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
        .invoke_handler(tauri::generate_handler![
            commands::get_audio_waveform,
            commands::media::check_ffmpeg_available,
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
