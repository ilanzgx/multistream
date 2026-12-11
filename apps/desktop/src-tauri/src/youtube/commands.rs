use tauri::{AppHandle, Emitter, State};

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

pub fn init_stored_auth() -> Option<YouTubeAuthInfo> {
    auth::load_auth()
}

#[tauri::command]
pub async fn youtube_login(
    app: AppHandle,
    state: State<'_, YouTubeState>,
) -> Result<(), YouTubeError> {
    let generation = state.auth_generation();
    let (cancel_tx, cancel_rx) = tokio::sync::oneshot::channel::<Result<(), String>>();

    {
        let mut guard = state.login_cancel_tx.lock().await;
        if guard.is_some() {
            return Err(YouTubeError::Auth(
                "An authentication is already in progress.".to_owned(),
            ));
        }
        *guard = Some(cancel_tx);
    }

    let cookies_result = auth::start_webview_login(&app, cancel_rx).await;
    *state.login_cancel_tx.lock().await = None;

    let cookies = cookies_result?;
    let http = auth::build_innertube_http_client()?;
    let auth_info = auth::authenticate_from_cookies(&http, cookies).await?;

    let Some(mut current) = state.lock_current_auth(generation).await else {
        return Ok(());
    };
    auth::store_auth(&auth_info)?;
    *current = Some(auth_info.clone());
    state.advance_auth_generation();

    let _ = app.emit(
        "youtube-auth-changed",
        YouTubeAuthState {
            authenticated: true,
            username: Some(auth_info.username.clone()),
            avatar_url: auth_info.avatar_url.clone(),
        },
    );

    drop(current);
    chat::resubscribe_all_channels(&app).await;

    Ok(())
}

#[tauri::command]
pub async fn youtube_cancel_login(state: State<'_, YouTubeState>) -> Result<(), YouTubeError> {
    let tx = state.login_cancel_tx.lock().await.take();
    if let Some(tx) = tx {
        let _ = tx.send(Err("Login cancelled by user".to_owned()));
    }
    Ok(())
}

#[tauri::command]
pub async fn youtube_logout(
    app: AppHandle,
    state: State<'_, YouTubeState>,
) -> Result<(), YouTubeError> {
    let mut current = state.auth.lock().await;
    *current = None;
    state.advance_auth_generation();
    auth::clear_auth();

    let _ = app.emit(
        "youtube-auth-changed",
        YouTubeAuthState {
            authenticated: false,
            username: None,
            avatar_url: None,
        },
    );

    drop(current);
    chat::resubscribe_all_channels(&app).await;

    Ok(())
}

#[tauri::command]
pub async fn youtube_get_auth_state(
    state: State<'_, YouTubeState>,
) -> Result<YouTubeAuthState, YouTubeError> {
    let auth_guard = state.auth.lock().await;
    Ok(YouTubeAuthState {
        authenticated: auth_guard.is_some(),
        username: auth_guard.as_ref().map(|a| a.username.clone()),
        avatar_url: auth_guard.as_ref().and_then(|a| a.avatar_url.clone()),
    })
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
    chat::send_chat_message(&app, &video_id, &message).await
}

#[tauri::command]
pub async fn youtube_subscribe_channel(
    app: AppHandle,
    video_id: String,
) -> Result<(), YouTubeError> {
    chat::subscribe_to_channel(&app, &video_id).await
}
