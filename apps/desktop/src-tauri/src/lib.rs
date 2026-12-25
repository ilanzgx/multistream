use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::window::Color;
use tauri::{Emitter, Manager};

pub mod linux_graphics;
mod models;

mod notifications;
mod screenshot;

mod audio;
use audio::transcriber::TranscriptionState;

mod twitch;
use twitch::commands::{
    twitch_cancel_login, twitch_get_auth_state, twitch_get_connection_state,
    twitch_get_followed_streams, twitch_get_hls_url, twitch_get_messages, twitch_login,
    twitch_logout, twitch_send_message, twitch_set_channels,
};
use twitch::state::TwitchState;

mod kick;
use kick::commands::{
    kick_cancel_login, kick_get_auth_state, kick_get_connection_state, kick_get_hls_url,
    kick_get_messages, kick_handle_callback, kick_login, kick_logout, kick_send_message,
    kick_set_channels,
};
use kick::state::KickState;

mod youtube;
use youtube::commands::{
    youtube_cancel_login, youtube_check_channels_status, youtube_get_auth_state,
    youtube_get_suggested_streams, youtube_login, youtube_logout, youtube_resolve_live_id,
    youtube_restore_auth, youtube_search_channels, youtube_send_message, youtube_set_channels,
    youtube_subscribe_channel,
};
use youtube::state::YouTubeState;

mod gallery;
mod recording;
use recording::commands::{
    dismiss_orphan_recording, is_recording, is_recording_supported_cmd, list_recordings,
    open_recording_folder, recover_orphan_recording, scan_orphans, start_recording, stop_recording,
};
use recording::installer::{
    recording_check_dependencies, recording_get_env_size, recording_install_dependencies,
    recording_uninstall_dependencies,
};
use recording::RecordingManager;

mod network;
use network::check_network_connectivity;

// fixed port
const LOCALHOST_PORT: u16 = 14831;

#[cfg(debug_assertions)]
fn is_qa_isolated() -> bool {
    std::env::var("MULTISTREAM_QA_ISOLATED").as_deref() == Ok("1")
}

#[cfg(not(debug_assertions))]
fn is_qa_isolated() -> bool {
    false
}

fn localhost_port() -> u16 {
    #[cfg(debug_assertions)]
    if let Ok(raw) = std::env::var("MULTISTREAM_LOCALHOST_PORT") {
        if let Ok(port) = raw.parse::<u16>() {
            return port;
        }
    }
    LOCALHOST_PORT
}

#[cfg(debug_assertions)]
fn mcp_bridge_port() -> u16 {
    std::env::var("TAURI_MCP_BRIDGE_PORT")
        .ok()
        .and_then(|raw| raw.parse::<u16>().ok())
        .unwrap_or(9223)
}

// realistic Chrome user-agent to avoid Cloudflare/Google WebView fingerprint detection
pub(crate) const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";

// Windows WebView2 requires all windows in the same app to share identical
// browser arguments and user agent, otherwise it crashes.
pub(crate) const BROWSER_ARGS: &str =
    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection \
                                       --disable-background-timer-throttling \
                                       --disable-backgrounding-occluded-windows \
                                       --disable-renderer-backgrounding \
                                       --autoplay-policy=no-user-gesture-required";

const SCREENSHOT_SCRIPT: &str = include_str!("core/screenshot_capture.js");
const KEYBOARD_SCRIPT: &str = include_str!("core/keyboard_shortcuts.js");
const TAB_AUDIO_SCRIPT: &str = include_str!("core/tab_audio.js");

const STREAM_FILTER_SCRIPT: &str = include_str!("core/stream_filter.js");

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};

static SPLASH_DISMISSED: AtomicBool = AtomicBool::new(false);
static SHUTDOWN_INITIATED: AtomicBool = AtomicBool::new(false);
static NEEDS_DEFAULT_RESTORE_SIZE: AtomicBool = AtomicBool::new(false);
static INITIAL_WORK_AREA_WIDTH: AtomicU32 = AtomicU32::new(0);
static INITIAL_WORK_AREA_HEIGHT: AtomicU32 = AtomicU32::new(0);

#[tauri::command]
async fn open_credentials_folder(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;

    let folder = dirs::config_dir()
        .ok_or_else(|| "Could not resolve the user configuration directory".to_owned())?
        .join("multistream");
    std::fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
    app.opener()
        .open_path(folder.to_string_lossy().into_owned(), None::<String>)
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn splashscreen_ready(app: tauri::AppHandle) -> Result<(), String> {
    if !SPLASH_DISMISSED.load(Ordering::Relaxed) {
        if let Some(splash) = app.get_webview_window("splashscreen") {
            let _ = splash.show();
        }
    }
    Ok(())
}

#[tauri::command]
async fn close_splashscreen(app: tauri::AppHandle) -> Result<(), String> {
    SPLASH_DISMISSED.store(true, Ordering::Relaxed);
    linux_graphics::mark_boot_healthy();
    if let Some(splash) = app.get_webview_window("splashscreen") {
        let _ = splash.close();
    }
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.show();
        let _ = main.unminimize();
        let _ = main.set_focus();
    }
    Ok(())
}

// this works on Windows, Linux and maybe macOS
// dont touch this, unless you know what you are doing
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 1. Initialize universal core plugins
    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_store::Builder::new().build());

    // 2. Conditionally inject desktop-only plugins mid-chain
    // This prevents compilation errors if the project targets mobile platforms later
    #[cfg(desktop)]
    if !is_qa_isolated() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();

                let mut deep_links = Vec::new();
                for arg in args {
                    if arg.starts_with("multistream://") {
                        deep_links.push(arg.clone());
                    }
                }
                if !deep_links.is_empty() {
                    let _ = app.emit("deep-link://new-url", deep_links);
                }
            }
        }));
    }

    #[cfg(debug_assertions)]
    {
        builder = builder.plugin(
            tauri_plugin_mcp_bridge::Builder::new()
                .bind_address("127.0.0.1")
                .base_port(mcp_bridge_port())
                .build(),
        );
    }

    // 3. Chain the remaining cross-platform plugins and bind IPC commands
    builder
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_localhost::Builder::new(localhost_port()).build())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_deep_link::init())
        .invoke_handler(tauri::generate_handler![
            open_credentials_folder,
            notifications::send_notification,
            gallery::gallery_action,
            gallery::gallery_folder,
            gallery::gallery_page,
            gallery::media::gallery_preview,
            screenshot::save_screenshot,
            screenshot::open_screenshot_folder,
            audio::transcriber::is_transcription_supported,
            audio::transcriber::download_whisper_model,
            audio::transcriber::cancel_whisper_download,
            audio::transcriber::delete_whisper_model,
            audio::transcriber::get_transcription_status,
            audio::transcriber::start_transcription,
            audio::transcriber::stop_transcription,
            audio::transcriber::set_chunk_duration,
            twitch_login,
            twitch_cancel_login,
            twitch_logout,
            twitch_get_auth_state,
            twitch_set_channels,
            twitch_get_messages,
            twitch_get_connection_state,
            twitch_send_message,
            kick_login,
            kick_cancel_login,
            kick_handle_callback,
            kick_logout,
            kick_get_auth_state,
            kick_send_message,
            kick_set_channels,
            kick_get_messages,
            kick_get_connection_state,
            kick_get_hls_url,
            twitch_get_followed_streams,
            twitch_get_hls_url,
            start_recording,
            stop_recording,
            is_recording,
            list_recordings,
            recording::commands::open_recording_file,
            recording::commands::delete_recording_file,
            open_recording_folder,
            recording::thumbnail::recording_thumbnail,
            recover_orphan_recording,
            dismiss_orphan_recording,
            is_recording_supported_cmd,
            recording_check_dependencies,
            recording_install_dependencies,
            recording_uninstall_dependencies,
            recording_get_env_size,
            scan_orphans,
            splashscreen_ready,
            close_splashscreen,
            youtube_get_suggested_streams,
            youtube_resolve_live_id,
            youtube_check_channels_status,
            youtube_search_channels,
            youtube_login,
            youtube_cancel_login,
            youtube_logout,
            youtube_get_auth_state,
            youtube_restore_auth,
            youtube_set_channels,
            youtube_send_message,
            youtube_subscribe_channel,
            check_network_connectivity,
            linux_graphics::linux_get_graphics_status,
            linux_graphics::linux_set_hardware_acceleration,
            linux_graphics::linux_confirm_hardware_acceleration,
            linux_graphics::linux_acknowledge_graphics_revert,
            linux_graphics::linux_restart_app,
        ])
        .setup(move |app| {
            network::start_network_monitor(app.handle().clone());
            app.manage(TranscriptionState(std::sync::Mutex::new(None)));
            app.manage(RecordingManager::new());
            app.manage(gallery::Gallery::default());

            let twitch_state = TwitchState::new();
            app.manage(twitch_state);
            let state = app.state::<TwitchState>();
            if let Some(stored_auth) = twitch::commands::init_stored_auth(app.handle()) {
                *state.auth.try_lock().expect("lock on startup") = Some(stored_auth.clone());

                let app_handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let Ok(http) = reqwest::Client::builder().use_rustls_tls().build() else {
                        return;
                    };
                    let state = app_handle.state::<TwitchState>();

                    match twitch::commands::try_refresh_if_needed(
                        &app_handle,
                        stored_auth,
                        &state,
                        &http,
                    )
                    .await
                    {
                        Ok(_) => {}
                        Err(twitch::error::TwitchError::TokenRefreshFailed) => {
                            twitch::commands::revoke_auth_and_notify(&app_handle, &state).await;
                        }
                        Err(_) => {}
                    }
                });
            }

            let kick_state = KickState::new();
            app.manage(kick_state);
            let state = app.state::<KickState>();
            if let Some(stored_auth) = kick::commands::init_stored_auth() {
                *state.auth.try_lock().expect("lock on startup") = Some(stored_auth.clone());

                let app_handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let Ok(http) = reqwest::Client::builder().use_rustls_tls().build() else {
                        return;
                    };
                    let state = app_handle.state::<KickState>();

                    let user_resp = http
                        .get("https://api.kick.com/public/v1/users")
                        .bearer_auth(&stored_auth.access_token)
                        .send()
                        .await;

                    match user_resp {
                        Ok(resp) if resp.status().is_success() => {
                            // Valid
                        }
                        Ok(_) => {
                            match kick::oauth::refresh_token(&http, &stored_auth.refresh_token)
                                .await
                            {
                                Ok(refreshed) => {
                                    let _ = kick::oauth::store_auth(&refreshed);
                                    *state.auth.lock().await = Some(refreshed);
                                }
                                Err(kick::error::KickError::TokenRefreshFailed) => {
                                    *state.auth.lock().await = None;
                                    kick::oauth::clear_auth();
                                    let _ = app_handle.emit(
                                        "kick-auth-changed",
                                        kick::state::KickAuthState {
                                            authenticated: false,
                                            username: None,
                                        },
                                    );
                                }
                                Err(_) => {
                                    // Network error during refresh - preserve credentials
                                }
                            }
                        }
                        Err(_) => {}
                    }
                });
            }

            let youtube_state = YouTubeState::new();
            app.manage(youtube_state);
            let app_handle = app.handle().clone();
            tauri::async_runtime::spawn(youtube::commands::youtube_restore_auth(app_handle));

            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }

            let graveyard_script = r#"
                window.addEventListener('message', (e) => {
                    if (e.data?.type === 'MULTISTREAM_GRAVEYARD_SUSPEND') {
                        // Aggressive graveyard mode
                        window.__isGraveyard = true;

                        // 1. Destroy ability to play any media
                        HTMLMediaElement.prototype.play = function() {
                            return Promise.reject(new Error("Graveyard mode"));
                        };

                        // 2. Silence and pause currently playing media
                        const silenceMedia = (v) => {
                            if (v.tagName === 'VIDEO' || v.tagName === 'AUDIO') {
                                v.muted = true;
                                v.volume = 0;
                                v.pause();
                                v.removeAttribute('autoplay');
                            }
                        };

                        document.querySelectorAll('video, audio').forEach(silenceMedia);

                        // 3. Destroy future AudioContexts
                        if (window.AudioContext || window.webkitAudioContext) {
                            const AC = window.AudioContext || window.webkitAudioContext;
                            AC.prototype.createGain = function() {
                                // Create a native gain node, but lock it at 0
                                const gain = new AC().createGain();
                                gain.gain.value = 0;
                                Object.defineProperty(gain.gain, 'value', { get: () => 0, set: () => {} });
                                return gain;
                            };
                        }

                        // 4. Watch the DOM to choke any video that spawns late
                        const observer = new MutationObserver((mutations) => {
                            mutations.forEach(m => {
                                m.addedNodes.forEach(n => {
                                    if (n.tagName === 'VIDEO' || n.tagName === 'AUDIO') silenceMedia(n);
                                    if (n.querySelectorAll) n.querySelectorAll('video, audio').forEach(silenceMedia);
                                });
                            });
                        });
                        observer.observe(document.documentElement, { childList: true, subtree: true });
                    }
                });
            "#;

            // resolve url for main window
            let url = if cfg!(debug_assertions) {
                tauri::WebviewUrl::External("http://localhost:5173".parse().unwrap())
            } else {
                tauri::WebviewUrl::External(
                    format!("http://localhost:{}", localhost_port())
                        .parse()
                        .unwrap(),
                )
            };

            // Pre-size the hidden window to the primary monitor's work area so WebView2
            // paints Frame 0 at full screen instead of flashing 1280x720 on Windows.
            let (initial_width, initial_height) = app
                .primary_monitor()
                .ok()
                .flatten()
                .map(|monitor| {
                    let scale = monitor.scale_factor();
                    let area = monitor.work_area().size;
                    let logical_w = area.width as f64 / scale;
                    let logical_h = area.height as f64 / scale;
                    INITIAL_WORK_AREA_WIDTH.store(logical_w.round() as u32, Ordering::Relaxed);
                    INITIAL_WORK_AREA_HEIGHT.store(logical_h.round() as u32, Ordering::Relaxed);
                    NEEDS_DEFAULT_RESTORE_SIZE.store(true, Ordering::Relaxed);
                    (logical_w, logical_h)
                })
                .unwrap_or((1280.0, 720.0));

            // create the main window manually
            tauri::WebviewWindowBuilder::new(app, "main", url)
                .title("Multistream")
                .visible(false)
                .inner_size(initial_width, initial_height)
                .resizable(true)
                .fullscreen(false)
                .maximized(true)
                .background_color(Color(31, 34, 39, 255))
                .user_agent(USER_AGENT)
                .additional_browser_args(BROWSER_ARGS)
                .initialization_script_for_all_frames(STREAM_FILTER_SCRIPT)
                .initialization_script_for_all_frames(graveyard_script)
                .initialization_script_for_all_frames(TAB_AUDIO_SCRIPT)
                .initialization_script_for_all_frames(SCREENSHOT_SCRIPT)
                .initialization_script_for_all_frames(KEYBOARD_SCRIPT)
                .build()?;

            // system tray
            let show_i = MenuItem::with_id(app, "show", "Show Multistream", true, None::<&str>)?;
            let quit_i = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_i, &quit_i])?;

            fn show_main_window(app: &tauri::AppHandle) {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                }
            }

            // create system tray
            let mut tray_builder = TrayIconBuilder::new();
            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            tray_builder
                .tooltip("Multistream")
                .menu(&menu)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => show_main_window(app),
                    "quit" => {
                        if let Some(webview) = app.get_webview_window("main") {
                            let _ = webview.eval(
                                "document.querySelectorAll('video, audio').forEach(el => { el.muted = true; el.pause(); });\
                                 document.querySelectorAll('iframe').forEach(function(f) { try { f.contentWindow.postMessage({type:'MULTISTREAM_GRAVEYARD_SUSPEND'}, '*'); } catch(e) {} });",
                            );
                            let _ = webview.hide();
                        }
                        if !SHUTDOWN_INITIATED.swap(true, Ordering::SeqCst) {
                            let app_clone = app.clone();
                            tauri::async_runtime::spawn(async move {
                                recording::commands::shutdown_all_recordings(&app_clone).await;
                                app_clone.exit(0);
                            });
                        }
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let tauri::tray::TrayIconEvent::Click {
                        button: tauri::tray::MouseButton::Left,
                        button_state: tauri::tray::MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main_window(tray.app_handle());
                    }
                })
                .build(app)?;

            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            if let tauri::WindowEvent::Resized(size) = event {
                if SPLASH_DISMISSED.load(Ordering::Relaxed)
                    && !window.is_maximized().unwrap_or(true)
                    && !window.is_minimized().unwrap_or(false)
                    && NEEDS_DEFAULT_RESTORE_SIZE.swap(false, Ordering::Relaxed)
                {
                    let scale = window.scale_factor().unwrap_or(1.0);
                    let logical_w = (size.width as f64 / scale).round() as u32;
                    let logical_h = (size.height as f64 / scale).round() as u32;
                    let init_w = INITIAL_WORK_AREA_WIDTH.load(Ordering::Relaxed);
                    let init_h = INITIAL_WORK_AREA_HEIGHT.load(Ordering::Relaxed);
                    // Only reset to 1280x720 on a genuine restore (near full work area),
                    // leaving Snap layouts (half/quarter screen) untouched.
                    if logical_w >= init_w.saturating_sub(40)
                        && logical_h >= init_h.saturating_sub(40)
                    {
                        let _ = window.set_size(tauri::Size::Logical(tauri::LogicalSize::new(
                            1280.0, 720.0,
                        )));
                        let _ = window.center();
                    }
                }
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();

                if let Some(webview) = window.app_handle().get_webview_window(window.label()) {
                    let _ = webview.eval(
                        "document.querySelectorAll('video, audio').forEach(el => { el.muted = true; el.pause(); });\
                         document.querySelectorAll('iframe').forEach(function(f) { try { f.contentWindow.postMessage({type:'MULTISTREAM_GRAVEYARD_SUSPEND'}, '*'); } catch(e) {} });",
                    );
                    let _ = webview.hide();
                }

                if !SHUTDOWN_INITIATED.swap(true, Ordering::SeqCst) {
                    let app = window.app_handle().clone();
                    tauri::async_runtime::spawn(async move {
                        recording::commands::shutdown_all_recordings(&app).await;
                        app.exit(0);
                    });
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                linux_graphics::release_instance_lock();
            }
        });
}
