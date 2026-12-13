use serde::Serialize;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum YouTubeError {
    #[error("YOUTUBE_THROTTLED")]
    Throttled,
    #[error("YouTube write cooldown")]
    WriteCooldown(u64),
    #[error("Login required")]
    LoginRequired,
    #[error("HTTP request failed: {0}")]
    Http(#[from] reqwest::Error),

    #[error("Authentication failed: {0}")]
    Auth(String),

    #[error("YouTube session expired")]
    AuthExpired,

    #[error("YouTube login cancelled")]
    LoginCancelled,

    #[error("Chat error: {0}")]
    Chat(String),

    #[error("Validation error: {0}")]
    Validation(String),

    #[error("Storage error: {0}")]
    Storage(String),

    #[error("WebView error: {0}")]
    Webview(String),
}

impl Serialize for YouTubeError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        if let Self::WriteCooldown(ms) = self {
            return serde_json::json!({ "youtubeWriteCooldownMs": ms }).serialize(serializer);
        }
        serializer.serialize_str(&self.to_string())
    }
}
