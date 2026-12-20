use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use reqwest::Client;
use serde::{Deserialize, Serialize};

use super::error::KickError;
use super::state::{KickAuthInfo, KickPusherConfig};

const REALTIME_CONNECTION_URL: &str = "https://web.kick.com/api/v1/realtime/connection";
const REALTIME_AUTH_URL: &str = "https://web.kick.com/api/v1/realtime/auth/connection";
const KICK_CLIENT_ID: &str = "3fa85f64-5717-4562-b3fc-2c963f66afa6";

#[derive(Debug, Serialize)]
pub struct KickSendChatRequest {
    pub broadcaster_user_id: u64,
    pub content: String,
    #[serde(rename = "type")]
    pub msg_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reply_to_message_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct KickRealtimeResponse {
    data: Option<KickRealtimeData>,
}

#[derive(Debug, Deserialize)]
struct KickRealtimeData {
    #[serde(default)]
    connections: Vec<KickRealtimeConnection>,
}

#[derive(Debug, Deserialize)]
struct KickRealtimeConnection {
    provider: String,
    credentials: serde_json::Value,
}

pub async fn send_message(
    http: &Client,
    auth: &KickAuthInfo,
    broadcaster_user_id: u64,
    content: &str,
    reply_to_message_id: Option<String>,
) -> Result<(), KickError> {
    let url = "https://api.kick.com/public/v1/chat";
    let payload = KickSendChatRequest {
        broadcaster_user_id,
        content: content.to_string(),
        msg_type: "user".to_string(),
        reply_to_message_id,
    };

    let resp = http
        .post(url)
        .bearer_auth(&auth.access_token)
        .json(&payload)
        .send()
        .await
        .map_err(KickError::Http)?;

    map_api_status(resp.status())
}

pub async fn fetch_realtime_pusher_config(http: &Client) -> Result<KickPusherConfig, KickError> {
    let payload = serde_json::json!({
        "client": {
            "id": KICK_CLIENT_ID,
            "type": "web"
        },
        "capabilities": {
            "accepted_providers": [
                { "provider": "pusher" }
            ]
        }
    });

    let resp = http
        .post(REALTIME_CONNECTION_URL)
        .json(&payload)
        .send()
        .await
        .map_err(KickError::Http)?;

    if !resp.status().is_success() {
        return Err(KickError::WebSocket(format!(
            "Realtime connection API returned status {}",
            resp.status()
        )));
    }

    let body = resp.text().await.map_err(KickError::Http)?;
    parse_realtime_pusher_response(&body)
}

pub(crate) fn parse_realtime_pusher_response(body: &str) -> Result<KickPusherConfig, KickError> {
    let parsed: KickRealtimeResponse = serde_json::from_str(body)
        .map_err(|e| KickError::WebSocket(format!("Invalid realtime JSON: {}", e)))?;

    let connections = parsed
        .data
        .ok_or_else(|| KickError::WebSocket("Missing data in realtime response".to_string()))?
        .connections;

    let pusher_conn = connections
        .into_iter()
        .find(|c| c.provider == "pusher")
        .ok_or_else(|| {
            KickError::WebSocket("No pusher provider found in realtime response".to_string())
        })?;

    let config: KickPusherConfig = serde_json::from_value(pusher_conn.credentials)
        .map_err(|e| KickError::WebSocket(format!("Invalid pusher credentials: {}", e)))?;

    if !config.is_valid() {
        return Err(KickError::WebSocket(
            "Received malformed Pusher app_key or cluster".to_string(),
        ));
    }

    Ok(config)
}

pub async fn fetch_realtime_centrifugo_url(
    http: &Client,
    client_id: &str,
) -> Result<String, KickError> {
    let payload = serde_json::json!({
        "client": {
            "id": client_id,
            "type": "web"
        },
        "capabilities": {
            "accepted_providers": [
                { "provider": "centrifugo" },
                { "provider": "pusher" }
            ]
        }
    });

    let resp = http
        .post(REALTIME_CONNECTION_URL)
        .header("Origin", "https://kick.com")
        .json(&payload)
        .send()
        .await
        .map_err(KickError::Http)?;

    if !resp.status().is_success() {
        return Err(KickError::WebSocket(format!(
            "Realtime connection API returned status {}",
            resp.status()
        )));
    }

    let body = resp.text().await.map_err(KickError::Http)?;
    parse_realtime_centrifugo_response(&body)
}

pub(crate) fn parse_realtime_centrifugo_response(body: &str) -> Result<String, KickError> {
    let parsed: KickRealtimeResponse = serde_json::from_str(body)
        .map_err(|e| KickError::WebSocket(format!("Invalid realtime JSON: {}", e)))?;

    let connections = parsed
        .data
        .ok_or_else(|| KickError::WebSocket("Missing data in realtime response".to_string()))?
        .connections;

    let cent_conn = connections
        .into_iter()
        .find(|c| c.provider == "centrifugo")
        .ok_or_else(|| {
            KickError::WebSocket("No centrifugo provider found in realtime response".to_string())
        })?;

    let url = cent_conn
        .credentials
        .get("url")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|u| u.starts_with("wss://") && u.contains("kick.com"))
        .ok_or_else(|| KickError::WebSocket("Malformed Centrifugo WebSocket URL".to_string()))?;

    Ok(url.to_owned())
}

pub async fn fetch_realtime_guest_token(
    http: &Client,
    client_id: &str,
) -> Result<String, KickError> {
    let payload = serde_json::json!({
        "client_id": client_id
    });

    let resp = http
        .post(REALTIME_AUTH_URL)
        .header("Origin", "https://kick.com")
        .json(&payload)
        .send()
        .await
        .map_err(KickError::Http)?;

    if !resp.status().is_success() {
        return Err(KickError::WebSocket(format!(
            "Realtime auth API returned status {}",
            resp.status()
        )));
    }

    let body: serde_json::Value = resp.json().await.map_err(KickError::Http)?;
    body.pointer("/data/token")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .map(str::to_owned)
        .ok_or_else(|| KickError::WebSocket("Missing guest token in realtime auth response".into()))
}

pub(crate) fn map_api_status(status: reqwest::StatusCode) -> Result<(), KickError> {
    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        Err(KickError::OAuth(format!(
            "Auth error sending message: {}",
            status
        )))
    } else if status == reqwest::StatusCode::TOO_MANY_REQUESTS {
        Err(KickError::OAuth("Rate limited by Kick API".to_string()))
    } else if !status.is_success() {
        Err(KickError::OAuth(format!(
            "Failed to send message: {}",
            status
        )))
    } else {
        Ok(())
    }
}

pub(crate) fn is_valid_kick_slug(slug: &str) -> bool {
    !slug.is_empty()
        && slug.len() <= 64
        && slug
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

pub(crate) fn extract_kick_playback_url(channel_json: &str) -> Result<String, KickError> {
    let parsed: serde_json::Value = serde_json::from_str(channel_json)
        .map_err(|e| KickError::Validation(format!("Invalid Kick channel JSON: {e}")))?;

    if matches!(
        parsed.get("livestream"),
        None | Some(serde_json::Value::Null)
    ) {
        return Err(KickError::Validation("Stream is offline".to_owned()));
    }

    let playback_url = parsed
        .get("playback_url")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| s.starts_with("https://"))
        .ok_or_else(|| KickError::Validation("Stream is offline".to_owned()))?;

    Ok(playback_url.to_owned())
}

pub(crate) fn resolve_hls_master_playlist(base_url: &str, playlist: &str) -> String {
    let base = reqwest::Url::parse(base_url).ok();
    let mut resolved = String::with_capacity(playlist.len() + 256);

    for line in playlist.lines() {
        let trimmed = line.trim();
        if !trimmed.is_empty()
            && !trimmed.starts_with('#')
            && !trimmed.starts_with("http://")
            && !trimmed.starts_with("https://")
        {
            if let Some(ref base) = base {
                if let Ok(joined) = base.join(trimmed) {
                    resolved.push_str(joined.as_str());
                    resolved.push('\n');
                    continue;
                }
            }
        }
        resolved.push_str(line);
        resolved.push('\n');
    }

    resolved
}

pub async fn fetch_hls_data_uri(http: &Client, channel: &str) -> Result<String, KickError> {
    let slug = channel.trim().to_lowercase();
    if !is_valid_kick_slug(&slug) {
        return Err(KickError::Validation(
            "Invalid channel name format".to_owned(),
        ));
    }

    let channel_url = format!("https://kick.com/api/v2/channels/{slug}");
    let mut resp = http
        .get(&channel_url)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(KickError::Http)?;

    // Kick's website API occasionally rejects full Chrome UAs from non-browsers with 403.
    if resp.status() == reqwest::StatusCode::FORBIDDEN {
        resp = http
            .get(&channel_url)
            .header("Accept", "application/json")
            .header("User-Agent", "Mozilla/5.0")
            .send()
            .await
            .map_err(KickError::Http)?;
    }

    if resp.status() == reqwest::StatusCode::NOT_FOUND {
        return Err(KickError::Validation("Stream is offline".to_owned()));
    }

    if !resp.status().is_success() {
        return Err(KickError::Validation(format!(
            "Failed to fetch Kick channel info: HTTP {}",
            resp.status()
        )));
    }

    let channel_body = resp.text().await.map_err(KickError::Http)?;
    let playback_url = extract_kick_playback_url(&channel_body)?;

    let master_resp = http
        .get(&playback_url)
        .send()
        .await
        .map_err(KickError::Http)?;

    if master_resp.status() == reqwest::StatusCode::NOT_FOUND {
        return Err(KickError::Validation("Stream is offline".to_owned()));
    }

    if !master_resp.status().is_success() {
        return Err(KickError::Validation(format!(
            "Failed to fetch Kick HLS playlist: HTTP {}",
            master_resp.status()
        )));
    }

    let master_playlist = master_resp.text().await.map_err(KickError::Http)?;
    if !master_playlist.contains("#EXTM3U") {
        return Err(KickError::Validation(
            "Invalid HLS master playlist returned by Kick".to_owned(),
        ));
    }

    let resolved = resolve_hls_master_playlist(&playback_url, &master_playlist);
    let encoded = BASE64_STANDARD.encode(resolved.as_bytes());
    Ok(format!("data:application/x-mpegurl;base64,{encoded}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn should_serialize_send_chat_request_with_and_without_reply() {
        let req_without_reply = KickSendChatRequest {
            broadcaster_user_id: 12345,
            content: "Hello Kick".to_string(),
            msg_type: "user".to_string(),
            reply_to_message_id: None,
        };
        let json_without = serde_json::to_string(&req_without_reply).unwrap();
        assert!(json_without.contains(r#""broadcaster_user_id":12345"#));
        assert!(json_without.contains(r#""content":"Hello Kick""#));
        assert!(json_without.contains(r#""type":"user""#));
        assert!(!json_without.contains("reply_to_message_id"));

        let req_with_reply = KickSendChatRequest {
            broadcaster_user_id: 12345,
            content: "Reply to Kick".to_string(),
            msg_type: "user".to_string(),
            reply_to_message_id: Some("828f83bb-e391-4c78-9e91-af35a172840e".to_string()),
        };
        let json_with = serde_json::to_string(&req_with_reply).unwrap();
        assert!(
            json_with.contains(r#""reply_to_message_id":"828f83bb-e391-4c78-9e91-af35a172840e""#)
        );
    }

    #[test]
    fn should_map_auth_errors() {
        let err401 = map_api_status(reqwest::StatusCode::UNAUTHORIZED).unwrap_err();
        assert!(
            matches!(err401, KickError::OAuth(msg) if msg.contains("Auth error sending message: 401"))
        );

        let err403 = map_api_status(reqwest::StatusCode::FORBIDDEN).unwrap_err();
        assert!(
            matches!(err403, KickError::OAuth(msg) if msg.contains("Auth error sending message: 403"))
        );
    }

    #[test]
    fn should_map_rate_limit() {
        let err429 = map_api_status(reqwest::StatusCode::TOO_MANY_REQUESTS).unwrap_err();
        assert!(
            matches!(err429, KickError::OAuth(msg) if msg.contains("Rate limited by Kick API"))
        );
    }

    #[test]
    fn should_map_generic_error() {
        let err500 = map_api_status(reqwest::StatusCode::INTERNAL_SERVER_ERROR).unwrap_err();
        assert!(
            matches!(err500, KickError::OAuth(msg) if msg.contains("Failed to send message: 500"))
        );
    }

    #[test]
    fn should_allow_success() {
        assert!(map_api_status(reqwest::StatusCode::OK).is_ok());
        assert!(map_api_status(reqwest::StatusCode::CREATED).is_ok());
    }

    #[test]
    fn should_parse_valid_realtime_pusher_response() {
        // Arrange
        let raw_json = r#"{
            "data": {
                "connections": [
                    {
                        "credentials": {
                            "app_key": "34bf7a0ff419a2a775b9",
                            "cluster": "us2"
                        },
                        "provider": "pusher"
                    }
                ],
                "mode": "websocket"
            },
            "message": "success"
        }"#;

        // Act
        let result = parse_realtime_pusher_response(raw_json);

        // Assert
        let config = result.expect("Should parse valid pusher response");
        assert_eq!(config.app_key, "34bf7a0ff419a2a775b9");
        assert_eq!(config.cluster, "us2");
    }

    #[test]
    fn should_reject_invalid_or_malformed_realtime_response() {
        // Arrange
        let missing_pusher = r#"{
            "data": {
                "connections": [
                    {
                        "credentials": {
                            "url": "wss://realtime.us-east-1.platform.kick.com/connection/websocket"
                        },
                        "provider": "centrifugo"
                    }
                ]
            }
        }"#;
        let malicious_key = r#"{
            "data": {
                "connections": [
                    {
                        "credentials": {
                            "app_key": "bad/key?param=1",
                            "cluster": "us2"
                        },
                        "provider": "pusher"
                    }
                ]
            }
        }"#;

        // Act
        let res_missing = parse_realtime_pusher_response(missing_pusher);
        let res_malicious = parse_realtime_pusher_response(malicious_key);

        // Assert
        assert!(res_missing.is_err());
        assert!(res_malicious.is_err());
    }

    #[test]
    fn should_validate_kick_slugs_and_extract_playback_url() {
        // Arrange
        let live_json = r#"{"livestream":{"id":123},"playback_url":"https://fa723fc1b171.us-west-2.playback.live-video.net/api/video/v1/stream.m3u8"}"#;
        let offline_json = r#"{"livestream":null,"playback_url":"https://fa723fc1b171.us-west-2.playback.live-video.net/api/video/v1/stream.m3u8"}"#;

        // Act & Assert
        assert!(is_valid_kick_slug("xqc"));
        assert!(is_valid_kick_slug("gaules_tv-1"));
        assert!(!is_valid_kick_slug(""));
        assert!(!is_valid_kick_slug("../etc/passwd"));
        assert_eq!(
            extract_kick_playback_url(live_json).unwrap(),
            "https://fa723fc1b171.us-west-2.playback.live-video.net/api/video/v1/stream.m3u8"
        );
        assert!(extract_kick_playback_url(offline_json).is_err());
    }

    #[test]
    fn should_resolve_relative_hls_master_playlist_uris() {
        // Arrange
        let base = "https://cdn.kick.com/live/channel/master.m3u8?token=abc";
        let playlist = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080\n1080p60/index.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720\nhttps://other.cdn.kick.com/720p.m3u8\n";

        // Act
        let resolved = resolve_hls_master_playlist(base, playlist);

        // Assert
        assert!(resolved.contains("https://cdn.kick.com/live/channel/1080p60/index.m3u8"));
        assert!(resolved.contains("https://other.cdn.kick.com/720p.m3u8"));
    }

    #[test]
    fn should_parse_valid_centrifugo_realtime_response() {
        // Arrange
        let raw_json = r#"{
            "data": {
                "connections": [
                    {
                        "provider": "centrifugo",
                        "credentials": {
                            "url": "wss://realtime.us-east-1.platform.kick.com/connection/websocket"
                        }
                    }
                ]
            }
        }"#;

        // Act
        let url = parse_realtime_centrifugo_response(raw_json).unwrap();

        // Assert
        assert_eq!(
            url,
            "wss://realtime.us-east-1.platform.kick.com/connection/websocket"
        );
    }
}
