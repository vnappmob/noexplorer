//! NoExplorer backend.
//!
//! The webview UI (`/src`) calls the `#[tauri::command]` functions registered in [`run`]
//! via `invoke(...)`. Long transfers run as background jobs that stream progress to the UI
//! through the `"job"` event (see [`jobs`]) and to the tray menu (see [`tray`]).
//!
//! Module map (see `docs/ARCHITECTURE.md` for the full picture):
//! - [`config`]   — S3 accounts (profiles) + General settings: persisted JSON + S3 client
//! - [`state`]    — shared app state (settings, client, cancel flags)
//! - [`jobs`]     — background job bookkeeping + progress events
//! - [`remote`]   — S3 browsing: list, size, presign, read, mkdir, delete
//! - [`transfer`] — upload / download / open engine (multipart, concurrency)
//! - [`local`]    — local filesystem browsing for the left pane
//! - [`tray`]     — tray/menu-bar icon, live transfer status, background running
//! - [`autostart`] — launch at login (LaunchAgent with bundle id / Run key / .desktop)
//! - [`util`]     — small pure helpers (path safety, labels, error text)
//!
//! Plugins: opener, dialog, updater + process (auto-update & relaunch),
//! single-instance. Launch at login is our own [`autostart`] module (started with `--hidden`).

mod ahead;
mod appmenu;
mod archive;
mod askpass;
mod autostart;
mod azure;
mod clipboard;
mod cloud;
mod compare;
mod config;
mod devices;
mod diag;
mod dragout;
mod epub;
mod fileops;
mod framerate;
// HEIC through Windows' or Linux's own decoder; macOS has ImageIO.
#[cfg(all(not(target_os = "macos"), not(feature = "bundled-hevc")))]
mod heicsys;
mod iphone;
mod iphone_backup;
mod jobs;
mod jumpmenu;
mod leftovers;
mod linux;
mod local;
mod media;
mod oauth;
mod office;
mod officecells;
mod officecsv;
mod officeedit;
mod officeformula;
mod officesheet;
mod officetext;
mod onedrive;
mod openwith;
mod passwords;
mod perf;
mod photoedit;
mod pictures;
mod provider;
mod proxy;
mod push;
mod rar;
mod remote;
mod resume;
mod s3;
mod scan;
mod scrollphase;
mod search;
mod secrets;
mod sftp;
mod sizes;
mod speedtest;
mod state;
mod stream;
mod sync;
mod textedit;
mod thumbs;
mod tls;
mod transfer;
mod trash;
mod tray;
mod unpack;
mod util;
mod video;
mod viewer;
mod webdav;
mod webpage;
mod windows;
mod winstate;

use tauri::{Manager, WindowEvent};

/// Passed by the autostart launcher: start in the tray without showing the window.
pub(crate) const HIDDEN_ARG: &str = "--hidden";

/// Async worker threads. The work on them is network I/O and short CPU bursts (blocking work goes
/// to `spawn_blocking`, which has its own pool); Tauri's default of one per core gave 12 parked
/// threads on an M-series Mac (ADR-057).
const ASYNC_WORKERS: usize = 2;

/// Gives Tauri a tokio runtime with [`ASYNC_WORKERS`] workers instead of its one-per-core default.
fn use_small_runtime() {
    let Ok(rt) = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(ASYNC_WORKERS)
        .thread_name("tokio-rt-worker")
        .enable_all()
        .build()
    else {
        return; // Tauri builds its default one
    };
    tauri::async_runtime::set(rt.handle().clone());
    // Lives as long as the app: Tauri only keeps the handle.
    std::mem::forget(rt);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Started by `ssh` as its askpass program: answer and exit, no app (askpass.rs).
    askpass::run_if_asked();
    use_small_runtime();
    let app = tauri::Builder::default()
        // Must be first: a second launch just focuses the running instance (which may be in the tray).
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| tray::show_main(app)))
        // Right after single-instance: only the running app trims its webview cache (thumbs.rs).
        .plugin(thumbs::web_cache_plugin())
        // 120 frames a second on ProMotion screens instead of WebKit's 60 (framerate.rs).
        .plugin(framerate::plugin())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        // The macOS menu bar (appmenu.rs): its clicks go to the window that sent the menu.
        .on_menu_event(|app, ev| appmenu::on_event(app, ev.id().as_ref()))
        // Local files and previews of providers without presigned URLs stream through nxr://
        // (proxy.rs), answered on the main thread (`proxy::respond`).
        .register_asynchronous_uri_scheme_protocol("nxr", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn(async move {
                let res = proxy::handle(app.clone(), request).await;
                proxy::respond(&app, responder, res);
            });
        })
        .manage(state::AppState::default())
        .setup(|app| {
            secrets::init(app.handle());
            let settings = config::load_settings(app.handle());
            resume::init(app.handle());
            thumbs::init(app.handle());
            iphone_backup::init(app.handle());
            officeedit::init(app.handle());
            diag::init(app.handle());
            perf::init(app.handle());
            let g = &settings.general;
            resume::set_speed_limit(g.speed_limit_kbps);
            thumbs::set_cache_mb(g.thumb_cache_mb);
            app.state::<state::AppState>().set_settings(settings.clone());
            jumpmenu::setup(app.handle()); // before the tray: its account rows read the places
            scrollphase::install(app.handle());
            tray::setup(app.handle(), &settings)?;
            // After set_settings: the schedulers start only when the sync experiment is on. After the
            // tray: it lists the pairs.
            sync::init(app.handle());
            // Clean previews left over from earlier sessions.
            let _ = std::fs::remove_dir_all(transfer::temp_root());
            leftovers::init(app.handle());
            sizes::setup(app.handle());
            devices::setup(app.handle());
            autostart::refresh(app.handle());
            // The window is made hidden (tauri.conf.json): put back the size and place it had last
            // time (winstate.rs) first, then show it where it belongs, with nothing sliding in.
            let full = app.get_webview_window("main").is_some_and(|w| winstate::restore(&w));
            // Login starts run hidden; an update relaunch reuses that argument, so it asks to show.
            if std::env::args().any(|a| a == HIDDEN_ARG) && !tray::take_relaunch_marker(app.handle()) {
                tray::hide_main(app.handle());
            } else {
                let app = app.handle().clone();
                winstate::then_show(move || {
                    tray::show_main(&app);
                    if let (true, Some(w)) = (full, app.get_webview_window("main")) {
                        let _ = w.set_fullscreen(true);
                    }
                });
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            let app = window.app_handle();
            match event {
                // The main window's close button → hide to the tray (transfers keep running), unless
                // disabled in Settings. With other windows open it only hides too: they still need
                // the app. Other windows close for real (windows.rs).
                // Preview open: the close button means "back", so it closes the preview only.
                WindowEvent::CloseRequested { api, .. } if windows::has_preview(window.label()) => {
                    api.prevent_close();
                    let to = tauri::EventTarget::webview_window(window.label());
                    let _ = tauri::Emitter::emit_to(app, to, "close-preview", ());
                }
                WindowEvent::CloseRequested { api, .. } if window.label() == "main" => {
                    let others = app.webview_windows().keys().any(|l| windows::is_extra(l));
                    if others || app.state::<state::AppState>().settings().general.run_in_background {
                        api.prevent_close();
                        tray::hide_main(app);
                    }
                }
                // Only a close by the user: quitting the app doesn't ask, so those windows come back.
                WindowEvent::CloseRequested { .. } if windows::is_extra(window.label()) => {
                    windows::closed(app, window.label());
                }
                WindowEvent::Moved(_) | WindowEvent::Resized(_) => winstate::track(window),
                WindowEvent::Destroyed if windows::is_doc(window.label()) => {
                    windows::doc_closed(window.label());
                    tray::windows_changed(app);
                }
                WindowEvent::Destroyed if windows::is_extra(window.label()) => {
                    jumpmenu::forget(app, window.label());
                    tray::windows_changed(app);
                    // The last window closed while the main one was hidden and background running is off.
                    let shown = app.webview_windows().values().any(|w| w.is_visible().unwrap_or(false));
                    if !shown && !app.state::<state::AppState>().settings().general.run_in_background {
                        app.exit(0);
                    }
                }
                _ => {}
            }
        })
        // Keep this list in sync with the command table in docs/ARCHITECTURE.md.
        .invoke_handler(tauri::generate_handler![
            config::get_settings,
            windows::open_window,
            windows::open_doc_window,
            windows::preview_open,
            dragout::share_local,
            windows::restore_windows,
            windows::set_title,
            windows::print_window,
            windows::window_at,
            windows::xdrag,
            config::test_profile,
            config::save_profile,
            config::delete_profile,
            config::set_active_profile,
            config::reorder_profiles,
            config::save_general,
            autostart::autostart_enabled,
            autostart::set_autostart,
            remote::list_buckets,
            remote::list,
            remote::remote_size,
            remote::presign,
            remote::media_url,
            stream::local_media_url,
            linux::linux_about,
            stream::media_flow,
            viewer::text_part,
            viewer::archive_list,
            viewer::viewer_cancel,
            epub::epub_open,
            epub::epub_close,
            webpage::page_open,
            webpage::page_close,
            archive::compress_local,
            archive::extract_local,
            archive::compress_remote,
            archive::extract_remote,
            passwords::archive_password,
            sync::sync_pairs,
            sync::sync_save,
            sync::sync_remove,
            sync::sync_now,
            sync::sync_resolve,
            sync::sync_restart,
            sync::sync_set_mode,
            sync::sync_tree,
            sync::sync_scan,
            sync::sync_cloud,
            sync::sync_versions,
            sync::sync_restore,
            sync::sync_status,
            sync::sync_verify,
            sync::sync_repair,
            remote::read_text,
            remote::create_bucket,
            remote::bucket_policy,
            remote::set_bucket_policy,
            remote::public_url,
            remote::mkdir,
            remote::delete,
            jobs::cancel,
            transfer::upload,
            transfer::download,
            transfer::open_object,
            dragout::drag_out,
            jumpmenu::set_jump_menu,
            jumpmenu::show_place,
            dragout::drag_foreign,
            dragout::drag_out_prepare,
            local::list_local,
            local::local_size,
            local::volume_info,
            iphone::iphone_devices,
            iphone::iphone_about,
            devices::iphone_connected,
            iphone_backup::iphone_backup,
            iphone_backup::iphone_backup_info,
            iphone_backup::iphone_delete_backup,
            sizes::folder_sizes,
            webdav::nextcloud_login,
            webdav::cancel_login,
            onedrive::onedrive_login,
            speedtest::speed_test,
            compare::compare,
            transfer::upload_rel,
            transfer::download_rel,
            transfer::copy_remote,
            fileops::rename_local,
            fileops::move_local,
            fileops::duplicate_local,
            fileops::remote_move,
            resume::interrupted_jobs,
            resume::dismiss_interrupted,
            resume::resume_job,
            resume::pause,
            tls::cert_fingerprint,
            sizes::stop_sizes,
            trash::trash_local,
            trash::restore_trashed,
            trash::delete_local,
            fileops::copy_local,
            clipboard::clip_files_set,
            clipboard::clip_files_get,
            openwith::local_info,
            openwith::open_with_apps,
            openwith::open_with_apps_for,
            openwith::open_with,
            appmenu::set_app_menu,
            local::read_local_text,
            local::mkdir_local,
            local::eject_drive,
            local::open_local,
            local::reveal,
            diag::log_file,
            perf::perf_push,
            perf::perf_on,
            thumbs::thumb_cache_info,
            media::media_info,
            video::video_ready,
            video::video_smaller,
            office::office_open,
            office::office_page,
            office::office_text,
            office::office_font,
            office::office_sheet,
            office::office_sheet_full,
            office::office_prefetch,
            office::office_drawings,
            office::office_tile,
            office::office_find,
            office::office_find_all,
            office::office_stats,
            office::office_notes,
            office::office_sheet_pages,
            office::office_close,
            officeedit::office_edit_start,
            officeedit::office_edit_act,
            officeedit::office_edit_apply,
            officeedit::office_edit_block,
            officeedit::office_edit_cell,
            officeedit::office_edit_filters,
            officeedit::office_edit_places,
            officeedit::office_edit_read,
            officeedit::office_edit_text,
            officeedit::office_edit_undo,
            officeedit::office_edit_check,
            officeedit::office_edit_save,
            officeedit::office_edit_save_copy,
            officeedit::office_edit_discard,
            officeedit::office_recovered,
            officeedit::office_recover,
            officeedit::office_recover_drop,
            officeedit::office_versions,
            officeedit::office_version_copy,
            textedit::text_edit_open,
            textedit::text_edit_check,
            textedit::text_edit_save,
            textedit::text_edit_copy,
            textedit::text_edit_draft,
            textedit::text_edit_end,
            photoedit::photo_info,
            photoedit::photo_check,
            photoedit::photo_save,
            thumbs::clear_thumb_cache,
            search::search_local,
            search::search_remote,
            search::cancel_search,
            tray::show_after_relaunch,
            tray::relaunch_updated,
            tray::window_visible,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app, event| {
        // macOS: clicking the Dock icon while the window is hidden brings it back.
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen { .. } = event {
            tray::show_main(app);
        }
        #[cfg(not(target_os = "macos"))]
        let _ = (app, event);
    });
}
