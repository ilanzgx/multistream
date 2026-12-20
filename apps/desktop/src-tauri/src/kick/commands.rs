use tauri::{AppHandle, Emitter, State};

use std::collections::HashSet;

use super::error::KickError;
use super::oauth;
use super::state::{KickAuthState, KickState};

#[tauri::command]
pub async fn kick_login(
    app: AppHandle,
    state: State<'_, KickState>,
    locale: Option<String>,
) -> Result<(), KickError> {
    let http = reqwest::Client::builder()
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36")
        .use_rustls_tls()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(KickError::Http)?;

    let locale_str = locale.as_deref().unwrap_or("en");

    let (callback_tx, callback_rx) =
        tokio::sync::oneshot::channel::<Result<(String, String), String>>();

    {
        let mut tx_guard = state.oauth_callback_tx.lock().await;
        if tx_guard.is_some() {
            return Err(KickError::OAuth(
                "An authentication is already in progress.".to_owned(),
            ));
        }
        *tx_guard = Some(callback_tx);
    }

    let auth_info = oauth::start_pkce_flow(&app, &http, locale_str, callback_rx).await;

    *state.oauth_callback_tx.lock().await = None;

    let auth_info = auth_info?;

    oauth::store_auth(&auth_info)?;
    *state.auth.lock().await = Some(auth_info.clone());

    let _ = app.emit(
        "kick-auth-changed",
        KickAuthState {
            authenticated: true,
            username: Some(auth_info.username.clone()),
        },
    );

    Ok(())
}

#[tauri::command]
pub async fn kick_cancel_login(state: State<'_, KickState>) -> Result<(), KickError> {
    let tx = state.oauth_callback_tx.lock().await.take();
    if let Some(tx) = tx {
        let _ = tx.send(Err("Login cancelled by user".to_owned()));
    }
    Ok(())
}

#[tauri::command]
pub async fn kick_handle_callback(
    app: AppHandle,
    state: State<'_, KickState>,
    code: String,
    oauth_state: String,
) -> Result<(), KickError> {
    let tx = state.oauth_callback_tx.lock().await.take();
    if let Some(tx) = tx {
        let _ = tx.send(Ok((code, oauth_state)));
    } else {
        let _ = app.emit("kick-auth-error", "OAuth callback arrived after timeout");
    }
    Ok(())
}

#[tauri::command]
pub async fn kick_logout(app: AppHandle, state: State<'_, KickState>) -> Result<(), KickError> {
    *state.auth.lock().await = None;

    oauth::clear_auth();
    let _ = app.emit(
        "kick-auth-changed",
        KickAuthState {
            authenticated: false,
            username: None,
        },
    );

    Ok(())
}

#[tauri::command]
pub async fn kick_get_auth_state(state: State<'_, KickState>) -> Result<KickAuthState, KickError> {
    let auth = state.auth.lock().await;
    Ok(KickAuthState {
        authenticated: auth.is_some(),
        username: auth.as_ref().map(|a| a.username.clone()),
    })
}

pub fn init_stored_auth() -> Option<super::state::KickAuthInfo> {
    if let Some(auth) = oauth::load_auth() {
        if is_auth_valid(&auth) {
            return Some(auth);
        } else {
            oauth::clear_auth();
            return None;
        }
    }
    None
}

async fn refresh_kick_token_locked(
    app: &AppHandle,
    state: &State<'_, KickState>,
    http: &reqwest::Client,
    failed_refresh_token: &str,
) -> Result<super::state::KickAuthInfo, KickError> {
    let _lock = state.auth_refresh_lock.lock().await;

    let current_auth = state.auth.lock().await.clone();
    if let Some(auth) = current_auth {
        if auth.refresh_token != failed_refresh_token {
            return Ok(auth);
        }
    }

    match super::oauth::refresh_token(http, failed_refresh_token).await {
        Ok(new_auth) => {
            super::oauth::store_auth(&new_auth)?;
            *state.auth.lock().await = Some(new_auth.clone());
            Ok(new_auth)
        }
        Err(e) => {
            if matches!(e, KickError::TokenRefreshFailed) {
                *state.auth.lock().await = None;
                super::oauth::clear_auth();
                let _ = app.emit(
                    "kick-auth-changed",
                    KickAuthState {
                        authenticated: false,
                        username: None,
                    },
                );
            }
            Err(e)
        }
    }
}

pub(crate) fn is_valid_kick_reply_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && !id.starts_with("local-")
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

#[tauri::command]
pub async fn kick_send_message(
    app: AppHandle,
    broadcaster_user_id: u64,
    message: String,
    reply_to_message_id: Option<String>,
    state: State<'_, KickState>,
) -> Result<(), KickError> {
    if let Some(id) = reply_to_message_id.as_deref() {
        if !is_valid_kick_reply_id(id) {
            return Err(KickError::Validation("Invalid reply target".to_owned()));
        }
    }

    let auth = {
        let auth_guard = state.auth.lock().await;
        auth_guard.clone()
    };

    let auth = auth.ok_or_else(|| KickError::OAuth("Not authenticated with Kick".to_string()))?;

    let http = reqwest::Client::builder()
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36")
        .use_rustls_tls()
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(KickError::Http)?;

    match super::api::send_message(
        &http,
        &auth,
        broadcaster_user_id,
        &message,
        reply_to_message_id.clone(),
    )
    .await
    {
        Ok(_) => Ok(()),
        Err(e) => {
            if let KickError::OAuth(msg) = &e {
                if is_retryable_auth_error(msg) {
                    let new_auth =
                        refresh_kick_token_locked(&app, &state, &http, &auth.refresh_token).await?;
                    super::api::send_message(
                        &http,
                        &new_auth,
                        broadcaster_user_id,
                        &message,
                        reply_to_message_id,
                    )
                    .await?;
                    return Ok(());
                }
            }
            Err(e)
        }
    }
}

#[tauri::command]
pub async fn kick_set_channels(
    app: AppHandle,
    channels: Vec<(String, u64)>,
) -> Result<(), KickError> {
    let channels_set: HashSet<(String, u64)> = channels.into_iter().collect();
    super::pusher::update_kick_subscriptions(&app, channels_set).await;
    Ok(())
}

#[tauri::command]
pub async fn kick_get_messages(
    state: State<'_, KickState>,
) -> Result<Vec<super::state::KickChatMessage>, KickError> {
    let buffer = state.messages.lock().await;
    Ok(buffer.iter().cloned().collect())
}

#[tauri::command]
pub async fn kick_get_connection_state(
    state: State<'_, KickState>,
) -> Result<super::state::KickConnectionStateEvent, KickError> {
    let conn_state = *state.connection_state.lock().await;
    Ok(super::state::KickConnectionStateEvent { state: conn_state })
}

#[tauri::command]
pub async fn kick_get_hls_url(channel: String) -> Result<String, KickError> {
    let http = reqwest::Client::builder()
        .use_rustls_tls()
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(KickError::Http)?;

    super::api::fetch_hls_data_uri(&http, &channel).await
}

pub(crate) fn is_auth_valid(auth: &super::state::KickAuthInfo) -> bool {
    auth.has_chat_write
}

pub(crate) fn is_retryable_auth_error(msg: &str) -> bool {
    msg.contains("Auth error sending message: 401")
        || msg.contains("Auth error sending message: 403")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn should_validate_kick_reply_ids() {
        assert!(is_valid_kick_reply_id(
            "828f83bb-e391-4c78-9e91-af35a172840e"
        ));
        assert!(is_valid_kick_reply_id("msg_12345"));
        assert!(is_valid_kick_reply_id("ABC-DEF-123"));

        assert!(!is_valid_kick_reply_id(""));
        assert!(!is_valid_kick_reply_id("local-12345678"));
        assert!(!is_valid_kick_reply_id("bad id with spaces"));
        assert!(!is_valid_kick_reply_id("injection\r\nCRLF"));
        assert!(!is_valid_kick_reply_id(&"a".repeat(129)));
    }

    #[test]
    fn should_validate_auth_correctly() {
        let valid = super::super::state::KickAuthInfo {
            access_token: "".to_string(),
            refresh_token: "".to_string(),
            username: "".to_string(),
            has_chat_write: true,
        };
        assert!(is_auth_valid(&valid));

        let invalid = super::super::state::KickAuthInfo {
            access_token: "".to_string(),
            refresh_token: "".to_string(),
            username: "".to_string(),
            has_chat_write: false,
        };
        assert!(!is_auth_valid(&invalid));
    }

    #[test]
    fn should_detect_retryable_auth_error() {
        assert!(is_retryable_auth_error("Auth error sending message: 401"));
        assert!(is_retryable_auth_error("Auth error sending message: 403"));

        assert!(!is_retryable_auth_error("Auth error sending message: 429"));
        assert!(!is_retryable_auth_error("Rate limited by Kick API"));
        assert!(!is_retryable_auth_error("Failed to send message: 500"));
    }
}
