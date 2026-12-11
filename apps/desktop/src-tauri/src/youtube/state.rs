use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use tokio::sync::{Mutex, MutexGuard};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct YouTubeAuthInfo {
    pub cookies: HashMap<String, String>,
    pub username: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub channel_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avatar_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_id: Option<String>,
    #[serde(default = "default_auth_user")]
    pub auth_user: String,
}

fn default_auth_user() -> String {
    "0".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct YouTubeAuthState {
    pub authenticated: bool,
    pub username: Option<String>,
    pub avatar_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum YouTubeMessageRun {
    Text { content: String },
    Emote { code: String, url: String },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct YouTubeMessageMeta {
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub amount: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub header: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct YouTubeChatMessage {
    pub id: String,
    pub channel: String,
    pub username: String,
    pub display_name: String,
    pub message: String,
    pub timestamp_ms: i64,
    pub color: Option<String>,
    pub badges: Vec<String>,
    pub emotes: Option<String>,
    pub runs: Vec<YouTubeMessageRun>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub youtube_meta: Option<YouTubeMessageMeta>,
    pub platform: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct YouTubeSendReceipt {
    pub message: Option<YouTubeChatMessage>,
    pub channel_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct YouTubeConnectionStateEvent {
    pub channel: String,
    pub state: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct YouTubeChatRestrictionEvent {
    pub channel: String,
    pub restricted: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct YouTubeTickerItem {
    pub id: String,
    pub channel: String,
    pub kind: String,
    pub author: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub avatar_url: Option<String>,
    pub amount: String,
    pub message: String,
    pub runs: Vec<YouTubeMessageRun>,
    pub duration_sec: u64,
    pub full_duration_sec: u64,
    pub accent_color: String,
    pub received_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct YouTubeEmote {
    pub code: String,
    pub emoji_id: String,
    pub url: String,
    pub is_channel: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct YouTubeEmotesEvent {
    pub channel: String,
    pub emotes: Vec<YouTubeEmote>,
}

#[derive(Debug, Clone)]
pub struct YouTubeLiveChatContext {
    pub api_key: String,
    pub client_version: String,
    pub visitor_data: Option<String>,
    pub channel_id: Option<String>,
    pub subscribe_params: Option<String>,
    pub send_params: Option<String>,
    pub emote_ids: HashMap<String, String>,
}

type LoginCancelSender = tokio::sync::oneshot::Sender<Result<(), String>>;

pub struct YouTubeState {
    pub auth: Mutex<Option<YouTubeAuthInfo>>,
    auth_generation: AtomicU64,
    pub login_cancel_tx: Mutex<Option<LoginCancelSender>>,
    pub chat_tasks: Mutex<HashMap<String, tokio::sync::oneshot::Sender<()>>>,
    pub send_contexts: Mutex<HashMap<String, YouTubeLiveChatContext>>,
}

impl YouTubeState {
    pub fn new() -> Self {
        Self {
            auth: Mutex::new(None),
            auth_generation: AtomicU64::new(0),
            login_cancel_tx: Mutex::new(None),
            chat_tasks: Mutex::new(HashMap::new()),
            send_contexts: Mutex::new(HashMap::new()),
        }
    }

    pub fn auth_generation(&self) -> u64 {
        self.auth_generation.load(Ordering::Relaxed)
    }

    pub fn advance_auth_generation(&self) {
        self.auth_generation.fetch_add(1, Ordering::Relaxed);
    }

    pub async fn lock_current_auth(
        &self,
        generation: u64,
    ) -> Option<MutexGuard<'_, Option<YouTubeAuthInfo>>> {
        let auth = self.auth.lock().await;
        (self.auth_generation() == generation).then_some(auth)
    }
}

impl Default for YouTubeState {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn rejects_an_auth_update_after_the_session_changes() {
        // Arrange
        let state = YouTubeState::new();
        let old_generation = state.auth_generation();

        // Act
        let auth = state.auth.lock().await;
        state.advance_auth_generation();
        drop(auth);

        // Assert
        assert!(state.lock_current_auth(old_generation).await.is_none());
        assert!(state
            .lock_current_auth(state.auth_generation())
            .await
            .is_some());
    }
}
