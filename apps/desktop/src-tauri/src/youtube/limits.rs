use super::error::YouTubeError;
use reqwest::{header::RETRY_AFTER, RequestBuilder, Response};
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub static READ: Gate = Gate::new();
pub static AUTH: Gate = Gate::new();
pub static WRITE: Gate = Gate::new();

#[derive(Default)]
struct Window {
    delay: Option<(Instant, Duration)>,
    failures: usize,
}

impl Window {
    fn remaining(&self) -> Duration {
        self.delay
            .map(|(start, delay)| delay.saturating_sub(start.elapsed()))
            .unwrap_or_default()
    }

    fn throttle(&mut self, header: Option<&str>) {
        let fallback = [30, 60, 120, 300][self.failures];
        let delay = header
            .and_then(retry_after)
            .unwrap_or(Duration::from_secs(fallback));
        self.delay = Some((Instant::now(), delay.max(self.remaining())));
        self.failures = (self.failures + 1).min(3);
    }
}

fn retry_after(value: &str) -> Option<Duration> {
    let value = value.trim();
    if let Ok(seconds) = value.parse::<u64>() {
        return Some(Duration::from_secs(seconds));
    }
    let date = chrono::DateTime::parse_from_rfc2822(value).ok()?;
    Some(
        (date.to_utc() - chrono::Utc::now())
            .to_std()
            .unwrap_or_default(),
    )
}

pub struct Gate(Mutex<Window>);

impl Gate {
    const fn new() -> Self {
        Self(Mutex::new(Window {
            delay: None,
            failures: 0,
        }))
    }

    pub async fn wait(&self) {
        loop {
            let delay = self.0.lock().unwrap().remaining();
            if delay.is_zero() {
                return;
            }
            tokio::time::sleep(delay.min(Duration::from_secs(3600))).await;
        }
    }
    pub fn write_error(&self, error: YouTubeError) -> YouTubeError {
        if matches!(error, YouTubeError::Throttled) {
            let remaining = self.0.lock().unwrap().remaining();
            if !remaining.is_zero() {
                return YouTubeError::WriteCooldown(
                    remaining
                        .as_nanos()
                        .div_ceil(1_000_000)
                        .min(u64::MAX as u128) as u64,
                );
            }
        }
        error
    }

    pub fn blocked(&self) -> bool {
        !self.0.lock().unwrap().remaining().is_zero()
    }

    pub async fn send(
        &self,
        request: RequestBuilder,
        wait: bool,
    ) -> Result<Response, YouTubeError> {
        if wait {
            self.wait().await;
        } else if self.blocked() {
            return Err(YouTubeError::Throttled);
        }
        let response = request.send().await?;
        let mut window = self.0.lock().unwrap();
        if response.status() == reqwest::StatusCode::TOO_MANY_REQUESTS {
            window.throttle(
                response
                    .headers()
                    .get(RETRY_AFTER)
                    .and_then(|v| v.to_str().ok()),
            );
            return Err(YouTubeError::Throttled);
        }
        if response.status().is_success() && window.remaining().is_zero() {
            window.failures = 0;
        }
        Ok(response)
    }
}

#[derive(Default)]
pub struct Sends(Vec<(Instant, String, [u8; 32])>);
impl Sends {
    pub fn reserve(&mut self, video: &str, text: &str, now: Instant) -> Result<(), YouTubeError> {
        use sha2::{Digest, Sha256};
        let digest: [u8; 32] = Sha256::digest(text.trim().as_bytes()).into();
        self.0
            .retain(|(at, _, _)| now.duration_since(*at) < Duration::from_secs(5));
        if self.0.iter().any(|(at, id, msg)| {
            now.duration_since(*at) < Duration::from_secs(1) || (id == video && *msg == digest)
        }) {
            return Err(YouTubeError::Throttled);
        }
        self.0.push((now, video.into(), digest));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn html_throttle_blocks_new_requests_and_wait_is_cancelable() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        // Arrange
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let gate = Gate::new();
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut buf = [0; 1024];
            stream.read(&mut buf).await.unwrap();
            stream.write_all(b"HTTP/1.1 429 Too Many Requests\r\nRetry-After: 3600\r\nConnection: close\r\n\r\n<html>").await.unwrap();
        });
        // Act
        let first = gate.send(client.get(&url), false).await;
        let second = gate.send(client.get(&url), false).await;
        let waiting = tokio::time::timeout(Duration::from_millis(10), gate.wait()).await;
        server.await.unwrap();
        // Assert
        assert!(matches!(first, Err(YouTubeError::Throttled)));
        assert!(matches!(second, Err(YouTubeError::Throttled)));
        let error = gate.write_error(YouTubeError::Throttled);
        let payload = serde_json::to_value(error).unwrap();
        assert!((1..=3_600_000).contains(&payload["youtubeWriteCooldownMs"].as_u64().unwrap()));
        assert!(waiting.is_err());
        assert!(!Gate::new().blocked());
    }

    #[test]
    fn interleaved_attempts_share_one_account_window() {
        // Arrange
        let start = Instant::now();
        let mut sends = Sends::default();
        // Act
        let mut send = |id, msg, ms| {
            sends
                .reserve(id, msg, start + Duration::from_millis(ms))
                .is_ok()
        };
        let results = [
            send("A", " hi ", 0),
            send("B", "other", 999),
            send("A", "other", 1000),
            send("A", "hi", 2000),
            send("a", "hi", 2000),
            send("A", "hi", 5000),
        ];
        // Assert
        assert_eq!(results, [true, false, true, false, true, true]);
    }
    #[test]
    fn throttle_only_extends_deadlines() {
        // Arrange
        let mut window = Window::default();
        // Act
        let delays = [None, Some("bad"), None, None, None, Some("700"), Some("1")].map(|v| {
            window.throttle(v);
            window.remaining().as_secs()
        });
        // Assert
        for (actual, expected) in delays.into_iter().zip([30, 60, 120, 300, 300, 700, 700]) {
            assert!(actual.abs_diff(expected) <= 1);
        }
        assert!(retry_after("Wed, 21 Oct 2015 07:28:00 GMT").is_some());
    }
}
