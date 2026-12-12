use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use tokio::sync::{Mutex, MutexGuard, Notify};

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

#[derive(Default)]
pub struct YouTubeLoginAttempt {
    cancelled_through: u64,
    active_id: Option<u64>,
    cancel: Option<tokio::sync::oneshot::Sender<()>>,
}

impl YouTubeLoginAttempt {
    pub fn is_cancelled(&self, id: u64) -> bool {
        id <= self.cancelled_through
    }

    pub fn is_active(&self) -> bool {
        self.active_id.is_some()
    }

    pub fn start(
        &mut self,
        id: u64,
    ) -> Result<Option<tokio::sync::oneshot::Receiver<()>>, super::error::YouTubeError> {
        if self.is_cancelled(id) {
            return Ok(None);
        }
        if self.is_active() {
            return Err(super::error::YouTubeError::Auth(
                "An authentication is already in progress.".into(),
            ));
        }
        let (sender, receiver) = tokio::sync::oneshot::channel();
        self.active_id = Some(id);
        self.cancel = Some(sender);
        Ok(Some(receiver))
    }

    pub fn cancel(&mut self, id: u64) {
        self.cancelled_through = self.cancelled_through.max(id);
        if self.active_id == Some(id) {
            if let Some(sender) = self.cancel.take() {
                let _ = sender.send(());
            }
        }
    }

    pub fn finish(&mut self) {
        self.active_id = None;
        self.cancel = None;
    }
}

pub struct YouTubeChatTask {
    pub identity: std::sync::Arc<()>,
    pub shutdown: tokio::sync::oneshot::Sender<()>,
}

pub struct YouTubeState {
    pub auth: Mutex<Option<YouTubeAuthInfo>>,
    auth_generation: AtomicU64,
    pub login_attempt: Mutex<YouTubeLoginAttempt>,
    pub pending_subscriptions: Mutex<HashMap<String, std::time::Instant>>,
    pub sends: Mutex<super::limits::Sends>,
    pub restoring_auth: Mutex<()>,
    pub retry_restore: Notify,
    pub login_finished: Notify,
    pub chat_tasks: Mutex<HashMap<String, YouTubeChatTask>>,
    pub send_contexts: Mutex<HashMap<String, YouTubeLiveChatContext>>,
}

impl YouTubeState {
    pub fn new() -> Self {
        Self {
            auth: Mutex::new(None),
            auth_generation: AtomicU64::new(0),
            login_attempt: Mutex::new(YouTubeLoginAttempt::default()),
            pending_subscriptions: Mutex::default(),
            sends: Mutex::default(),
            restoring_auth: Mutex::new(()),
            retry_restore: Notify::new(),
            login_finished: Notify::new(),
            chat_tasks: Mutex::new(HashMap::new()),
            send_contexts: Mutex::new(HashMap::new()),
        }
    }

    pub fn auth_generation(&self) -> u64 {
        self.auth_generation.load(Ordering::Relaxed)
    }

    pub async fn lock_startup_auth(&self) -> Option<MutexGuard<'_, Option<YouTubeAuthInfo>>> {
        loop {
            let finished = self.login_finished.notified();
            let current = self.lock_current_auth(0).await?;
            if !self.login_attempt.lock().await.is_active() {
                return Some(current);
            }
            drop(current);
            finished.await;
        }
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
    async fn startup_validation_waits_for_login_and_only_resumes_after_cancellation() {
        for committed in [false, true] {
            // Arrange
            let state = YouTubeState::new();
            let _cancel = state.login_attempt.lock().await.start(1).unwrap();
            let restore = state.lock_startup_auth();
            tokio::pin!(restore);

            // Act
            tokio::select! {
                biased;
                _ = &mut restore => panic!("restore raced the active login"),
                _ = tokio::task::yield_now() => {}
            }
            if committed {
                state.advance_auth_generation();
            } else {
                state.login_attempt.lock().await.cancel(1);
            }
            state.login_attempt.lock().await.finish();
            state.login_finished.notify_waiters();

            // Assert
            assert_eq!(restore.await.is_some(), !committed);
        }
    }

    #[test]
    fn cancelled_login_cannot_start_or_commit_after_cookies_are_captured() {
        // Arrange
        let mut attempt = YouTubeLoginAttempt::default();
        attempt.cancel(1);
        let mut active = attempt.start(2).unwrap().unwrap();

        // Act
        let cancelled_before_start = attempt.start(1).unwrap();
        attempt.cancel(2);
        let signalled = active.try_recv();
        let cancelled_after_capture = attempt.is_cancelled(2);

        // Assert
        assert!(cancelled_before_start.is_none());
        assert!(signalled.is_ok());
        assert!(cancelled_after_capture);
        assert!(attempt.start(3).is_err());
        attempt.finish();
        assert!(attempt.start(3).unwrap().is_some());
    }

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
