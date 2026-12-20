use std::collections::HashSet;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use tauri::AppHandle;
use tokio_tungstenite::{
    connect_async,
    tungstenite::{client::IntoClientRequest, http::HeaderValue, Message},
};

use super::error::KickError;
use super::realtime::{dispatch_kick_event, emit_connection_state, parse_kick_event};

const JOIN_DELAY_MS: u64 = 150;
const DEFAULT_PING_SECS: u64 = 25;
const DEFAULT_TTL_SECS: u64 = 2_700;

pub(crate) fn is_terminal_close_code(code: u16) -> bool {
    (3500..=3999).contains(&code) || (4500..=4999).contains(&code)
}

pub(crate) fn build_connect_frame(id: u64, token: &str) -> String {
    serde_json::json!({
        "id": id,
        "connect": {
            "token": token,
            "name": "js"
        }
    })
    .to_string()
}

pub(crate) fn build_subscribe_frame(id: u64, chatroom_id: u64) -> String {
    serde_json::json!({
        "id": id,
        "subscribe": {
            "channel": format!("chatrooms.{chatroom_id}.v2")
        }
    })
    .to_string()
}

pub(crate) fn build_refresh_frame(id: u64, token: &str) -> String {
    serde_json::json!({
        "id": id,
        "refresh": {
            "token": token
        }
    })
    .to_string()
}

pub(crate) fn parse_centrifugo_publication(
    frame: &Value,
    channels: &HashSet<(String, u64)>,
) -> Option<super::realtime::ParsedKickEvent> {
    let push = frame.get("push")?;
    let channel = push.get("channel")?.as_str()?;
    let pub_data = push.pointer("/pub/data")?;
    let event_name = pub_data.get("event")?.as_str()?;
    let data = pub_data.get("data")?;
    parse_kick_event(event_name, channel, data, channels)
}

pub async fn connect_centrifugo(
    app: &AppHandle,
    channels: &HashSet<(String, u64)>,
) -> Result<(), KickError> {
    let http = reqwest::Client::builder()
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
        .use_rustls_tls()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(KickError::Http)?;

    let client_id = uuid::Uuid::new_v4().to_string();
    let ws_url = super::api::fetch_realtime_centrifugo_url(&http, &client_id).await?;
    let token = super::api::fetch_realtime_guest_token(&http, &client_id).await?;

    let mut request = ws_url
        .into_client_request()
        .map_err(|e| KickError::WebSocket(format!("Invalid Centrifugo URL: {e}")))?;
    request
        .headers_mut()
        .insert("Origin", HeaderValue::from_static("https://kick.com"));

    let (ws_stream, _) =
        match tokio::time::timeout(Duration::from_secs(10), connect_async(request)).await {
            Ok(Ok(pair)) => pair,
            Ok(Err(e)) => return Err(KickError::WebSocket(e.to_string())),
            Err(_) => {
                return Err(KickError::WebSocket(
                    "Centrifugo connection timeout".to_owned(),
                ))
            }
        };

    let (mut write, mut read) = ws_stream.split();
    let mut next_id: u64 = 1;

    write
        .send(Message::Text(build_connect_frame(next_id, &token)))
        .await
        .map_err(|e| KickError::WebSocket(e.to_string()))?;
    next_id += 1;

    let (ping_secs, ttl_secs) = tokio::time::timeout(Duration::from_secs(10), async {
        while let Some(msg) = read.next().await {
            let msg = msg.map_err(|e| KickError::WebSocket(e.to_string()))?;
            match msg {
                Message::Text(text) => {
                    for line in text.lines() {
                        let Ok(val) = serde_json::from_str::<Value>(line) else {
                            continue;
                        };
                        if let Some(err) = val.get("error") {
                            return Err(KickError::WebSocket(format!(
                                "Centrifugo connect refused: {err}"
                            )));
                        }
                        if let Some(conn) = val.get("connect") {
                            let ping = conn
                                .get("ping")
                                .and_then(|v| v.as_u64())
                                .unwrap_or(DEFAULT_PING_SECS)
                                .clamp(5, 600);
                            let ttl = conn
                                .get("ttl")
                                .and_then(|v| v.as_u64())
                                .unwrap_or(DEFAULT_TTL_SECS)
                                .clamp(10, 86_400);
                            return Ok((ping, ttl));
                        }
                    }
                }
                Message::Close(frame) => {
                    let code = frame.as_ref().map(|f| u16::from(f.code)).unwrap_or(0);
                    return Err(KickError::WebSocket(format!(
                        "Centrifugo closed during handshake (code {code})"
                    )));
                }
                _ => {}
            }
        }
        Err(KickError::WebSocket(
            "Centrifugo stream closed before connect reply".to_owned(),
        ))
    })
    .await
    .map_err(|_| KickError::WebSocket("Centrifugo connect handshake timeout".to_owned()))??;

    emit_connection_state(app, "connected").await;
    log::info!(
        "[kick-centrifugo] connected (fallback), joining {} channels",
        channels.len()
    );

    let mut sub_cmd_ids = std::collections::HashSet::new();
    for (_, chatroom_id) in channels {
        sub_cmd_ids.insert(next_id);
        write
            .send(Message::Text(build_subscribe_frame(next_id, *chatroom_id)))
            .await
            .map_err(|e| KickError::WebSocket(e.to_string()))?;
        next_id += 1;
        tokio::time::sleep(Duration::from_millis(JOIN_DELAY_MS)).await;
    }

    let silence_limit = Duration::from_secs(ping_secs.saturating_mul(2).saturating_add(20));
    let mut silence_check = tokio::time::interval(Duration::from_secs(15));
    let refresh_secs = if ttl_secs > 180 {
        ttl_secs - 120
    } else {
        (ttl_secs / 2).max(5)
    };
    let mut refresh_interval = tokio::time::interval(Duration::from_secs(refresh_secs));
    refresh_interval.tick().await; // consume immediate first tick
    let mut last_received = tokio::time::Instant::now();

    loop {
        tokio::select! {
            _ = silence_check.tick() => {
                if last_received.elapsed() > silence_limit {
                    return Err(KickError::WebSocket("Centrifugo heartbeat timeout".to_owned()));
                }
            }
            _ = refresh_interval.tick() => {
                match super::api::fetch_realtime_guest_token(&http, &client_id).await {
                    Ok(new_token) => {
                        write
                            .send(Message::Text(build_refresh_frame(next_id, &new_token)))
                            .await
                            .map_err(|e| KickError::WebSocket(e.to_string()))?;
                        next_id += 1;
                    }
                    Err(e) => {
                        log::warn!("[kick-centrifugo] token refresh failed: {e}");
                    }
                }
            }
            msg = read.next() => {
                let msg = match msg {
                    Some(Ok(m)) => m,
                    Some(Err(e)) => return Err(KickError::WebSocket(e.to_string())),
                    None => return Err(KickError::WebSocket("Centrifugo stream closed".to_owned())),
                };
                last_received = tokio::time::Instant::now();

                match msg {
                    Message::Text(text) => {
                        for line in text.lines() {
                            let trimmed = line.trim();
                            if trimmed == "{}" {
                                write
                                    .send(Message::Text("{}".to_owned()))
                                    .await
                                    .map_err(|e| KickError::WebSocket(e.to_string()))?;
                                continue;
                            }
                            let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
                                continue;
                            };
                            if let Some(err) = val.get("error") {
                                let reply_id = val.get("id").and_then(|v| v.as_u64());
                                if reply_id.map_or(true, |id| sub_cmd_ids.contains(&id)) {
                                    return Err(KickError::WebSocket(format!(
                                        "Centrifugo subscribe error: {err}"
                                    )));
                                }
                                log::warn!("[kick-centrifugo] command error: {err}");
                                continue;
                            }
                            if val.get("push").and_then(|p| p.get("unsubscribe")).is_some() {
                                return Err(KickError::WebSocket(
                                    "Centrifugo server unsubscribed channel".to_owned(),
                                ));
                            }
                            if let Some(event) = parse_centrifugo_publication(&val, channels) {
                                dispatch_kick_event(app, event).await;
                            }
                        }
                    }
                    Message::Ping(payload) => {
                        write
                            .send(Message::Pong(payload))
                            .await
                            .map_err(|e| KickError::WebSocket(e.to_string()))?;
                    }
                    Message::Close(frame) => {
                        let code = frame.as_ref().map(|f| u16::from(f.code)).unwrap_or(0);
                        return Err(KickError::WebSocket(format!(
                            "Centrifugo closed (code {code}, terminal={})",
                            is_terminal_close_code(code)
                        )));
                    }
                    _ => {}
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn should_classify_terminal_close_codes() {
        assert!(is_terminal_close_code(3501));
        assert!(is_terminal_close_code(4501));
        assert!(!is_terminal_close_code(3000));
        assert!(!is_terminal_close_code(4000));
        assert!(!is_terminal_close_code(1000));
    }

    #[test]
    fn should_build_centrifugo_protocol_frames() {
        let connect = build_connect_frame(1, "jwt-token");
        assert!(connect.contains(r#""id":1"#));
        assert!(connect.contains(r#""token":"jwt-token""#));

        let sub = build_subscribe_frame(2, 668);
        assert!(sub.contains(r#""channel":"chatrooms.668.v2""#));

        let refresh = build_refresh_frame(3, "new-jwt");
        assert!(refresh.contains(r#""refresh""#));
        assert!(refresh.contains(r#""token":"new-jwt""#));
    }

    #[test]
    fn should_parse_centrifugo_chat_publication() {
        // Arrange
        let mut channels = HashSet::new();
        channels.insert(("xqc".to_string(), 668));
        let frame = serde_json::json!({
            "push": {
                "channel": "chatrooms.668.v2",
                "pub": {
                    "data": {
                        "event": "App\\Events\\ChatMessageEvent",
                        "data": r##"{"id":"c-1","content":"hi centrifugo","sender":{"username":"tester","identity":{"color":"#53FC18","badges":[{"type":"subscriber"}]}}}"##
                    }
                }
            }
        });

        // Act
        let parsed = parse_centrifugo_publication(&frame, &channels);

        // Assert
        match parsed {
            Some(super::super::realtime::ParsedKickEvent::ChatMessage(msg)) => {
                assert_eq!(msg.id, "c-1");
                assert_eq!(msg.channel, "xqc");
                assert_eq!(msg.username, "tester");
                assert_eq!(msg.message, "hi centrifugo");
                assert_eq!(msg.badges, vec!["subscriber"]);
            }
            other => panic!("Expected ChatMessage, got {:?}", other),
        }
    }
}
