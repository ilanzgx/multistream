use tauri::{AppHandle, Emitter, Manager, State};

use super::api::{
    check_channels_status_batch, fetch_live_streams, get_youtube_client,
    resolve_channel_live_status, search_youtube_channels,
};
use super::auth;
use super::chat;
use super::error::YouTubeError;
use super::state::{YouTubeAuthInfo, YouTubeAuthState, YouTubeSendReceipt, YouTubeState};
use super::types::{YouTubeChannelStatus, YouTubeSearchResult, YouTubeSuggestedStream};

#[tauri::command]
pub async fn youtube_get_suggested_streams(
    locale: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<YouTubeSuggestedStream>, String> {
    fetch_live_streams(locale.as_deref(), limit.unwrap_or(30)).await
}

#[tauri::command]
pub async fn youtube_resolve_live_id(channel_or_handle: String) -> Result<Option<String>, String> {
    let client = get_youtube_client();
    let status = resolve_channel_live_status(client, &channel_or_handle).await;
    if let Some(status) = status {
        if status.is_live && status.video_id.is_some() {
            Ok(status.video_id)
        } else {
            Ok(None)
        }
    } else {
        Ok(None)
    }
}

#[tauri::command]
pub async fn youtube_check_channels_status(
    channels: Vec<String>,
) -> Result<Vec<YouTubeChannelStatus>, String> {
    let client = get_youtube_client();
    Ok(check_channels_status_batch(client, channels).await)
}

#[tauri::command]
pub async fn youtube_search_channels(query: String) -> Result<Vec<YouTubeSearchResult>, String> {
    let client = get_youtube_client();
    search_youtube_channels(client, &query).await
}

fn emit_auth_state(app: &AppHandle, auth: Option<&YouTubeAuthInfo>) {
    let _ = app.emit("youtube-auth-changed", auth_state(auth));
}

fn auth_state(auth: Option<&YouTubeAuthInfo>) -> YouTubeAuthState {
    YouTubeAuthState {
        authenticated: auth.is_some(),
        username: auth.map(|info| info.username.clone()),
        avatar_url: auth.and_then(|info| info.avatar_url.clone()),
    }
}

#[tauri::command]
pub async fn youtube_restore_auth(app: AppHandle) {
    let state = app.state::<YouTubeState>();
    let Ok(_attempt) = state.restoring_auth.try_lock() else {
        state.retry_restore.notify_one();
        return;
    };
    if state.auth_generation() != 0 {
        return;
    }
    let Some(saved) = auth::load_auth() else {
        return;
    };
    let Ok(http) = auth::build_innertube_http_client() else {
        return;
    };
    for delay in [0, 5, 15, 30, 60] {
        if delay != 0 {
            tokio::select! {
                _ = tokio::time::sleep(std::time::Duration::from_secs(delay)) => {}
                _ = state.retry_restore.notified() => {}
            }
        }
        super::limits::AUTH.wait().await;
        if state.auth_generation() != 0 {
            return;
        }
        let mut stored = saved.clone();
        let result = auth::validate_stored_auth(&http, &mut stored).await;
        let Some(mut current) = state.lock_startup_auth().await else {
            return;
        };
        if !apply_restore(&mut current, stored, result, || {
            chat::clear_stored_auth(&app)
        }) {
            continue;
        }
        state.advance_auth_generation();
        emit_auth_state(&app, current.as_ref());
        if current.is_none() {
            let _ = app.emit("youtube-auth-expired", ());
        }
        drop(current);
        chat::resubscribe_all_channels(&app).await;
        return;
    }
}

pub(super) fn apply_restore(
    current: &mut Option<YouTubeAuthInfo>,
    stored: YouTubeAuthInfo,
    result: Result<bool, YouTubeError>,
    clear_saved: impl FnOnce(),
) -> bool {
    match result {
        Ok(changed) => {
            if changed {
                if let Err(error) = auth::store_auth(&stored) {
                    log::warn!("[YouTubeAuth] Could not save validated credentials: {error}");
                }
            }
            *current = Some(stored);
        }
        Err(YouTubeError::AuthExpired) => clear_saved(),
        Err(_) => return false,
    }
    true
}

#[tauri::command]
pub async fn youtube_login(
    app: AppHandle,
    state: State<'_, YouTubeState>,
    attempt_id: u64,
) -> Result<bool, YouTubeError> {
    let current = state.auth.lock().await;
    let generation = state.auth_generation();
    let Some(mut cancel_rx) = state.login_attempt.lock().await.start(attempt_id)? else {
        return Ok(false);
    };
    drop(current);

    let outcome = async {
        let cookies = auth::start_webview_login(&app, &state, attempt_id, &mut cancel_rx).await?;
        let http = auth::build_innertube_http_client()?;
        let info = tokio::select! {
            biased;
            _ = &mut cancel_rx => return Err(YouTubeError::LoginCancelled),
            result = auth::authenticate_from_cookies(&http, cookies) => result?,
        };
        let Some(mut current) = state.lock_current_auth(generation).await else {
            return Ok(false);
        };
        let attempt = state.login_attempt.lock().await;
        if attempt.is_cancelled(attempt_id) {
            return Err(YouTubeError::LoginCancelled);
        }
        auth::store_auth(&info)?;
        *state.sends.lock().await = Default::default();
        *current = Some(info);
        state.advance_auth_generation();
        emit_auth_state(&app, current.as_ref());
        Ok(true)
    }
    .await;

    let mut attempt = state.login_attempt.lock().await;
    attempt.finish();
    let cancelled = attempt.is_cancelled(attempt_id);
    drop(attempt);
    state.login_finished.notify_waiters();
    match outcome {
        Ok(true) => {
            chat::resubscribe_all_channels(&app).await;
            Ok(true)
        }
        Ok(false) | Err(YouTubeError::LoginCancelled) => Ok(false),
        Err(error) if !cancelled => Err(error),
        Err(_) => Ok(false),
    }
}

#[tauri::command]
pub async fn youtube_cancel_login(
    state: State<'_, YouTubeState>,
    attempt_id: u64,
) -> Result<(), YouTubeError> {
    state.login_attempt.lock().await.cancel(attempt_id);
    Ok(())
}

#[tauri::command]
pub async fn youtube_logout(
    app: AppHandle,
    state: State<'_, YouTubeState>,
) -> Result<(), YouTubeError> {
    let mut current = state.auth.lock().await;
    *state.sends.lock().await = Default::default();
    *current = None;
    state.advance_auth_generation();
    let _ = app.emit(
        "youtube-auth-changed",
        YouTubeAuthState {
            authenticated: false,
            username: None,
            avatar_url: None,
        },
    );

    chat::clear_stored_auth(&app);
    drop(current);
    chat::resubscribe_all_channels(&app).await;

    Ok(())
}

#[tauri::command]
pub async fn youtube_get_auth_state(
    state: State<'_, YouTubeState>,
) -> Result<YouTubeAuthState, YouTubeError> {
    let auth_guard = state.auth.lock().await;
    Ok(auth_state(auth_guard.as_ref()))
}

#[tauri::command]
pub async fn youtube_set_channels(
    app: AppHandle,
    channels: Vec<String>,
) -> Result<(), YouTubeError> {
    chat::update_youtube_subscriptions(&app, channels).await;
    Ok(())
}

#[tauri::command]
pub async fn youtube_send_message(
    app: AppHandle,
    video_id: String,
    message: String,
) -> Result<YouTubeSendReceipt, YouTubeError> {
    chat::send_chat_message(&app, &video_id, &message)
        .await
        .map_err(|error| super::limits::WRITE.write_error(error))
}

#[tauri::command]
pub async fn youtube_subscribe_channel(
    app: AppHandle,
    video_id: String,
) -> Result<(), YouTubeError> {
    chat::subscribe_to_channel(&app, &video_id)
        .await
        .map_err(|error| super::limits::WRITE.write_error(error))
}
