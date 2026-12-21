use std::collections::HashSet;

use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};

use super::state::{
    KickChatClearedEvent, KickChatMessage, KickConnectionStateEvent, KickMessageDeletedEvent,
    KickPinnedMessageEvent, KickState, KickUnpinnedMessageEvent, ReplyInfo, MAX_MESSAGES,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ParsedKickEvent {
    ChatMessage(KickChatMessage),
    MessageDeleted {
        channel: String,
        message_id: String,
    },
    ChatroomCleared {
        channel: String,
    },
    PinnedMessageCreated {
        channel: String,
        message: KickChatMessage,
    },
    PinnedMessageDeleted {
        channel: String,
    },
}

pub async fn emit_connection_state(app: &AppHandle, state_str: &'static str) {
    if let Some(kick_state) = app.try_state::<KickState>() {
        *kick_state.connection_state.lock().await = state_str;
    }
    let _ = app.emit(
        "kick-connection-state",
        KickConnectionStateEvent { state: state_str },
    );
}

pub async fn dispatch_kick_event(app: &AppHandle, event: ParsedKickEvent) {
    match event {
        ParsedKickEvent::ChatMessage(msg) => {
            if let Some(kick_state) = app.try_state::<KickState>() {
                let mut buffer = kick_state.messages.lock().await;
                if buffer.len() >= MAX_MESSAGES {
                    buffer.pop_front();
                }
                buffer.push_back(msg.clone());
            }
            let _ = app.emit("kick-chat-message", msg);
        }
        ParsedKickEvent::MessageDeleted {
            channel,
            message_id,
        } => {
            if let Some(kick_state) = app.try_state::<KickState>() {
                let mut buffer = kick_state.messages.lock().await;
                buffer
                    .retain(|m| !(m.channel.eq_ignore_ascii_case(&channel) && m.id == message_id));
            }
            let _ = app.emit(
                "kick-chat-message-deleted",
                KickMessageDeletedEvent {
                    channel,
                    message_id,
                },
            );
        }
        ParsedKickEvent::ChatroomCleared { channel } => {
            if let Some(kick_state) = app.try_state::<KickState>() {
                let mut buffer = kick_state.messages.lock().await;
                buffer.retain(|m| !m.channel.eq_ignore_ascii_case(&channel));
            }
            let _ = app.emit("kick-chat-cleared", KickChatClearedEvent { channel });
        }
        ParsedKickEvent::PinnedMessageCreated { channel, message } => {
            let _ = app.emit(
                "kick-chat-pinned-message",
                KickPinnedMessageEvent { channel, message },
            );
        }
        ParsedKickEvent::PinnedMessageDeleted { channel } => {
            let _ = app.emit(
                "kick-chat-unpinned-message",
                KickUnpinnedMessageEvent { channel },
            );
        }
    }
}

pub fn resolve_channel_slug(channel_str: &str, channels: &HashSet<(String, u64)>) -> String {
    let chatroom_id = channel_str
        .strip_prefix("chatrooms.")
        .and_then(|s| s.strip_suffix(".v2"))
        .or_else(|| channel_str.strip_prefix("chatrooms."))
        .or_else(|| channel_str.strip_prefix("chatroom_"))
        .unwrap_or(channel_str)
        .parse::<u64>()
        .unwrap_or(0);

    channels
        .iter()
        .find(|(_, id)| *id == chatroom_id)
        .map(|(s, _)| s.clone())
        .unwrap_or_else(|| chatroom_id.to_string())
}

pub fn parse_kick_reply(payload: &Value) -> Option<ReplyInfo> {
    let metadata = payload.get("metadata")?;
    let orig_msg = metadata.get("original_message")?;
    let parent_msg_id = orig_msg.get("id").and_then(|v| v.as_str())?;
    if parent_msg_id.is_empty() {
        return None;
    }
    let parent_message = orig_msg
        .get("content")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    let parent_username = metadata
        .get("original_sender")
        .and_then(|s| s.get("username").and_then(|v| v.as_str()))
        .or_else(|| {
            orig_msg
                .get("sender")
                .and_then(|s| s.get("username").and_then(|v| v.as_str()))
        })
        .unwrap_or("")
        .to_string();

    Some(ReplyInfo {
        parent_msg_id: parent_msg_id.to_string(),
        parent_username: parent_username.clone(),
        parent_display_name: parent_username,
        parent_message,
    })
}

pub(crate) fn extract_badges(identity: &Value) -> Vec<String> {
    let mut badges = Vec::new();
    let mut seen = HashSet::new();

    if let Some(badges_v2) = identity.get("badges_v2").and_then(|v| v.as_array()) {
        for badge in badges_v2 {
            // Respect user-hidden badges (`selected: false`) per Kick's badges_v2 spec.
            if badge.get("selected").and_then(|v| v.as_bool()) == Some(false) {
                continue;
            }
            if let Some(badge_type) = badge
                .get("badge_type")
                .or_else(|| badge.get("type"))
                .and_then(|v| v.as_str())
            {
                let key = badge_type.to_lowercase();
                if seen.insert(key) {
                    badges.push(badge_type.to_string());
                }
            }
        }
    }

    if badges.is_empty() {
        if let Some(badges_array) = identity.get("badges").and_then(|v| v.as_array()) {
            for badge in badges_array {
                if let Some(badge_type) = badge.get("type").and_then(|v| v.as_str()) {
                    let key = badge_type.to_lowercase();
                    if seen.insert(key) {
                        badges.push(badge_type.to_string());
                    }
                }
            }
        }
    }

    badges
}

fn parse_message_payload(payload: &Value, slug: String) -> KickChatMessage {
    let id = payload["id"].as_str().unwrap_or("").to_string();
    let content = payload["content"].as_str().unwrap_or("").to_string();
    let sender = &payload["sender"];
    let username = sender["username"].as_str().unwrap_or("").to_string();
    let display_name = username.clone();
    let identity = &sender["identity"];
    let color = identity["color"].as_str().map(|s| s.to_string());
    let badges = extract_badges(identity);

    let timestamp_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;

    KickChatMessage {
        id,
        channel: slug,
        username,
        display_name,
        message: content,
        timestamp_ms,
        color,
        badges,
        emotes: None,
        reply: parse_kick_reply(payload),
    }
}

fn decode_event_payload(data: &Value) -> Option<Value> {
    match data {
        Value::String(s) => serde_json::from_str::<Value>(s).ok(),
        Value::Object(_) | Value::Array(_) => Some(data.clone()),
        _ => None,
    }
}

pub fn parse_kick_event(
    event_name: &str,
    channel_str: &str,
    data: &Value,
    channels: &HashSet<(String, u64)>,
) -> Option<ParsedKickEvent> {
    let slug = resolve_channel_slug(channel_str, channels);

    match event_name {
        "App\\Events\\ChatMessageEvent" => {
            let payload = decode_event_payload(data)?;
            Some(ParsedKickEvent::ChatMessage(parse_message_payload(
                &payload, slug,
            )))
        }
        "App\\Events\\MessageDeletedEvent" => {
            let payload = decode_event_payload(data)?;
            let message_id = payload
                .pointer("/message/id")
                .or_else(|| payload.get("message_id"))
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())?
                .to_string();
            Some(ParsedKickEvent::MessageDeleted {
                channel: slug,
                message_id,
            })
        }
        "App\\Events\\ChatroomClearEvent" => {
            Some(ParsedKickEvent::ChatroomCleared { channel: slug })
        }
        "App\\Events\\PinnedMessageCreatedEvent" => {
            let payload = decode_event_payload(data)?;
            let msg_obj = payload.get("message")?;
            let message = parse_message_payload(msg_obj, slug.clone());
            if message.message.is_empty() {
                return None;
            }
            Some(ParsedKickEvent::PinnedMessageCreated {
                channel: slug,
                message,
            })
        }
        "App\\Events\\PinnedMessageDeletedEvent" => {
            Some(ParsedKickEvent::PinnedMessageDeleted { channel: slug })
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn should_parse_deleted_and_cleared_events() {
        // Arrange
        let mut channels = HashSet::new();
        channels.insert(("xqc".to_string(), 668));
        let delete_data = Value::String(r#"{"id":"evt-1","message":{"id":"msg-99"}}"#.to_string());

        // Act
        let del = parse_kick_event(
            "App\\Events\\MessageDeletedEvent",
            "chatrooms.668.v2",
            &delete_data,
            &channels,
        );
        let clear = parse_kick_event(
            "App\\Events\\ChatroomClearEvent",
            "chatrooms.668.v2",
            &Value::String("{}".to_string()),
            &channels,
        );

        // Assert
        assert_eq!(
            del,
            Some(ParsedKickEvent::MessageDeleted {
                channel: "xqc".to_string(),
                message_id: "msg-99".to_string(),
            })
        );
        assert_eq!(
            clear,
            Some(ParsedKickEvent::ChatroomCleared {
                channel: "xqc".to_string(),
            })
        );
    }

    #[test]
    fn should_parse_pinned_and_unpinned_events() {
        // Arrange
        let mut channels = HashSet::new();
        channels.insert(("xqc".to_string(), 668));
        let pin_data = Value::String(
            r##"{"message":{"id":"pin-1","content":"Welcome!","sender":{"username":"moduser","identity":{"color":"#53FC18","badges":[{"type":"moderator"}]}}},"duration":"1200"}"##
                .to_string(),
        );

        // Act
        let pinned = parse_kick_event(
            "App\\Events\\PinnedMessageCreatedEvent",
            "chatrooms.668.v2",
            &pin_data,
            &channels,
        );
        let unpinned = parse_kick_event(
            "App\\Events\\PinnedMessageDeletedEvent",
            "chatrooms.668.v2",
            &Value::String("[]".to_string()),
            &channels,
        );

        // Assert
        match pinned {
            Some(ParsedKickEvent::PinnedMessageCreated { channel, message }) => {
                assert_eq!(channel, "xqc");
                assert_eq!(message.id, "pin-1");
                assert_eq!(message.username, "moduser");
                assert_eq!(message.message, "Welcome!");
                assert_eq!(message.badges, vec!["moderator"]);
            }
            other => panic!("Expected PinnedMessageCreated, got {:?}", other),
        }
        assert_eq!(
            unpinned,
            Some(ParsedKickEvent::PinnedMessageDeleted {
                channel: "xqc".to_string(),
            })
        );
    }

    #[test]
    fn should_respect_badges_v2_selected_flag() {
        // Arrange
        let identity = serde_json::json!({
            "badges_v2": [
                { "badge_type": "moderator", "selected": true },
                { "badge_type": "og", "selected": false },
                { "badge_type": "subscriber", "selected": true }
            ],
            "badges": [
                { "type": "og" }
            ]
        });

        // Act
        let badges = extract_badges(&identity);

        // Assert
        assert_eq!(badges, vec!["moderator", "subscriber"]);
    }
}
