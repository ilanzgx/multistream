use serde_json::{json, Value};
use std::time::Duration;
use tokio::time::{sleep, Instant};

#[derive(Debug, PartialEq)]
pub(super) enum Broadcast {
    Live(String),
    Ended,
    Unknown,
}

fn parse(stream: Option<&Value>) -> Broadcast {
    match stream {
        Some(Value::Null) => Broadcast::Ended,
        Some(v) => match &v["id"] {
            Value::String(id) if !id.is_empty() => Broadcast::Live(id.clone()),
            Value::Number(id) => Broadcast::Live(id.to_string()),
            _ => Broadcast::Unknown,
        },
        None => Broadcast::Unknown,
    }
}

pub(super) async fn identify(platform: &str, channel: &str) -> Broadcast {
    if platform == "youtube" {
        return Broadcast::Live(channel.into());
    }
    let Ok(client) = reqwest::Client::builder()
        .timeout(Duration::from_secs(4))
        .build()
    else {
        return Broadcast::Unknown;
    };
    let request = if platform == "kick" {
        client
            .get(format!("https://kick.com/api/v2/channels/{channel}"))
            .header("Accept", "application/json")
    } else {
        client.post("https://gql.twitch.tv/gql").header("Client-ID","kimne78kx3ncx6brgo4mv6wki5h1ko")
        .json(&json!({"query":"query Live($login:String!){user(login:$login){stream{id}}}", "variables":{"login":channel}}))
    };
    let Ok(response) = request.send().await.and_then(|r| r.error_for_status()) else {
        return Broadcast::Unknown;
    };
    let Ok(body) = response.json::<Value>().await else {
        return Broadcast::Unknown;
    };
    if body.get("errors").is_some() {
        return Broadcast::Unknown;
    }
    parse(body.pointer(if platform == "kick" {
        "/livestream"
    } else {
        "/data/user/stream"
    }))
}

#[derive(Debug, PartialEq)]
pub(super) enum RetryOutcome {
    Resume,
    Ended,
    ChangedBroadcast,
    TimedOut,
    Unidentified,
}

#[derive(Default)]
pub(super) struct Retry {
    pub deadline: Option<Instant>,
    attempts: usize,
}

impl Retry {
    pub async fn after_exit(
        &mut self,
        platform: &str,
        channel: &str,
        original: &mut Option<Broadcast>,
        identity: impl std::future::Future<Output = Broadcast>,
    ) -> RetryOutcome {
        let id = match original {
            Some(id) => id,
            None => original.insert(identity.await),
        };
        self.next(platform, channel, id).await
    }

    async fn next(&mut self, platform: &str, channel: &str, original: &Broadcast) -> RetryOutcome {
        match original {
            Broadcast::Unknown => return RetryOutcome::Unidentified,
            Broadcast::Ended => return RetryOutcome::Ended,
            Broadcast::Live(_) => {}
        }
        self.next_with(original, || async {
            // A clean Streamlink exit can also mean a stalled YouTube playlist.
            if platform == "youtube" {
                match crate::youtube::api::recording_video_live(channel).await {
                    Some(true) => Broadcast::Live(channel.to_owned()),
                    Some(false) => Broadcast::Ended,
                    None => Broadcast::Unknown,
                }
            } else {
                identify(platform, channel).await
            }
        })
        .await
    }

    async fn next_with<F: std::future::Future<Output = Broadcast>>(
        &mut self,
        original: &Broadcast,
        identify: impl Fn() -> F,
    ) -> RetryOutcome {
        let deadline = *self
            .deadline
            .get_or_insert_with(|| Instant::now() + Duration::from_secs(60));
        tokio::time::timeout_at(deadline, async {
            loop {
                let delay = [2, 5, 10, 20][self.attempts.min(3)];
                self.attempts += 1;
                sleep(Duration::from_secs(delay)).await;
                match identify().await {
                    Broadcast::Unknown => continue,
                    Broadcast::Ended => return RetryOutcome::Ended,
                    current if current == *original => return RetryOutcome::Resume,
                    _ => return RetryOutcome::ChangedBroadcast,
                }
            }
        })
        .await
        .unwrap_or(RetryOutcome::TimedOut)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn unidentified_broadcast_is_not_a_confirmed_end() {
        // Arrange
        let mut retry = Retry::default();
        // Act
        let early = retry
            .after_exit("kick", "alice", &mut Some(Broadcast::Unknown), async {
                panic!("already identified")
            })
            .await;
        let late = retry
            .after_exit("kick", "alice", &mut None, async { Broadcast::Unknown })
            .await;
        let ended = retry.next("kick", "alice", &Broadcast::Ended).await;
        // Assert
        assert_eq!(early, RetryOutcome::Unidentified);
        assert_eq!(late, early);
        assert_eq!(ended, RetryOutcome::Ended);
        assert!(retry.deadline.is_none());
    }

    #[tokio::test]
    async fn cancellation_drops_pending_retry_and_does_not_extend_deadline() {
        // Arrange
        let mut retry = Retry::default();
        let original = Broadcast::Live("video".into());

        // Act
        let cancelled = tokio::time::timeout(
            Duration::from_millis(10),
            retry.next("youtube", "video", &original),
        )
        .await;
        let deadline = Instant::now();
        retry.deadline = Some(deadline);
        let expired = retry.next("youtube", "video", &original).await;

        // Assert
        assert!(cancelled.is_err());
        assert_eq!(expired, RetryOutcome::TimedOut);
        assert_eq!(retry.deadline, Some(deadline));
    }

    #[tokio::test]
    async fn resumes_only_the_same_video_after_an_interruption() {
        // Arrange
        let original = Broadcast::Live("video".into());
        let mut same = Retry::default();
        let mut changed = Retry::default();
        let mut ended = Retry::default();

        // Act
        let (offline, resume, reject) = tokio::join!(
            ended.next_with(&original, || async { Broadcast::Ended }),
            same.next_with(&original, || async { Broadcast::Live("video".into()) }),
            changed.next_with(&original, || async { Broadcast::Live("another".into()) })
        );

        // Assert
        assert_eq!(offline, RetryOutcome::Ended);
        assert_eq!(resume, RetryOutcome::Resume);
        assert_eq!(reject, RetryOutcome::ChangedBroadcast);
    }

    #[test]
    fn separates_offline_and_missing_data_from_broadcast_ids() {
        // Arrange
        let kick = json!({"id":123});
        let twitch = json!({"id":"456"});
        // Act
        let ids = [
            parse(Some(&kick)),
            parse(Some(&twitch)),
            parse(None),
            parse(Some(&Value::Null)),
        ];
        // Assert
        assert_eq!(
            ids,
            [
                Broadcast::Live("123".into()),
                Broadcast::Live("456".into()),
                Broadcast::Unknown,
                Broadcast::Ended
            ]
        );
    }
}
