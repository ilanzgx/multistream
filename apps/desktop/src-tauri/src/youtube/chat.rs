use std::collections::{HashSet, VecDeque};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

use super::auth::{
    apply_auth_headers, build_innertube_http_client, extract_ytcfg_string,
    merge_set_cookie_headers, read_authenticated_json, store_auth,
};
use super::error::YouTubeError;
use super::parser::{extract_yt_initial_data, extract_yt_initial_player_response};
use super::state::{
    YouTubeAuthInfo, YouTubeAuthState, YouTubeChatMessage, YouTubeChatRestrictionEvent,
    YouTubeChatTask, YouTubeConnectionStateEvent, YouTubeEmote, YouTubeEmotesEvent,
    YouTubeLiveChatContext, YouTubeMessageMeta, YouTubeMessageRun, YouTubeSendReceipt,
    YouTubeState, YouTubeTickerItem,
};

const YOUTUBE_ORIGIN: &str = "https://www.youtube.com";
const MIN_POLL_MS: u64 = 1_000;
use super::limits::{READ, WRITE};
const DEFAULT_POLL_MS: u64 = 3_000;
const MAX_MESSAGE_CHARS: usize = 200;
const MAX_SEEN_IDS: usize = 500;
const MIN_DRIP_INTERVAL_MS: u64 = 40;
const MAX_DRIP_INTERVAL_MS: u64 = 500;

pub fn resolve_youtube_author_color(_username: &str, badges: &[String]) -> String {
    if badges.iter().any(|b| b == "broadcaster") {
        return "#FACC15".to_owned();
    }
    if badges.iter().any(|b| b == "moderator") {
        return "#60A5FA".to_owned();
    }
    if badges.iter().any(|b| b == "subscriber") {
        return "#4ADE80".to_owned();
    }
    if badges.iter().any(|b| b == "vip") {
        return "#38BDF8".to_owned();
    }

    "#959595".to_owned()
}

pub fn argb_to_hex(argb: i64) -> String {
    let rgb = (argb as u64) & 0x00FF_FFFF;
    format!("#{rgb:06X}")
}

pub fn extract_chat_restriction(
    video_id: &str,
    data: &Value,
) -> Option<YouTubeChatRestrictionEvent> {
    let action_panel = data.pointer("/continuationContents/liveChatContinuation/actionPanel")?;

    if let Some(restricted) = action_panel.get("liveChatRestrictedParticipationRenderer") {
        let detail = extract_simple_or_runs_text(restricted.get("message"));
        let lower = detail.as_deref().unwrap_or("").to_lowercase();
        let mode = if lower.contains("subscriber") || lower.contains("inscrit") {
            "subscribers_only"
        } else if lower.contains("member") || lower.contains("membro") || lower.contains("sponsor")
        {
            "members_only"
        } else {
            "restricted"
        };

        return Some(YouTubeChatRestrictionEvent {
            channel: video_id.to_owned(),
            restricted: true,
            mode: Some(mode.to_owned()),
            detail,
        });
    }

    if action_panel.get("liveChatMessageInputRenderer").is_some() {
        return Some(YouTubeChatRestrictionEvent {
            channel: video_id.to_owned(),
            restricted: false,
            mode: None,
            detail: None,
        });
    }

    None
}

pub fn parse_ticker_actions(video_id: &str, data: &Value) -> Vec<YouTubeTickerItem> {
    let mut items = Vec::new();
    let Some(actions) = data
        .pointer("/continuationContents/liveChatContinuation/actions")
        .and_then(Value::as_array)
    else {
        return items;
    };

    let now_ms = chrono::Utc::now().timestamp_millis();

    for action in actions {
        let Some(ticker_action) = action.get("addLiveChatTickerItemAction") else {
            continue;
        };
        let duration_sec = ticker_action
            .get("durationSec")
            .and_then(|v| {
                v.as_u64()
                    .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
            })
            .unwrap_or(0);
        if duration_sec == 0 {
            continue;
        }

        let Some(item) = ticker_action.get("item") else {
            continue;
        };

        if let Some(r) = item.get("liveChatTickerPaidMessageItemRenderer") {
            let Some(id) = r.get("id").and_then(Value::as_str) else {
                continue;
            };
            let full_duration_sec = r
                .get("fullDurationSec")
                .and_then(|v| {
                    v.as_u64()
                        .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
                })
                .unwrap_or(duration_sec)
                .max(duration_sec);
            let inner = r.pointer(
                "/showItemEndpoint/showLiveChatItemEndpoint/renderer/liveChatPaidMessageRenderer",
            );
            let amount = extract_simple_or_runs_text(r.get("amount"))
                .or_else(|| {
                    inner.and_then(|i| extract_simple_or_runs_text(i.get("purchaseAmountText")))
                })
                .unwrap_or_default();
            let accent_color = r
                .get("startBackgroundColor")
                .and_then(Value::as_i64)
                .map(argb_to_hex)
                .unwrap_or_else(|| "#F59E0B".to_owned());
            let avatar_url = r
                .pointer("/authorPhoto/thumbnails/0/url")
                .and_then(Value::as_str)
                .filter(|u| is_allowed_emote_url(u))
                .map(str::to_owned);

            let author = inner
                .and_then(|i| i.pointer("/authorName/simpleText"))
                .and_then(Value::as_str)
                .or_else(|| r.get("authorUsername").and_then(Value::as_str))
                .unwrap_or("YouTube User")
                .to_owned();
            let (message, runs) = parse_runs(inner.and_then(|i| i.pointer("/message/runs")));

            items.push(YouTubeTickerItem {
                id: id.to_owned(),
                channel: video_id.to_owned(),
                kind: "superchat".to_owned(),
                author,
                avatar_url,
                amount,
                message,
                runs,
                duration_sec,
                full_duration_sec,
                accent_color,
                received_at_ms: now_ms,
            });
        } else if let Some(r) = item.get("liveChatTickerPaidStickerItemRenderer") {
            let Some(id) = r.get("id").and_then(Value::as_str) else {
                continue;
            };
            let full_duration_sec = r
                .get("fullDurationSec")
                .and_then(|v| {
                    v.as_u64()
                        .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
                })
                .unwrap_or(duration_sec)
                .max(duration_sec);
            let inner = r.pointer(
                "/showItemEndpoint/showLiveChatItemEndpoint/renderer/liveChatPaidStickerRenderer",
            );
            let amount = inner
                .and_then(|i| extract_simple_or_runs_text(i.get("purchaseAmountText")))
                .unwrap_or_else(|| "Super Sticker".to_owned());
            let author = inner
                .and_then(|i| i.pointer("/authorName/simpleText"))
                .and_then(Value::as_str)
                .unwrap_or("YouTube User")
                .to_owned();
            let accent_color = r
                .get("startBackgroundColor")
                .and_then(Value::as_i64)
                .map(argb_to_hex)
                .unwrap_or_else(|| "#F59E0B".to_owned());
            let avatar_url = r
                .pointer("/authorPhoto/thumbnails/0/url")
                .and_then(Value::as_str)
                .filter(|u| is_allowed_emote_url(u))
                .map(str::to_owned);

            items.push(YouTubeTickerItem {
                id: id.to_owned(),
                channel: video_id.to_owned(),
                kind: "supersticker".to_owned(),
                author,
                avatar_url,
                amount,
                message: String::new(),
                runs: Vec::new(),
                duration_sec,
                full_duration_sec,
                accent_color,
                received_at_ms: now_ms,
            });
        }
    }

    items
}

pub fn compute_drip_interval_ms(msg_count: usize, timeout_ms: u64) -> u64 {
    if msg_count <= 1 || timeout_ms == 0 {
        return 0;
    }
    (timeout_ms / msg_count as u64).clamp(MIN_DRIP_INTERVAL_MS, MAX_DRIP_INTERVAL_MS)
}

pub fn is_valid_video_id(value: &str) -> bool {
    value.len() == 11
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
}

pub fn is_allowed_emote_url(url: &str) -> bool {
    url.starts_with("https://yt3.ggpht.com/")
        || url.starts_with("https://www.youtube.com/")
        || url.starts_with("https://fonts.gstatic.com/")
}

#[derive(Debug, Clone)]
pub struct BootstrapResult {
    pub context: YouTubeLiveChatContext,
    pub continuation: Option<String>,
    pub disabled: bool,
    initial_delay: u64,
}

fn find_json_key<'a>(val: &'a Value, target_key: &str) -> Option<&'a Value> {
    match val {
        Value::Object(map) => {
            if let Some(found) = map.get(target_key) {
                return Some(found);
            }
            for child in map.values() {
                if let Some(found) = find_json_key(child, target_key) {
                    return Some(found);
                }
            }
            None
        }
        Value::Array(arr) => {
            for item in arr {
                if let Some(found) = find_json_key(item, target_key) {
                    return Some(found);
                }
            }
            None
        }
        _ => None,
    }
}

fn extract_send_params(data: &Value) -> Option<String> {
    data.pointer("/continuationContents/liveChatContinuation/actionPanel/liveChatMessageInputRenderer/sendButton/buttonRenderer/serviceEndpoint/sendLiveChatMessageEndpoint/params")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .or_else(|| {
            find_json_key(data, "sendLiveChatMessageEndpoint")
                .and_then(|ep| ep.get("params"))
                .and_then(Value::as_str)
                .map(str::to_owned)
        })
}

pub fn extract_youtube_emotes(data: &Value) -> Vec<YouTubeEmote> {
    let mut emotes = Vec::new();
    let mut seen_codes = HashSet::new();

    let picker = find_json_key(data, "emojiPickerRenderer");
    let mut channel_emoji_ids: HashSet<String> = HashSet::new();
    if let Some(categories) = picker
        .and_then(|p| p.get("categories"))
        .and_then(Value::as_array)
    {
        for cat in categories {
            let Some(cat_r) = cat.get("emojiPickerCategoryRenderer") else {
                continue;
            };
            let cat_id = cat_r
                .get("categoryId")
                .and_then(Value::as_str)
                .unwrap_or("");
            let is_channel_cat = cat_id.starts_with("UC")
                || cat_r
                    .get("useAlphaIndexing")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
            if is_channel_cat {
                if let Some(ids) = cat_r.get("emojiIds").and_then(Value::as_array) {
                    for id in ids.iter().filter_map(Value::as_str) {
                        channel_emoji_ids.insert(id.to_owned());
                    }
                }
            }
        }
    }

    let Some(emojis) = data
        .pointer("/continuationContents/liveChatContinuation/emojis")
        .or_else(|| picker.and_then(|p| p.get("emojis")))
        .and_then(Value::as_array)
    else {
        return emotes;
    };

    for emoji in emojis {
        let is_custom = emoji
            .get("isCustomEmoji")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let is_locked = emoji
            .get("isLocked")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if !is_custom || is_locked {
            continue;
        }

        let Some(emoji_id) = emoji.get("emojiId").and_then(Value::as_str) else {
            continue;
        };
        let Some(code) = emoji
            .pointer("/shortcuts/0")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let Some(url) = emoji
            .pointer("/image/thumbnails")
            .and_then(Value::as_array)
            .and_then(|thumbs| thumbs.last())
            .and_then(|t| t.get("url"))
            .and_then(Value::as_str)
            .filter(|u| is_allowed_emote_url(u))
        else {
            continue;
        };

        if seen_codes.insert(code.to_owned()) {
            let is_channel = channel_emoji_ids.contains(emoji_id) || emoji_id.starts_with("UC");
            emotes.push(YouTubeEmote {
                code: code.to_owned(),
                emoji_id: emoji_id.to_owned(),
                url: url.to_owned(),
                is_channel,
            });
        }
    }

    emotes
}

pub fn build_rich_message_segments(
    text: &str,
    emote_ids: &std::collections::HashMap<String, String>,
) -> Vec<Value> {
    if emote_ids.is_empty() {
        return vec![json!({ "text": text })];
    }

    let mut segments = Vec::new();
    let mut text_buf = String::new();

    for part in text.split_inclusive(|c: char| c.is_whitespace()) {
        let trimmed = part.trim_end();
        let trailing_ws = &part[trimmed.len()..];

        if let Some(emoji_id) = emote_ids.get(trimmed) {
            if !text_buf.is_empty() {
                segments.push(json!({ "text": std::mem::take(&mut text_buf) }));
            }
            segments.push(json!({ "emojiId": emoji_id }));
            if !trailing_ws.is_empty() {
                text_buf.push_str(trailing_ws);
            }
        } else {
            text_buf.push_str(part);
        }
    }

    if !text_buf.is_empty() {
        segments.push(json!({ "text": text_buf }));
    }

    if segments.is_empty() {
        segments.push(json!({ "text": text }));
    }

    segments
}

pub fn extract_live_chat_bootstrap(html: &str) -> Option<BootstrapResult> {
    let api_key = extract_ytcfg_string(html, "INNERTUBE_API_KEY")?;
    let client_version = extract_ytcfg_string(html, "INNERTUBE_CLIENT_VERSION")
        .unwrap_or_else(|| "2.20260101.00.00".to_owned());
    let visitor_data = extract_ytcfg_string(html, "VISITOR_DATA");
    let player = extract_yt_initial_player_response(html);
    let channel_id = player
        .as_ref()
        .and_then(|data| {
            data.pointer("/videoDetails/channelId")
                .and_then(Value::as_str)
                .map(str::to_owned)
        })
        .filter(|id| id.starts_with("UC") && id.len() >= 12);

    let data = extract_yt_initial_data(html)?;

    let live_chat = data
        .pointer("/continuationContents/liveChatContinuation")
        .or_else(|| find_json_key(&data, "liveChatRenderer"));
    let Some(live_chat) = live_chat else {
        let player = player.as_ref()?;
        if player
            .pointer("/playabilityStatus/status")
            .and_then(Value::as_str)
            != Some("OK")
            || player
                .pointer("/videoDetails/videoId")
                .and_then(Value::as_str)
                .is_none()
        {
            return None;
        }
        return Some(BootstrapResult {
            context: YouTubeLiveChatContext {
                api_key,
                client_version,
                visitor_data,
                channel_id,
                subscribe_params: None,
                send_params: None,
                emote_ids: std::collections::HashMap::new(),
            },
            continuation: None,
            disabled: true,
            initial_delay: 0,
        });
    };

    let (primary_continuation, initial_delay) = continuation_with_default(live_chat, 0);
    let fallback_menu_continuation = live_chat
        .pointer(
            "/header/liveChatHeaderRenderer/viewSelector/sortFilterSubMenuRenderer/subMenuItems",
        )
        .and_then(Value::as_array)
        .and_then(|items| {
            items
                .first()
                .and_then(|item| item.pointer("/continuation/reloadContinuationData/continuation"))
                .and_then(Value::as_str)
                .map(str::to_owned)
        });

    let continuation = primary_continuation.or(fallback_menu_continuation);
    let send_params = extract_send_params(&data);
    let subscribe_params = channel_id
        .as_deref()
        .and_then(|id| find_subscribe_params(&data, id))
        .map(str::to_owned);

    Some(BootstrapResult {
        context: YouTubeLiveChatContext {
            api_key,
            client_version,
            visitor_data,
            channel_id,
            subscribe_params,
            send_params,
            emote_ids: std::collections::HashMap::new(),
        },
        continuation,
        disabled: false,
        initial_delay,
    })
}

fn find_subscribe_params<'a>(data: &'a Value, channel_id: &str) -> Option<&'a str> {
    match data {
        Value::Object(fields) => {
            if let Some(endpoint) = fields.get("subscribeEndpoint") {
                if endpoint
                    .get("channelIds")
                    .and_then(Value::as_array)
                    .is_some_and(|ids| ids.len() == 1 && ids[0].as_str() == Some(channel_id))
                {
                    if let Some(params) = endpoint
                        .get("params")
                        .and_then(Value::as_str)
                        .filter(|value| !value.trim().is_empty())
                    {
                        return Some(params);
                    }
                }
            }
            fields
                .values()
                .find_map(|item| find_subscribe_params(item, channel_id))
        }
        Value::Array(items) => items
            .iter()
            .find_map(|item| find_subscribe_params(item, channel_id)),
        _ => None,
    }
}

fn extract_next_continuation(live_chat: &Value) -> (Option<String>, u64) {
    continuation_with_default(live_chat, DEFAULT_POLL_MS)
}
fn continuation_with_default(live_chat: &Value, default: u64) -> (Option<String>, u64) {
    let Some(continuations) = live_chat.get("continuations").and_then(Value::as_array) else {
        return (None, default);
    };

    for cont in continuations {
        for key in [
            "invalidationContinuationData",
            "timedContinuationData",
            "liveChatReplayContinuationData",
            "reloadContinuationData",
        ] {
            if let Some(obj) = cont.get(key) {
                if let Some(token) = obj.get("continuation").and_then(Value::as_str) {
                    let timeout_ms = obj
                        .get("timeoutMs")
                        .and_then(Value::as_u64)
                        .map(|ms| ms.max(MIN_POLL_MS))
                        .unwrap_or(default);
                    return (Some(token.to_owned()), timeout_ms);
                }
            }
        }
    }

    (None, default)
}

fn parse_runs(runs_val: Option<&Value>) -> (String, Vec<YouTubeMessageRun>) {
    let mut plain = String::new();
    let mut runs = Vec::new();

    let Some(items) = runs_val.and_then(Value::as_array) else {
        return (plain, runs);
    };

    for item in items {
        if let Some(text) = item.get("text").and_then(Value::as_str) {
            plain.push_str(text);
            runs.push(YouTubeMessageRun::Text {
                content: text.to_owned(),
            });
        } else if let Some(emoji) = item.get("emoji") {
            let code = emoji
                .pointer("/shortcuts/0")
                .and_then(Value::as_str)
                .or_else(|| emoji.get("emojiId").and_then(Value::as_str))
                .unwrap_or("")
                .to_owned();

            let url = emoji
                .pointer("/image/thumbnails")
                .and_then(Value::as_array)
                .and_then(|thumbs| thumbs.last())
                .and_then(|t| t.get("url"))
                .and_then(Value::as_str);

            let is_custom = emoji
                .get("isCustomEmoji")
                .and_then(Value::as_bool)
                .unwrap_or(false);

            if let Some(url) = url.filter(|u| is_custom && is_allowed_emote_url(u)) {
                plain.push_str(&code);
                runs.push(YouTubeMessageRun::Emote {
                    code,
                    url: url.to_owned(),
                });
            } else {
                let text = emoji
                    .get("emojiId")
                    .and_then(Value::as_str)
                    .unwrap_or(&code);
                plain.push_str(text);
                runs.push(YouTubeMessageRun::Text {
                    content: text.to_owned(),
                });
            }
        }
    }

    (plain, runs)
}

fn parse_badges(renderer: &Value) -> Vec<String> {
    let mut badges = Vec::new();
    let Some(items) = renderer.get("authorBadges").and_then(Value::as_array) else {
        return badges;
    };

    for badge in items {
        let Some(br) = badge.get("liveChatAuthorBadgeRenderer") else {
            continue;
        };
        if let Some(icon_type) = br.pointer("/icon/iconType").and_then(Value::as_str) {
            match icon_type {
                "OWNER" => badges.push("broadcaster".to_owned()),
                "MODERATOR" => badges.push("moderator".to_owned()),
                "VERIFIED" => badges.push("vip".to_owned()),
                _ => {}
            }
        } else if br.get("customThumbnail").is_some() {
            badges.push("subscriber".to_owned());
        }
    }

    badges
}

fn extract_simple_or_runs_text(val: Option<&Value>) -> Option<String> {
    let v = val?;
    if let Some(s) = v.get("simpleText").and_then(Value::as_str) {
        return Some(s.to_owned());
    }
    let runs = v.get("runs")?.as_array()?;
    let mut out = String::new();
    for r in runs {
        if let Some(t) = r.get("text").and_then(Value::as_str) {
            out.push_str(t);
        }
    }
    (!out.is_empty()).then_some(out)
}

fn parse_timestamp_ms(renderer: &Value) -> i64 {
    renderer
        .get("timestampUsec")
        .and_then(Value::as_str)
        .and_then(|s| s.parse::<i64>().ok())
        .map(|usec| usec / 1_000)
        .unwrap_or_else(|| chrono::Utc::now().timestamp_millis())
}

fn parse_single_item(video_id: &str, item: &Value) -> Option<YouTubeChatMessage> {
    if let Some(r) = item.get("liveChatTextMessageRenderer") {
        let id = r.get("id").and_then(Value::as_str)?.to_owned();
        let author = r
            .pointer("/authorName/simpleText")
            .and_then(Value::as_str)
            .unwrap_or("YouTube User")
            .to_owned();
        let (message, runs) = parse_runs(r.pointer("/message/runs"));
        if message.is_empty() && runs.is_empty() {
            return None;
        }
        let badges = parse_badges(r);
        let username = author.trim_start_matches('@').to_owned();
        let color = Some(resolve_youtube_author_color(&username, &badges));
        return Some(YouTubeChatMessage {
            id,
            channel: video_id.to_owned(),
            username,
            display_name: author,
            message,
            timestamp_ms: parse_timestamp_ms(r),
            color,
            badges,
            emotes: None,
            runs,
            youtube_meta: None,
            platform: "youtube".to_owned(),
        });
    }

    if let Some(r) = item.get("liveChatPaidMessageRenderer") {
        let id = r.get("id").and_then(Value::as_str)?.to_owned();
        let author = r
            .pointer("/authorName/simpleText")
            .and_then(Value::as_str)
            .unwrap_or("YouTube User")
            .to_owned();
        let amount = extract_simple_or_runs_text(r.get("purchaseAmountText"));
        let (message, runs) = parse_runs(r.pointer("/message/runs"));
        let badges = parse_badges(r);
        let username = author.trim_start_matches('@').to_owned();
        let color = Some(resolve_youtube_author_color(&username, &badges));
        return Some(YouTubeChatMessage {
            id,
            channel: video_id.to_owned(),
            username,
            display_name: author,
            message,
            timestamp_ms: parse_timestamp_ms(r),
            color,
            badges,
            emotes: None,
            runs,
            youtube_meta: Some(YouTubeMessageMeta {
                kind: "superchat".to_owned(),
                amount,
                header: None,
            }),
            platform: "youtube".to_owned(),
        });
    }

    if let Some(r) = item.get("liveChatPaidStickerRenderer") {
        let id = r.get("id").and_then(Value::as_str)?.to_owned();
        let author = r
            .pointer("/authorName/simpleText")
            .and_then(Value::as_str)
            .unwrap_or("YouTube User")
            .to_owned();
        let amount = extract_simple_or_runs_text(r.get("purchaseAmountText"));
        let badges = parse_badges(r);
        let username = author.trim_start_matches('@').to_owned();
        let color = Some(resolve_youtube_author_color(&username, &badges));
        return Some(YouTubeChatMessage {
            id,
            channel: video_id.to_owned(),
            username,
            display_name: author,
            message: String::new(),
            timestamp_ms: parse_timestamp_ms(r),
            color,
            badges,
            emotes: None,
            runs: Vec::new(),
            youtube_meta: Some(YouTubeMessageMeta {
                kind: "supersticker".to_owned(),
                amount,
                header: None,
            }),
            platform: "youtube".to_owned(),
        });
    }

    if let Some(r) = item.get("liveChatMembershipItemRenderer") {
        let id = r.get("id").and_then(Value::as_str)?.to_owned();
        let author = r
            .pointer("/authorName/simpleText")
            .and_then(Value::as_str)
            .unwrap_or("YouTube User")
            .to_owned();
        let header = extract_simple_or_runs_text(r.get("headerPrimaryText"))
            .or_else(|| extract_simple_or_runs_text(r.get("headerSubtext")));
        let (message, runs) = parse_runs(r.pointer("/message/runs"));
        let badges = parse_badges(r);
        let username = author.trim_start_matches('@').to_owned();
        let color = Some(resolve_youtube_author_color(&username, &badges));
        return Some(YouTubeChatMessage {
            id,
            channel: video_id.to_owned(),
            username,
            display_name: author,
            message,
            timestamp_ms: parse_timestamp_ms(r),
            color,
            badges,
            emotes: None,
            runs,
            youtube_meta: Some(YouTubeMessageMeta {
                kind: "membership".to_owned(),
                amount: None,
                header,
            }),
            platform: "youtube".to_owned(),
        });
    }

    None
}

pub fn parse_chat_actions(
    video_id: &str,
    data: &Value,
) -> (Vec<YouTubeChatMessage>, Option<String>, u64) {
    let Some(live_chat) = data.pointer("/continuationContents/liveChatContinuation") else {
        return (Vec::new(), None, DEFAULT_POLL_MS);
    };

    let (next_continuation, timeout_ms) = extract_next_continuation(live_chat);
    let mut messages = Vec::new();

    if let Some(actions) = live_chat.get("actions").and_then(Value::as_array) {
        for action in actions {
            if let Some(item) = action.pointer("/addChatItemAction/item") {
                if let Some(msg) = parse_single_item(video_id, item) {
                    messages.push(msg);
                }
            }
        }
    }

    (messages, next_continuation, timeout_ms)
}

fn emit_connection_state(app: &AppHandle, video_id: &str, state: &str) {
    let _ = app.emit(
        "youtube-connection-state",
        YouTubeConnectionStateEvent {
            channel: video_id.to_owned(),
            state: state.to_owned(),
        },
    );
}

async fn bootstrap_live_chat_http(
    http: &reqwest::Client,
    video_id: &str,
    auth: Option<&YouTubeAuthInfo>,
) -> Result<BootstrapResult, YouTubeError> {
    let url = format!("{YOUTUBE_ORIGIN}/watch?v={video_id}");
    let mut req = http.get(&url).header("Accept-Language", "en-US,en;q=0.9");
    if let Some(auth_info) = auth {
        req = apply_auth_headers(req, auth_info);
    }

    let response = READ.send(req, false).await?;
    if response.status() == reqwest::StatusCode::UNAUTHORIZED && auth.is_some() {
        return Err(YouTubeError::AuthExpired);
    }
    let html = response.error_for_status()?.text().await?;
    if auth.is_none()
        && extract_yt_initial_player_response(&html).is_some_and(|p| {
            p.pointer("/playabilityStatus/status")
                .and_then(Value::as_str)
                == Some("LOGIN_REQUIRED")
        })
    {
        return Err(YouTubeError::LoginRequired);
    }
    extract_live_chat_bootstrap(&html)
        .ok_or_else(|| YouTubeError::Chat("Failed to initialize YouTube live chat".to_owned()))
}

pub async fn update_youtube_subscriptions(app: &AppHandle, channels: Vec<String>) {
    let desired: HashSet<String> = channels
        .into_iter()
        .map(|id| id.trim().to_owned())
        .filter(|id| is_valid_video_id(id))
        .collect();

    let state = app.state::<YouTubeState>();
    let mut tasks = state.chat_tasks.lock().await;

    let to_remove: Vec<String> = tasks
        .keys()
        .filter(|id| !desired.contains(*id))
        .cloned()
        .collect();

    for id in to_remove {
        if let Some(tx) = tasks.remove(&id) {
            let _ = tx.shutdown.send(());
        }
        state.send_contexts.lock().await.remove(&id);
        state.pending_subscriptions.lock().await.remove(&id);
    }

    for video_id in desired {
        if tasks
            .get(&video_id)
            .is_some_and(|task| !task.shutdown.is_closed())
        {
            continue;
        }
        state.send_contexts.lock().await.remove(&video_id);
        tasks.insert(video_id.clone(), start_poller(app, video_id));
    }
}

pub async fn resubscribe_all_channels(app: &AppHandle) {
    let state = app.state::<YouTubeState>();
    let mut tasks = state.chat_tasks.lock().await;
    state.send_contexts.lock().await.clear();
    state.pending_subscriptions.lock().await.clear();
    for (video_id, task) in tasks.iter_mut() {
        let old = std::mem::replace(task, start_poller(app, video_id.clone()));
        let _ = old.shutdown.send(());
    }
}

fn start_poller(app: &AppHandle, video_id: String) -> YouTubeChatTask {
    let identity = Arc::new(());
    let (shutdown, receiver) = tokio::sync::oneshot::channel();
    spawn_channel_poller(app.clone(), video_id, Arc::clone(&identity), receiver);
    YouTubeChatTask { identity, shutdown }
}

async fn lock_current_task<'a>(
    state: &'a YouTubeState,
    video_id: &str,
    identity: &Arc<()>,
) -> Option<tokio::sync::MutexGuard<'a, std::collections::HashMap<String, YouTubeChatTask>>> {
    let tasks = state.chat_tasks.lock().await;
    tasks
        .get(video_id)
        .is_some_and(|task| Arc::ptr_eq(&task.identity, identity))
        .then_some(tasks)
}

async fn poll(
    http: &reqwest::Client,
    bootstrap: &BootstrapResult,
    continuation: &str,
    auth_now: Option<&YouTubeAuthInfo>,
) -> Result<(Value, reqwest::header::HeaderMap), YouTubeError> {
    let req = poll_request(http, bootstrap, continuation, auth_now);
    read_authenticated_json(READ.send(req, true).await?).await
}

fn poll_request(
    http: &reqwest::Client,
    bootstrap: &BootstrapResult,
    continuation: &str,
    auth_now: Option<&YouTubeAuthInfo>,
) -> reqwest::RequestBuilder {
    let url = format!(
        "{YOUTUBE_ORIGIN}/youtubei/v1/live_chat/get_live_chat?key={}",
        bootstrap.context.api_key
    );
    let mut client_obj = json!({
        "clientName": "WEB",
        "clientVersion": bootstrap.context.client_version,
        "hl": "en",
        "gl": "US"
    });
    if let Some(vd) = bootstrap
        .context
        .visitor_data
        .as_deref()
        .filter(|s| !s.is_empty())
    {
        client_obj["visitorData"] = json!(vd);
    }
    let body = json!({
        "context": { "client": client_obj },
        "continuation": continuation
    });

    let mut req = http
        .post(&url)
        .header("X-YouTube-Client-Name", "1")
        .header(
            "X-YouTube-Client-Version",
            &bootstrap.context.client_version,
        )
        .json(&body);

    if let Some(auth_info) = auth_now {
        req = apply_auth_headers(req, auth_info);
    }

    req
}

async fn account_panel(
    http: &reqwest::Client,
    id: &str,
    auth: &YouTubeAuthInfo,
) -> Result<(YouTubeLiveChatContext, Value, reqwest::header::HeaderMap), YouTubeError> {
    let bootstrap = bootstrap_live_chat_http(http, id, Some(auth)).await?;
    let token = bootstrap
        .continuation
        .as_deref()
        .ok_or_else(|| YouTubeError::Chat("Missing chat continuation".into()))?;
    tokio::time::sleep(Duration::from_millis(bootstrap.initial_delay)).await;
    let (data, headers) = poll(http, &bootstrap, token, Some(auth)).await?;
    Ok((bootstrap.context, data, headers))
}

fn eligibility_delay(age: Duration) -> Duration {
    Duration::from_secs(match age.as_secs() {
        0..=299 => 60,
        300..=899 => 120,
        _ => 300,
    })
}

fn panel_failure_delay(failures: &mut usize) -> Duration {
    let seconds = [30, 60, 120, 300][*failures];
    *failures = (*failures + 1).min(3);
    Duration::from_secs(seconds)
}

fn spawn_channel_poller(
    app: AppHandle,
    video_id: String,
    identity: Arc<()>,
    mut shutdown_rx: tokio::sync::oneshot::Receiver<()>,
) {
    tauri::async_runtime::spawn(async move {
        let state = app.state::<YouTubeState>();
        let Ok(http) = build_innertube_http_client() else {
            if let Some(_task) = lock_current_task(&state, &video_id, &identity).await {
                emit_connection_state(&app, &video_id, "disconnected");
            }
            return;
        };

        let mut seen_ids: HashSet<String> = HashSet::new();
        let mut seen_order: VecDeque<String> = VecDeque::new();
        let mut seen_ticker_ids: HashSet<String> = HashSet::new();
        let mut last_restriction: Option<YouTubeChatRestrictionEvent> = None;
        let mut backoff_secs: u64 = 2;
        let mut consecutive_bad_requests: u8 = 0;

        loop {
            let (auth, generation) = {
                let guard = state.auth.lock().await;
                (guard.clone(), state.auth_generation())
            };

            let public = tokio::select! {
                _ = &mut shutdown_rx => return,
                res = async { READ.wait().await; bootstrap_live_chat_http(&http, &video_id, None).await } => res,
            };
            let private = matches!(public, Err(YouTubeError::LoginRequired)) && auth.is_some();
            let bootstrap = if private {
                tokio::select! {
                    _ = &mut shutdown_rx => return,
                    res = bootstrap_live_chat_http(&http, &video_id, auth.as_ref()) => res,
                }
            } else {
                public
            };

            if private
                && matches!(bootstrap, Err(YouTubeError::AuthExpired))
                && revoke_auth_for_task(&app, generation, Some((&video_id, &identity))).await
            {
                return;
            }
            let Some(task) = lock_current_task(&state, &video_id, &identity).await else {
                return;
            };
            let bootstrap = match bootstrap {
                Ok(b) => b,
                Err(_) => {
                    emit_connection_state(&app, &video_id, "reconnecting");
                    drop(task);
                    tokio::select! {
                        _ = &mut shutdown_rx => return,
                        _ = tokio::time::sleep(Duration::from_secs(backoff_secs)) => {}
                    }
                    backoff_secs = (backoff_secs * 2).min(30);
                    continue;
                }
            };

            if bootstrap.disabled {
                emit_connection_state(&app, &video_id, "disabled");
                return;
            }

            if private {
                let state = app.state::<YouTubeState>();
                state
                    .send_contexts
                    .lock()
                    .await
                    .insert(video_id.clone(), bootstrap.context.clone());
            }

            let Some(mut continuation) = bootstrap.continuation.clone() else {
                emit_connection_state(&app, &video_id, "reconnecting");
                drop(task);
                tokio::select! {
                    _ = &mut shutdown_rx => return,
                    _ = tokio::time::sleep(Duration::from_secs(backoff_secs)) => {}
                }
                backoff_secs = (backoff_secs * 2).min(30);
                continue;
            };

            emit_connection_state(&app, &video_id, "connected");
            drop(task);
            let mut is_first_poll = true;
            let mut previous_public_panel = None;
            let mut panel_retry = None;
            let mut panel_failures = 0;

            tokio::select! {
                _ = &mut shutdown_rx => return,
                _ = tokio::time::sleep(Duration::from_millis(bootstrap.initial_delay)) => {}
            }
            let mut emotes_emitted = false;

            loop {
                let (auth_now, generation) = {
                    let state = app.state::<YouTubeState>();
                    let guard = state.auth.lock().await;
                    (guard.clone(), state.auth_generation())
                };

                let response = tokio::select! {
                    biased;
                    _ = &mut shutdown_rx => return,
                    result = poll(&http,&bootstrap,&continuation,auth_now.as_ref().filter(|_|private)) => result,
                };
                if private
                    && matches!(response, Err(YouTubeError::AuthExpired))
                    && auth_now.is_some()
                {
                    if revoke_auth_for_task(&app, generation, Some((&video_id, &identity))).await {
                        return;
                    }
                    // A request using older cookies cannot decide the current session's state.
                    break;
                }
                let public_panel = response
                    .as_ref()
                    .ok()
                    .and_then(|(data, _)| extract_chat_restriction(&video_id, data));
                let mut panel = None;
                if let (false, Some(account), Ok(_)) = (private, auth_now.as_ref(), &response) {
                    if is_first_poll
                        || panel_retry.is_some_and(|deadline| std::time::Instant::now() >= deadline)
                        || (public_panel.is_some() && public_panel != previous_public_panel)
                    {
                        let result = tokio::select! {
                            _=&mut shutdown_rx=>return,
                            result=account_panel(&http,&video_id,account)=>result,
                        };
                        match result {
                            Ok((ctx, data, headers)) => {
                                apply_cookie_rotation(
                                    &state,
                                    generation,
                                    &headers,
                                    Some((&video_id, &identity)),
                                    store_auth,
                                )
                                .await;
                                let Some(_task) =
                                    lock_current_task(&state, &video_id, &identity).await
                                else {
                                    return;
                                };
                                panel_failures = 0;
                                let mut pending = state.pending_subscriptions.lock().await;
                                // Missing panel data cannot confirm that participation was unlocked.
                                if extract_chat_restriction(&video_id, &data)
                                    .is_some_and(|r| r.mode.as_deref() != Some("subscribers_only"))
                                {
                                    pending.remove(&video_id);
                                }
                                panel_retry = pending.get(&video_id).map(|since| {
                                    std::time::Instant::now() + eligibility_delay(since.elapsed())
                                });
                                panel = Some((ctx, data));
                            }
                            Err(YouTubeError::AuthExpired) => {
                                if revoke_auth_for_task(
                                    &app,
                                    generation,
                                    Some((&video_id, &identity)),
                                )
                                .await
                                {
                                    return;
                                }
                            }
                            Err(_) => {
                                panel_retry = Some(
                                    std::time::Instant::now()
                                        + panel_failure_delay(&mut panel_failures),
                                );
                            }
                        }
                        previous_public_panel = public_panel;
                    }
                }
                if let (true, Ok((_, headers))) = (private, &response) {
                    if headers.contains_key(reqwest::header::SET_COOKIE) {
                        apply_cookie_rotation(
                            &state,
                            generation,
                            headers,
                            Some((&video_id, &identity)),
                            store_auth,
                        )
                        .await;
                    }
                }
                let Some(task) = lock_current_task(&state, &video_id, &identity).await else {
                    return;
                };
                let data = match response {
                    Ok((data, _)) => {
                        consecutive_bad_requests = 0;
                        data
                    }
                    Err(error) => {
                        let is_bad_request = error.to_string().contains("400 Bad Request");
                        if is_bad_request {
                            consecutive_bad_requests = consecutive_bad_requests.saturating_add(1);
                            if consecutive_bad_requests >= 3 {
                                log::info!(
                                    "[YouTubeChat] stopping chat polling for {video_id} after {consecutive_bad_requests} consecutive 400 Bad Request responses (stream likely offline)"
                                );
                                emit_connection_state(&app, &video_id, "disabled");
                                return;
                            }
                        } else {
                            consecutive_bad_requests = 0;
                        }
                        log::warn!("[YouTubeChat] get_live_chat failed for {video_id}: {error}");
                        emit_connection_state(&app, &video_id, "reconnecting");
                        break;
                    }
                };

                if let Some((ctx, _)) = &panel {
                    state
                        .send_contexts
                        .lock()
                        .await
                        .insert(video_id.clone(), ctx.clone());
                    emotes_emitted = false;
                }
                let personalized = panel.as_ref().map(|(_, value)| value);
                let metadata = personalized.unwrap_or(&data);
                if private || personalized.is_some() || auth_now.is_none() {
                    if let Some(params) = extract_send_params(metadata) {
                        let state = app.state::<YouTubeState>();
                        let mut contexts = state.send_contexts.lock().await;
                        if let Some(ctx) = contexts.get_mut(&video_id) {
                            ctx.send_params = Some(params);
                        }
                    }

                    if let Some(restriction) = extract_chat_restriction(&video_id, metadata) {
                        if last_restriction.as_ref() != Some(&restriction) {
                            let _ = app.emit("youtube-chat-restriction", &restriction);
                            last_restriction = Some(restriction);
                        }
                    }

                    if !emotes_emitted {
                        let emotes = extract_youtube_emotes(metadata);
                        if !emotes.is_empty() {
                            emotes_emitted = true;
                            let state = app.state::<YouTubeState>();
                            if let Some(ctx) = state.send_contexts.lock().await.get_mut(&video_id) {
                                for e in &emotes {
                                    ctx.emote_ids.insert(e.code.clone(), e.emoji_id.clone());
                                }
                            }
                            let _ = app.emit(
                                "youtube-emotes",
                                YouTubeEmotesEvent {
                                    channel: video_id.clone(),
                                    emotes,
                                },
                            );
                        }
                    }
                }
                for ticker in parse_ticker_actions(&video_id, &data) {
                    if seen_ticker_ids.insert(ticker.id.clone()) {
                        let _ = app.emit("youtube-ticker-item", &ticker);
                    }
                }

                let (messages, next_cont, timeout_ms) = parse_chat_actions(&video_id, &data);
                let mut fresh_messages = Vec::new();
                for msg in messages {
                    if seen_ids.insert(msg.id.clone()) {
                        seen_order.push_back(msg.id.clone());
                        if seen_order.len() > MAX_SEEN_IDS {
                            if let Some(old) = seen_order.pop_front() {
                                seen_ids.remove(&old);
                            }
                        }
                        fresh_messages.push(msg);
                    }
                }

                drop(task);
                let poll_window_start = tokio::time::Instant::now();
                if is_first_poll || fresh_messages.len() <= 1 {
                    for msg in &fresh_messages {
                        {
                            let Some(_task) = lock_current_task(&state, &video_id, &identity).await
                            else {
                                return;
                            };
                            let _ = app.emit("youtube-chat-message", msg);
                        }
                    }
                } else {
                    let step_ms = compute_drip_interval_ms(fresh_messages.len(), timeout_ms);
                    for (idx, msg) in fresh_messages.iter().enumerate() {
                        {
                            let Some(_task) = lock_current_task(&state, &video_id, &identity).await
                            else {
                                return;
                            };
                            let _ = app.emit("youtube-chat-message", msg);
                        }
                        if idx + 1 < fresh_messages.len() && step_ms > 0 {
                            tokio::select! {
                                _ = &mut shutdown_rx => return,
                                _ = tokio::time::sleep(Duration::from_millis(step_ms)) => {}
                            }
                        }
                    }
                }
                is_first_poll = false;

                let Some(token) = next_cont else {
                    let Some(_task) = lock_current_task(&state, &video_id, &identity).await else {
                        return;
                    };
                    emit_connection_state(&app, &video_id, "reconnecting");
                    break;
                };
                continuation = token;
                backoff_secs = 2;

                let remaining =
                    Duration::from_millis(timeout_ms).saturating_sub(poll_window_start.elapsed());
                if !remaining.is_zero() {
                    tokio::select! {
                        _ = &mut shutdown_rx => return,
                        _ = tokio::time::sleep(remaining) => {}
                    }
                }
            }

            tokio::select! {
                _ = &mut shutdown_rx => return,
                _ = tokio::time::sleep(Duration::from_secs(backoff_secs)) => {}
            }
            backoff_secs = (backoff_secs * 2).min(30);
        }
    });
}

pub async fn send_chat_message(
    app: &AppHandle,
    video_id: &str,
    message: &str,
) -> Result<YouTubeSendReceipt, YouTubeError> {
    let video_id = video_id.trim();
    if !is_valid_video_id(video_id) {
        return Err(YouTubeError::Validation(
            "Invalid YouTube video ID".to_owned(),
        ));
    }
    let trimmed = message.trim();
    if trimmed.is_empty() {
        return Err(YouTubeError::Validation(
            "Message cannot be empty".to_owned(),
        ));
    }
    if trimmed.chars().count() > MAX_MESSAGE_CHARS {
        return Err(YouTubeError::Validation(format!(
            "Message exceeds {MAX_MESSAGE_CHARS} characters"
        )));
    }

    let state = app.state::<YouTubeState>();
    let (auth, generation) = {
        let guard = state.auth.lock().await;
        let auth = guard
            .clone()
            .ok_or_else(|| YouTubeError::Auth("Not authenticated with YouTube".to_owned()))?;
        (auth, state.auth_generation())
    };

    let http = build_innertube_http_client()?;

    let mut ctx = {
        let guard = state.send_contexts.lock().await;
        guard.get(video_id).cloned()
    };

    if ctx.as_ref().and_then(|c| c.send_params.as_ref()).is_none() {
        let fresh = match bootstrap_live_chat_http(&http, video_id, Some(&auth)).await {
            Err(YouTubeError::AuthExpired) => {
                revoke_auth(app, generation).await;
                return Err(YouTubeError::AuthExpired);
            }
            result => result?,
        };
        if fresh.disabled {
            return Err(YouTubeError::Chat("Live chat is disabled".to_owned()));
        }
        ctx = Some(fresh.context);
    }

    let ctx = ctx.ok_or_else(|| YouTubeError::Chat("Chat context unavailable".to_owned()))?;
    let send_params = ctx.send_params.as_deref().ok_or_else(|| {
        YouTubeError::Chat("Sending messages is not available in this chat".to_owned())
    })?;

    let url = format!(
        "{YOUTUBE_ORIGIN}/youtubei/v1/live_chat/send_message?key={}",
        ctx.api_key
    );
    let mut client_obj = json!({
        "clientName": "WEB",
        "clientVersion": ctx.client_version,
        "hl": "en",
        "gl": "US"
    });
    if let Some(vd) = ctx.visitor_data.as_deref().filter(|s| !s.is_empty()) {
        client_obj["visitorData"] = json!(vd);
    }
    let text_segments = build_rich_message_segments(trimmed, &ctx.emote_ids);
    let body = json!({
        "context": { "client": client_obj },
        "params": send_params,
        "clientMessageId": uuid::Uuid::new_v4().to_string(),
        "richMessage": {
            "textSegments": text_segments
        }
    });

    let request = apply_auth_headers(http.post(&url), &auth)
        .header("X-YouTube-Client-Name", "1")
        .header("X-YouTube-Client-Version", &ctx.client_version)
        .json(&body);
    {
        let _current = state
            .lock_current_auth(generation)
            .await
            .ok_or(YouTubeError::Throttled)?;
        if WRITE.blocked() {
            return Err(YouTubeError::Throttled);
        }
        state
            .sends
            .lock()
            .await
            .reserve(video_id, trimmed, std::time::Instant::now())?;
    }
    let resp = WRITE.send(request, false).await?;

    let data = read_chat_response(app, generation, resp).await?;
    Ok(YouTubeSendReceipt {
        message: parse_send_confirmation(video_id, &data)?,
        channel_name: auth.channel_name,
    })
}

fn parse_send_confirmation(
    video_id: &str,
    data: &Value,
) -> Result<Option<YouTubeChatMessage>, YouTubeError> {
    if !data.is_object() || data.get("error").is_some() {
        let err_msg = data
            .pointer("/error/message")
            .and_then(Value::as_str)
            .unwrap_or("Failed to send message");
        return Err(YouTubeError::Chat(err_msg.to_owned()));
    }

    if let Some(actions) = data.get("actions").and_then(Value::as_array) {
        let mut confirmed = None;
        for action in actions {
            if let Some(err_text) = extract_simple_or_runs_text(action.pointer(
                "/showLiveChatActionPanelAction/panelToShow/liveChatErrorMessageRenderer/errorText",
            ))
            .or_else(|| {
                extract_simple_or_runs_text(
                    action
                        .pointer("/addChatItemAction/item/liveChatPlaceholderItemRenderer/message"),
                )
            }) {
                return Err(YouTubeError::Chat(err_text));
            }
            if confirmed.is_none() {
                confirmed = action
                    .pointer("/addChatItemAction/item")
                    .filter(|item| item.get("liveChatTextMessageRenderer").is_some())
                    .and_then(|item| parse_single_item(video_id, item));
            }
        }
        return Ok(confirmed);
    }

    Ok(None)
}

pub async fn subscribe_to_channel(app: &AppHandle, video_id: &str) -> Result<(), YouTubeError> {
    let video_id = video_id.trim();
    if !is_valid_video_id(video_id) {
        return Err(YouTubeError::Validation(
            "Invalid YouTube video ID".to_owned(),
        ));
    }

    let state = app.state::<YouTubeState>();
    let (auth, generation) = {
        let guard = state.auth.lock().await;
        let auth = guard
            .clone()
            .ok_or_else(|| YouTubeError::Auth("Not authenticated with YouTube".to_owned()))?;
        (auth, state.auth_generation())
    };

    let http = build_innertube_http_client()?;

    let mut ctx = {
        let guard = state.send_contexts.lock().await;
        guard.get(video_id).cloned()
    };

    if ctx.as_ref().and_then(|c| c.channel_id.as_ref()).is_none() {
        let fresh = match bootstrap_live_chat_http(&http, video_id, Some(&auth)).await {
            Err(YouTubeError::AuthExpired) => {
                revoke_auth(app, generation).await;
                return Err(YouTubeError::AuthExpired);
            }
            result => result?,
        };
        ctx = Some(fresh.context);
    }

    let ctx = ctx.ok_or_else(|| YouTubeError::Chat("Chat context unavailable".to_owned()))?;
    let channel_id = ctx
        .channel_id
        .as_deref()
        .ok_or_else(|| YouTubeError::Chat("Could not resolve YouTube channel ID".to_owned()))?;

    let url = format!(
        "{YOUTUBE_ORIGIN}/youtubei/v1/subscription/subscribe?key={}",
        ctx.api_key
    );
    let mut client_obj = json!({
        "clientName": "WEB",
        "clientVersion": ctx.client_version,
        "hl": "en",
        "gl": "US"
    });
    if let Some(vd) = ctx.visitor_data.as_deref().filter(|s| !s.is_empty()) {
        client_obj["visitorData"] = json!(vd);
    }
    let subscribe_params = ctx
        .subscribe_params
        .as_deref()
        .filter(|s| !s.is_empty())
        .unwrap_or("EgIIAhgA");
    let body = json!({
        "context": { "client": client_obj },
        "channelIds": [channel_id],
        "params": subscribe_params
    });

    let request = apply_auth_headers(http.post(&url), &auth)
        .header("X-YouTube-Client-Name", "1")
        .header("X-YouTube-Client-Version", &ctx.client_version)
        .json(&body);
    if state.auth_generation() != generation {
        return Err(YouTubeError::Throttled);
    }
    let resp = WRITE.send(request, false).await?;

    let data = read_chat_response(app, generation, resp).await?;
    if data.pointer("/error/status").is_some() {
        let err_msg = data
            .pointer("/error/message")
            .and_then(Value::as_str)
            .unwrap_or("Failed to subscribe");
        return Err(YouTubeError::Chat(err_msg.to_owned()));
    }

    let mut tasks = state.chat_tasks.lock().await;
    if let Some(task) = tasks.get_mut(video_id) {
        state.send_contexts.lock().await.remove(video_id);
        state
            .pending_subscriptions
            .lock()
            .await
            .insert(video_id.to_owned(), std::time::Instant::now());
        let old = std::mem::replace(task, start_poller(app, video_id.to_owned()));
        let _ = old.shutdown.send(());
    }
    Ok(())
}

async fn read_chat_response(
    app: &AppHandle,
    generation: u64,
    response: reqwest::Response,
) -> Result<Value, YouTubeError> {
    let (data, headers) = match read_authenticated_json(response).await {
        Err(YouTubeError::AuthExpired) => {
            revoke_auth(app, generation).await;
            return Err(YouTubeError::AuthExpired);
        }
        result => result?,
    };
    let state = app.state::<YouTubeState>();
    apply_cookie_rotation(&state, generation, &headers, None, store_auth).await;
    Ok(data)
}

async fn apply_cookie_rotation(
    state: &YouTubeState,
    generation: u64,
    headers: &reqwest::header::HeaderMap,
    task: Option<(&str, &Arc<()>)>,
    persist: impl FnOnce(&YouTubeAuthInfo) -> Result<(), YouTubeError>,
) {
    let Some(mut current) = state.lock_current_auth(generation).await else {
        return;
    };
    let Some(auth) = current.as_mut() else { return };
    let _task = if let Some((video_id, identity)) = task {
        let Some(guard) = lock_current_task(state, video_id, identity).await else {
            return;
        };
        Some(guard)
    } else {
        None
    };
    if merge_set_cookie_headers(&mut auth.cookies, headers) {
        if let Err(error) = persist(auth) {
            log::warn!("[YouTubeAuth] Could not save rotated credentials: {error}");
        }
        state.advance_auth_generation();
    }
}

pub fn clear_stored_auth(app: &AppHandle) {
    if let Err(error) = super::auth::clear_auth() {
        log::warn!("[YouTubeAuth] Could not clear saved credentials: {error}");
        let _ = app.emit("youtube-auth-storage-error", ());
    }
}

pub async fn revoke_auth(app: &AppHandle, generation: u64) {
    revoke_auth_for_task(app, generation, None).await;
}

async fn revoke_auth_for_task(
    app: &AppHandle,
    generation: u64,
    task: Option<(&str, &Arc<()>)>,
) -> bool {
    let state = app.state::<YouTubeState>();
    let Some(mut current) = state.lock_current_auth(generation).await else {
        return false;
    };
    let task_guard = if let Some((video_id, identity)) = task {
        let Some(task) = lock_current_task(&state, video_id, identity).await else {
            return false;
        };
        Some(task)
    } else {
        None
    };
    *state.sends.lock().await = Default::default();
    *current = None;
    state.advance_auth_generation();
    let _ = app.emit(
        "youtube-auth-changed",
        YouTubeAuthState {
            authenticated: false,
            username: None,
            avatar_url: None,
        },
    );
    let _ = app.emit("youtube-auth-expired", ());
    clear_stored_auth(app);
    drop(task_guard);
    drop(current);
    resubscribe_all_channels(app).await;
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn eligibility_checks_continue_beyond_ten_minutes() {
        // Arrange
        let ages = [299, 300, 600, 900, 3600];
        // Act
        let delays = ages.map(|age| eligibility_delay(Duration::from_secs(age)).as_secs());
        // Assert
        assert_eq!(delays, [60, 120, 120, 300, 300]);
    }

    #[test]
    fn panel_recovery_keeps_retrying_after_three_failures() {
        // Arrange
        let mut failures = 0;
        // Act
        let delays = [(); 6].map(|_| panel_failure_delay(&mut failures).as_secs());
        // Assert
        assert_eq!(delays, [30, 60, 120, 300, 300, 300]);
    }

    #[test]
    fn public_continuations_do_not_send_account_headers() {
        // Arrange
        let http = build_innertube_http_client().unwrap();
        let html = r#"<script>ytcfg.set({"INNERTUBE_API_KEY":"test"});</script><script>var ytInitialData = {"liveChatRenderer":{}};</script>"#;
        let bootstrap = extract_live_chat_bootstrap(html).unwrap();
        let account: YouTubeAuthInfo = serde_json::from_value(
            json!({"username":"test","cookies":{"SID":"test","SAPISID":"test"},"page_id":"test"}),
        )
        .unwrap();
        // Act
        let public = poll_request(&http, &bootstrap, "public", None)
            .build()
            .unwrap();
        let private = poll_request(&http, &bootstrap, "private", Some(&account))
            .build()
            .unwrap();
        // Assert
        for name in [
            "cookie",
            "authorization",
            "x-goog-authuser",
            "x-goog-pageid",
        ] {
            assert!(!public.headers().contains_key(name));
            assert!(private.headers().contains_key(name));
        }
    }

    #[test]
    fn respects_long_poll_windows_and_initial_delay() {
        // Arrange
        let delays = [
            json!(500),
            json!(15000),
            json!(30000),
            json!(60000),
            json!("invalid"),
            Value::Null,
        ];
        // Act
        let actual=delays.map(|delay|{
            let data=json!({"continuations":[{"timedContinuationData":{"continuation":"next","timeoutMs":delay}}]});
            (extract_next_continuation(&data).1,continuation_with_default(&data,0).1)
        });
        // Assert
        assert_eq!(
            actual,
            [
                (1000, 1000),
                (15000, 15000),
                (30000, 30000),
                (60000, 60000),
                (3000, 0),
                (3000, 0)
            ]
        );
    }

    #[tokio::test]
    async fn only_current_poll_rotations_can_update_and_persist_the_session() {
        // Arrange
        let state = YouTubeState::new();
        *state.auth.lock().await = Some(
            serde_json::from_value(json!({
                "cookies": {"SID": "original"}, "username": "viewer"
            }))
            .unwrap(),
        );
        let identity = Arc::new(());
        let old = Arc::new(());
        let (shutdown, _receiver) = tokio::sync::oneshot::channel();
        state.chat_tasks.lock().await.insert(
            "video".into(),
            YouTubeChatTask {
                identity: Arc::clone(&identity),
                shutdown,
            },
        );
        let mut headers = reqwest::header::HeaderMap::new();
        let mut saved = Vec::new();
        let mut save = |auth: &YouTubeAuthInfo| {
            saved.push(auth.cookies["SID"].clone());
            Ok(())
        };

        // Act
        for (task, generation, value) in [
            (&old, 0, "SID=old"),
            (&identity, 0, "SID=rotated"),
            (&identity, 0, "SID=stale"),
            (&identity, 1, "SID=rotated"),
        ] {
            headers.insert(reqwest::header::SET_COOKIE, value.parse().unwrap());
            apply_cookie_rotation(
                &state,
                generation,
                &headers,
                Some(("video", task)),
                &mut save,
            )
            .await;
        }

        // Assert
        assert_eq!(saved, ["rotated"]);
        assert_eq!(state.auth_generation(), 1);
        assert_eq!(
            state.auth.lock().await.as_ref().unwrap().cookies["SID"],
            "rotated"
        );
    }

    #[tokio::test]
    async fn only_the_current_poller_can_publish_after_replacement_or_close() {
        // Arrange
        let state = YouTubeState::new();
        let video_id = "AbCdEf12345";
        let (old_shutdown, mut old_receiver) = tokio::sync::oneshot::channel();
        let old = Arc::new(());
        state.chat_tasks.lock().await.insert(
            video_id.to_owned(),
            YouTubeChatTask {
                identity: Arc::clone(&old),
                shutdown: old_shutdown,
            },
        );

        // Act
        let (shutdown, _receiver) = tokio::sync::oneshot::channel();
        let new = Arc::new(());
        let removed = state
            .chat_tasks
            .lock()
            .await
            .insert(
                video_id.to_owned(),
                YouTubeChatTask {
                    identity: Arc::clone(&new),
                    shutdown,
                },
            )
            .unwrap();
        removed.shutdown.send(()).unwrap();
        let may_publish_old = lock_current_task(&state, video_id, &old).await.is_some();
        let may_publish_new = lock_current_task(&state, video_id, &new).await.is_some();
        state.chat_tasks.lock().await.remove(video_id);

        // Assert
        assert!(old_receiver.try_recv().is_ok());
        assert!(!may_publish_old);
        assert!(may_publish_new);
        assert!(lock_current_task(&state, video_id, &new).await.is_none());
    }

    #[test]
    fn retries_a_bootstrap_without_a_continuation_and_distinguishes_disabled_chat() {
        // Arrange
        let metadata = r#"<script>ytcfg.set({"INNERTUBE_API_KEY":"test"});</script>"#;
        let missing_continuation = format!(
            r#"{metadata}<script>var ytInitialData = {{"liveChatRenderer":{{}}}};</script>"#
        );
        let incomplete = format!(r#"{metadata}<script>var ytInitialData = {{}};</script>"#);
        let playable = format!(
            r#"{incomplete}<script>var ytInitialPlayerResponse = {{"playabilityStatus":{{"status":"OK"}},"videoDetails":{{"videoId":"AbCdEf12345"}}}};</script>"#
        );

        // Act
        let chat = extract_live_chat_bootstrap(&missing_continuation).unwrap();
        let unknown = extract_live_chat_bootstrap(&incomplete);
        let disabled = extract_live_chat_bootstrap(&playable).unwrap();

        // Assert
        assert!(!chat.disabled);
        assert!(chat.continuation.is_none());
        assert!(unknown.is_none());
        assert!(disabled.disabled);
    }

    #[test]
    fn returns_the_message_from_the_send_response() {
        // Arrange
        let response = json!({ "actions": [{ "addChatItemAction": { "item": {
            "liveChatTextMessageRenderer": {
                "id": "official-id",
                "authorName": { "simpleText": "Channel" },
                "message": { "runs": [{ "text": "Hello" }] }
            }
        }}}] });

        // Act
        let message = parse_send_confirmation("AbCdEf12345", &response)
            .unwrap()
            .unwrap();

        // Assert
        assert_eq!(message.id, "official-id");
        assert_eq!(message.channel, "AbCdEf12345");
        assert_eq!(message.message, "Hello");
    }

    #[test]
    fn distinguishes_an_acknowledgement_from_a_send_error() {
        // Arrange
        let acknowledgement = json!({ "responseContext": {} });
        let denial = json!({ "actions": [{ "addChatItemAction": { "item": {
            "liveChatPlaceholderItemRenderer": { "message": { "simpleText": "Slow mode" } }
        }}}] });

        // Act
        let accepted = parse_send_confirmation("AbCdEf12345", &acknowledgement);
        let rejected = parse_send_confirmation("AbCdEf12345", &denial);

        // Assert
        assert!(matches!(accepted, Ok(None)));
        assert!(matches!(rejected, Err(YouTubeError::Chat(message)) if message == "Slow mode"));
    }

    #[test]
    fn uses_the_player_owner_and_its_subscribe_endpoint() {
        // Arrange
        let html = r#"<script>ytcfg.set({"INNERTUBE_API_KEY":"test"});</script>
          <script>var ytInitialData = {"a":{"channelId":"UCother1234567","subscribeEndpoint":{"channelIds":["UCother1234567"],"params":"other"}},"b":{"subscribeEndpoint":{"channelIds":["UCowner1234567"],"params":""},"nested":{"subscribeEndpoint":{"channelIds":["UCowner1234567"],"params":"owner"}}},"liveChatRenderer":{"continuations":[{"reloadContinuationData":{"continuation":"test"}}]}};</script>
          <script>var ytInitialPlayerResponse = {"videoDetails":{"channelId":"UCowner1234567"}};</script>"#;

        // Act
        let bootstrap = extract_live_chat_bootstrap(html).expect("valid bootstrap");

        // Assert
        assert_eq!(
            bootstrap.context.channel_id.as_deref(),
            Some("UCowner1234567")
        );
        assert_eq!(bootstrap.context.subscribe_params.as_deref(), Some("owner"));
    }

    #[test]
    fn should_extract_unlocked_youtube_emotes_and_build_rich_segments() {
        // Arrange
        let payload = json!({
            "emojiPickerRenderer": {
                "categories": [{
                    "emojiPickerCategoryRenderer": {
                        "categoryId": "UC123456789012",
                        "emojiIds": ["UC123456789012/chan1"]
                    }
                }],
                "emojis": [
                    {
                        "emojiId": "UC123456789012/chan1",
                        "shortcuts": [":gg:"],
                        "isCustomEmoji": true,
                        "isLocked": false,
                        "image": { "thumbnails": [{ "url": "https://yt3.ggpht.com/gg.png" }] }
                    },
                    {
                        "emojiId": "UC123456789012/locked",
                        "shortcuts": [":locked:"],
                        "isCustomEmoji": true,
                        "isLocked": true,
                        "image": { "thumbnails": [{ "url": "https://yt3.ggpht.com/locked.png" }] }
                    }
                ]
            }
        });

        // Act
        let emotes = extract_youtube_emotes(&payload);
        let mut map = std::collections::HashMap::new();
        for e in &emotes {
            map.insert(e.code.clone(), e.emoji_id.clone());
        }
        let segments = build_rich_message_segments("Salve :gg: chat", &map);

        // Assert
        assert_eq!(emotes.len(), 1);
        assert_eq!(emotes[0].code, ":gg:");
        assert!(emotes[0].is_channel);
        assert_eq!(segments.len(), 3);
        assert_eq!(segments[0], json!({ "text": "Salve " }));
        assert_eq!(segments[1], json!({ "emojiId": "UC123456789012/chan1" }));
        assert_eq!(segments[2], json!({ "text": " chat" }));
    }

    #[test]
    fn should_assign_role_and_deterministic_user_colors() {
        // Arrange & Act & Assert
        assert_eq!(
            resolve_youtube_author_color("owner", &["broadcaster".to_owned()]),
            "#FACC15"
        );
        assert_eq!(
            resolve_youtube_author_color(
                "mod1",
                &["moderator".to_owned(), "subscriber".to_owned()]
            ),
            "#60A5FA"
        );
        assert_eq!(
            resolve_youtube_author_color("member1", &["subscriber".to_owned()]),
            "#4ADE80"
        );
        assert_eq!(resolve_youtube_author_color("Viewer123", &[]), "#959595");
    }

    #[test]
    fn should_detect_subscribers_and_members_only_restrictions() {
        // Arrange
        let sub_only = json!({
            "continuationContents": {
                "liveChatContinuation": {
                    "actionPanel": {
                        "liveChatRestrictedParticipationRenderer": {
                            "message": { "runs": [{ "text": "Subscribers-only mode" }] }
                        }
                    }
                }
            }
        });
        let members_only = json!({
            "continuationContents": {
                "liveChatContinuation": {
                    "actionPanel": {
                        "liveChatRestrictedParticipationRenderer": {
                            "message": { "simpleText": "Members-only mode" }
                        }
                    }
                }
            }
        });
        let unrestricted = json!({
            "continuationContents": {
                "liveChatContinuation": {
                    "actionPanel": {
                        "liveChatMessageInputRenderer": {}
                    }
                }
            }
        });

        // Act
        let r1 = extract_chat_restriction("dQw4w9WgXcQ", &sub_only).unwrap();
        let r2 = extract_chat_restriction("dQw4w9WgXcQ", &members_only).unwrap();
        let r3 = extract_chat_restriction("dQw4w9WgXcQ", &unrestricted).unwrap();

        // Assert
        assert!(r1.restricted);
        assert_eq!(r1.mode.as_deref(), Some("subscribers_only"));
        assert!(r2.restricted);
        assert_eq!(r2.mode.as_deref(), Some("members_only"));
        assert!(!r3.restricted);
    }

    #[test]
    fn should_parse_superchat_ticker_items_and_argb_color() {
        // Arrange
        let payload = json!({
            "continuationContents": {
                "liveChatContinuation": {
                    "actions": [{
                        "addLiveChatTickerItemAction": {
                            "durationSec": "300",
                            "item": {
                                "liveChatTickerPaidMessageItemRenderer": {
                                    "id": "ticker-1",
                                    "amount": { "simpleText": "R$ 50,00" },
                                    "fullDurationSec": 300,
                                    "startBackgroundColor": 4294947584_i64,
                                    "authorPhoto": {
                                        "thumbnails": [{ "url": "https://yt3.ggpht.com/av.jpg" }]
                                    },
                                    "showItemEndpoint": {
                                        "showLiveChatItemEndpoint": {
                                            "renderer": {
                                                "liveChatPaidMessageRenderer": {
                                                    "authorName": { "simpleText": "@apoiador" },
                                                    "message": { "runs": [{ "text": "Manda salve!" }] }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }]
                }
            }
        });

        // Act
        let items = parse_ticker_actions("dQw4w9WgXcQ", &payload);

        // Assert
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].id, "ticker-1");
        assert_eq!(items[0].amount, "R$ 50,00");
        assert_eq!(items[0].duration_sec, 300);
        assert_eq!(items[0].author, "@apoiador");
        assert_eq!(items[0].message, "Manda salve!");
        assert_eq!(items[0].accent_color, "#FFB300");
    }

    #[test]
    fn should_compute_clamped_drip_interval() {
        // Arrange & Act & Assert
        assert_eq!(compute_drip_interval_ms(0, 3000), 0);
        assert_eq!(compute_drip_interval_ms(1, 3000), 0);
        assert_eq!(compute_drip_interval_ms(10, 2000), 200);
        assert_eq!(compute_drip_interval_ms(100, 1000), MIN_DRIP_INTERVAL_MS);
        assert_eq!(compute_drip_interval_ms(2, 5000), MAX_DRIP_INTERVAL_MS);
    }

    #[test]
    fn should_validate_youtube_video_ids_case_sensitively() {
        // Arrange & Act & Assert
        assert!(is_valid_video_id("dQw4w9WgXcQ"));
        assert!(is_valid_video_id("aB_12-34XyZ"));
        assert!(!is_valid_video_id("short"));
        assert!(!is_valid_video_id("toolongvideoid123"));
        assert!(!is_valid_video_id("invalid!@#1"));
    }

    #[test]
    fn should_validate_allowed_emote_domains() {
        // Arrange & Act & Assert
        assert!(is_allowed_emote_url("https://yt3.ggpht.com/abc=w24-h24"));
        assert!(is_allowed_emote_url(
            "https://www.youtube.com/s/gaming/emoji/1.png"
        ));
        assert!(!is_allowed_emote_url(
            "https://evil.example.com/tracker.png"
        ));
        assert!(!is_allowed_emote_url("javascript:alert(1)"));
    }

    #[test]
    fn should_parse_text_superchat_and_membership_actions() {
        // Arrange
        let payload = json!({
            "continuationContents": {
                "liveChatContinuation": {
                    "continuations": [{
                        "timedContinuationData": {
                            "continuation": "next_tok_123",
                            "timeoutMs": 2500
                        }
                    }],
                    "actions": [
                        {
                            "addChatItemAction": {
                                "item": {
                                    "liveChatTextMessageRenderer": {
                                        "id": "msg-1",
                                        "timestampUsec": "1700000000000000",
                                        "authorName": { "simpleText": "@viewer1" },
                                        "authorBadges": [
                                            { "liveChatAuthorBadgeRenderer": { "icon": { "iconType": "MODERATOR" } } },
                                            { "liveChatAuthorBadgeRenderer": { "customThumbnail": { "thumbnails": [] } } }
                                        ],
                                        "message": {
                                            "runs": [
                                                { "text": "Salve " },
                                                {
                                                    "emoji": {
                                                        "emojiId": "UC123/emote1",
                                                        "shortcuts": [":gg:"],
                                                        "isCustomEmoji": true,
                                                        "image": {
                                                            "thumbnails": [{ "url": "https://yt3.ggpht.com/gg.png" }]
                                                        }
                                                    }
                                                }
                                            ]
                                        }
                                    }
                                }
                            }
                        },
                        {
                            "addChatItemAction": {
                                "item": {
                                    "liveChatPaidMessageRenderer": {
                                        "id": "sc-1",
                                        "timestampUsec": "1700000001000000",
                                        "authorName": { "simpleText": "Supporter" },
                                        "purchaseAmountText": { "simpleText": "R$ 20,00" },
                                        "message": { "runs": [{ "text": "Boa live!" }] }
                                    }
                                }
                            }
                        },
                        {
                            "addChatItemAction": {
                                "item": {
                                    "liveChatMembershipItemRenderer": {
                                        "id": "mem-1",
                                        "timestampUsec": "1700000002000000",
                                        "authorName": { "simpleText": "NewMember" },
                                        "headerSubtext": { "simpleText": "Welcome to membership!" }
                                    }
                                }
                            }
                        }
                    ]
                }
            }
        });

        // Act
        let (messages, next_cont, timeout_ms) = parse_chat_actions("dQw4w9WgXcQ", &payload);

        // Assert
        assert_eq!(next_cont.as_deref(), Some("next_tok_123"));
        assert_eq!(timeout_ms, 2500);
        assert_eq!(messages.len(), 3);

        assert_eq!(messages[0].channel, "dQw4w9WgXcQ");
        assert_eq!(messages[0].username, "viewer1");
        assert_eq!(messages[0].badges, vec!["moderator", "subscriber"]);
        assert_eq!(messages[0].message, "Salve :gg:");
        assert_eq!(messages[0].runs.len(), 2);

        assert_eq!(messages[1].youtube_meta.as_ref().unwrap().kind, "superchat");
        assert_eq!(
            messages[1].youtube_meta.as_ref().unwrap().amount.as_deref(),
            Some("R$ 20,00")
        );

        assert_eq!(
            messages[2].youtube_meta.as_ref().unwrap().kind,
            "membership"
        );
        assert_eq!(
            messages[2].youtube_meta.as_ref().unwrap().header.as_deref(),
            Some("Welcome to membership!")
        );
    }
}
