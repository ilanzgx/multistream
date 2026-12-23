# Twitch Authentication & Native Chat Architecture

This document covers how Multistream authenticates with Twitch, connects to Twitch chat over IRC-over-WebSocket, sends messages with optimistic UI, and uses the Twitch APIs for followed channels and the experimental native HLS player.

> [!IMPORTANT]
> This document reflects the code as of 2026-12-14. The source of truth is [`src/twitch/`](../apps/desktop/src-tauri/src/twitch/) and its wiring in [`lib.rs`](../apps/desktop/src-tauri/src/lib.rs). If the code and this document disagree, the code wins.

---

## 1. Scope & Design Constraints

- **Auth:** OAuth 2.0 **Device Authorization Grant** (public client, no client secret, no local callback server, no deep link).
- **Chat:** Standard Twitch IRC over WebSocket (`wss://irc-ws.chat.twitch.tv:443`) with tags and commands capabilities. One connection serves every subscribed channel.
- **APIs:** Helix (`api.twitch.tv/helix`) for followed live channels and avatars; the public web GQL (`gql.twitch.tv`) and Usher (`usher.ttvnw.net`) for the native HLS player.
- **Local only:** All traffic goes straight from the Rust backend to Twitch. Every HTTP client is built with `.use_rustls_tls()`.
- **Build-time secret:** `TWITCH_CLIENT_ID` is injected with `option_env!` at compile time ([oauth.rs](../apps/desktop/src-tauri/src/twitch/oauth.rs#L7-L9)). If it is missing, login and refresh fail with `OAuth("TWITCH_CLIENT_ID is missing at compile time.")`.

## 2. Module Map

### Backend

| File | Responsibility | Key items |
| :--- | :--- | :--- |
| [mod.rs](../apps/desktop/src-tauri/src/twitch/mod.rs) | Module declarations | — |
| [oauth.rs](../apps/desktop/src-tauri/src/twitch/oauth.rs) | Device flow, token polling, refresh, disk persistence | `start_device_flow`, `poll_device_token`, `refresh_token`, `store_auth`, `load_auth`, `clear_auth`, `should_continue_polling` |
| [commands.rs](../apps/desktop/src-tauri/src/twitch/commands.rs) | IPC commands, token validation/refresh helpers, Helix and HLS | 10 `#[tauri::command]`s, `try_refresh_if_needed`, `force_refresh_token`, `revoke_auth_and_notify`, `init_stored_auth` |
| [irc.rs](../apps/desktop/src-tauri/src/twitch/irc.rs) | IRC connection loop, parsing, joins, heartbeat, outbound sends, NOTICE rollback | `run_irc_loop`, `connect_irc`, `parse_privmsg`, `build_privmsg_line`, `update_subscriptions`, `backoff_delay` |
| [state.rs](../apps/desktop/src-tauri/src/twitch/state.rs) | Managed state and serialized models | `TwitchState`, `TwitchAuthInfo`, `UnifiedChatMessage`, `ReplyInfo`, `ConnectionState`, `AuthState`, `OutboundIrcMessage`, `MAX_MESSAGES` |
| [error.rs](../apps/desktop/src-tauri/src/twitch/error.rs) | Error enum | `TwitchError` |

### Frontend

| File | Uses |
| :--- | :--- |
| `composables/useTwitchAuth.ts` | `twitch_login`, `twitch_cancel_login`, `twitch_logout`, `twitch_get_auth_state`; listens to `twitch-auth-changed`, `twitch-auth-error`; persists the `twitch-authenticated` storage flag |
| `composables/useUnifiedChat.ts` | `twitch_set_channels`, `twitch_get_messages`, `twitch_get_connection_state`, `twitch_send_message` (with `localMessageId`); listens to `unified-chat-message`, `twitch-connection-state`, `twitch-auth-expired`, `twitch-chat-error` |
| `components/chat/TwitchNativeChat.vue` | Restores the draft on `twitch-chat-error` |
| `components/dialogs/TwitchAuthDialog.vue` | Device code UI, `twitch-auth-error` |
| `composables/useFollowedChannels.ts` | `twitch_get_followed_streams` |
| `components/stream/TwitchNativePlayer.vue` | `twitch_get_hls_url` |

## 3. End-to-End Flow

```mermaid
sequenceDiagram
    participant FE as Vue Frontend
    participant RS as Rust (twitch/)
    participant ID as id.twitch.tv
    participant IRC as irc-ws.chat.twitch.tv

    FE->>RS: invoke("twitch_login")
    RS->>ID: POST /oauth2/device
    ID-->>RS: device_code, user_code, verification_uri, interval, expires_in
    RS-->>FE: DeviceFlowResponse
    loop every interval seconds until expires_in
        RS->>ID: POST /oauth2/token (device_code grant)
    end
    RS->>ID: GET /oauth2/validate
    RS-->>FE: emit twitch-auth-changed

    FE->>RS: invoke("twitch_set_channels", channels)
    RS->>ID: GET /oauth2/validate (refresh on 401)
    RS->>IRC: PASS / NICK / CAP REQ, then JOIN every 350 ms
    IRC-->>RS: PRIVMSG
    RS-->>FE: emit unified-chat-message

    FE->>RS: invoke("twitch_send_message", channel, text, localMessageId)
    RS->>IRC: PRIVMSG #channel :text
    IRC-->>RS: NOTICE msg-id=msg_* (rejection only)
    RS-->>FE: emit twitch-chat-error (localMessageId)
```

## 4. State & Persistence

### `TwitchState` ([state.rs](../apps/desktop/src-tauri/src/twitch/state.rs#L76-L100))

All fields use `tokio::sync::Mutex`.

| Field | Type | Purpose |
| :--- | :--- | :--- |
| `auth` | `Option<TwitchAuthInfo>` | Current credentials |
| `messages` | `VecDeque<UnifiedChatMessage>` | Ring buffer, capped at `MAX_MESSAGES = 1_000` (oldest popped) |
| `subscriptions` | `SubscriptionSet { grid_channels: HashSet<String> }` | Desired channels |
| `connection_state` | `ConnectionState` | Last emitted state |
| `irc_shutdown_tx` | `Option<oneshot::Sender<()>>` | Stops the current IRC loop |
| `auth_abort_tx` | `Option<oneshot::Sender<()>>` | Stops device-code polling |
| `irc_outbound_tx` | `Option<mpsc::Sender<OutboundIrcMessage>>` | Outbound queue (capacity 32) |
| `auth_refresh_lock` | `()` | Serializes refreshes |

### Disk

- **Path:** `dirs::config_dir()/multistream/twitch_auth.json` in release, `twitch_auth_dev.json` in debug builds ([oauth.rs](../apps/desktop/src-tauri/src/twitch/oauth.rs#L203-L215)). On Windows this is `%APPDATA%\multistream\`.
- **Format:** plain JSON of `TwitchAuthInfo` `{ access_token, refresh_token, username, user_id }`. The constant is named `STRONGHOLD_KEY`, but no Stronghold or encryption is used.
- **Atomic write:** writes `<name>.tmp`, then `rename`. No file permission hardening.
- **Load:** read and deserialize. Any error returns `None` silently.
- **Clear:** `remove_file`. Errors are ignored.

## 5. Authentication

### 5.1 Login flow (`twitch_login`)

1. Build a rustls client with a 10 s timeout.
2. `POST https://id.twitch.tv/oauth2/device` with form `client_id`, `scopes=chat:read chat:edit user:read:follows`.
3. Cancel any previous polling task through `auth_abort_tx`, then store a new abort sender.
4. Spawn the polling task and **return `DeviceFlowResponse`** `{ device_code, expires_in, interval, user_code, verification_uri }` to the frontend, which shows the code.
5. The task ticks every `interval` seconds:
   - If elapsed time exceeds `expires_in`, it emits `twitch-auth-error` with `"Expired"`.
   - `POST https://id.twitch.tv/oauth2/token` with `client_id`, `scopes`, `device_code`, `grant_type=urn:ietf:params:oauth:grant-type:device_code`.
   - HTTP 400 whose body contains `authorization_pending`, `authorization pending`, `slow_down` or `slow down` (case-insensitive) means "keep polling". `slow_down` does not increase the interval.
   - Other errors emit `twitch-auth-error` with the error string and stop polling.
   - On success, `GET /oauth2/validate` with the bearer token returns `login` and `user_id`, then: `store_auth` (errors ignored), set `state.auth`, emit `twitch-auth-changed { authenticated: true, username }`.
   - The abort signal is honored both between ticks and during an in-flight request.

```mermaid
sequenceDiagram
    participant FE as Frontend
    participant RS as twitch_login task
    participant ID as id.twitch.tv
    FE->>RS: twitch_login
    RS->>ID: POST /oauth2/device
    RS-->>FE: DeviceFlowResponse (user_code, verification_uri)
    loop interval
        RS->>ID: POST /oauth2/token
        alt pending or slow_down (400)
            ID-->>RS: keep polling
        else token
            ID-->>RS: access_token, refresh_token
            RS->>ID: GET /oauth2/validate
            RS-->>FE: twitch-auth-changed
        end
    end
    FE->>RS: twitch_cancel_login (optional abort)
```

### 5.2 Token storage

See [§4](#4-state--persistence). A missing `refresh_token` in the device response is stored as an empty string.

### 5.3 Startup restore ([lib.rs](../apps/desktop/src-tauri/src/lib.rs#L243-L271))

`init_stored_auth` loads the file and places it in `state.auth` synchronously, so the user appears logged in at once. A background task calls `try_refresh_if_needed`. Only `TokenRefreshFailed` revokes the session; network and transient errors keep credentials.

### 5.4 Validation and refresh

`try_refresh_if_needed` ([commands.rs](../apps/desktop/src-tauri/src/twitch/commands.rs#L339-L386)) calls `GET /oauth2/validate`:

| Validate result | Behavior |
| :--- | :--- |
| 2xx | Use the current token |
| 401 | Acquire `auth_refresh_lock`. If `state.auth` already holds a different access token, another caller refreshed, so reuse it. Otherwise call `refresh_token`, store it and update the state |
| Other status (429, 5xx) | `OAuth("Validation failed with status: …")`. No refresh, no revocation |
| Transport error | `Http(e)` |

`refresh_token` posts `grant_type=refresh_token`. HTTP **400 or 401 → `TokenRefreshFailed`**, other failures → `OAuth`. A successful refresh is re-validated to get `login` and `user_id`. If Twitch omits a new refresh token, the old one is kept.

`force_refresh_token` refreshes unconditionally under the same lock. The IRC loop uses it for proactive renewal.

Validation runs on: startup, every `twitch_set_channels`, every `twitch_get_followed_streams`, every IRC (re)connect attempt, and after an IRC auth NOTICE.

**Proactive renewal:** each IRC connection arms a timer of `TOKEN_PROACTIVE_REFRESH_SECS` (3 h 30 m). When it fires, the socket closes with `ProactiveRefresh`, the loop calls `force_refresh_token` and reconnects.

### 5.5 Logout & revocation

`twitch_logout`: aborts login polling, signals IRC shutdown, calls `revoke_auth_and_notify`, sets `Disconnected`, clears the message buffer. The token is **not** revoked on Twitch's side (no `/oauth2/revoke` call).

`revoke_auth_and_notify` clears `state.auth`, deletes the file, emits `twitch-auth-expired` (unit payload) and `twitch-auth-changed { authenticated: false, username: null }`.

### 5.6 Failure modes

| Condition | Behavior |
| :--- | :--- |
| Device code expires | `twitch-auth-error` `"Expired"` |
| User cancels | `twitch_cancel_login` stops polling silently |
| Refresh returns 400/401 | Session revoked (`twitch-auth-expired` + `twitch-auth-changed`) |
| Validate returns 429/5xx or network error | Error returned; credentials kept |
| IRC `NOTICE` auth failure | Loop tries a refresh, then reconnects; revokes only on `TokenRefreshFailed` |
| Helix 401 twice in one call | Session revoked |

## 6. Native Chat — Reading

### Subscription sync

`twitch_set_channels(channels)` lowercases names into a `HashSet`. Without auth it returns `Ok(())` and does nothing. Otherwise it validates the token (revoking on `TokenRefreshFailed`) and calls `update_subscriptions` ([irc.rs](../apps/desktop/src-tauri/src/twitch/irc.rs#L661-L698)):

1. Store the set in `subscriptions.grid_channels`.
2. Send shutdown to the existing loop, if any.
3. Empty set: emit `Disconnected` and stop.
4. Otherwise create a new shutdown oneshot and a new `mpsc::channel(32)` outbound queue, and spawn `run_irc_loop` with the full channel set.

There is no incremental JOIN/PART. **Every change tears down the connection and opens a new one** that rejoins every channel.

### Connection

`connect_irc` ([irc.rs](../apps/desktop/src-tauri/src/twitch/irc.rs#L369-L649)):

1. `connect_async(IRC_URL)` with a 10 s timeout.
2. Send `PASS oauth:<token>`, `NICK <username>`, `CAP REQ :twitch.tv/tags twitch.tv/commands`.
3. Emit `connected` immediately after these writes. It does not wait for the `001` welcome.
4. JOINs are paced by a 350 ms ticker. After every 20 JOINs the loop pauses for 10 s.

The `tokio::select!` loop handles, per WebSocket text frame (split into lines):

| Input | Handling |
| :--- | :--- |
| `PING …` | Reply with the same line with `PING` replaced by `PONG` |
| Line containing `NOTICE` | `msg-id=msg_bad_auth` or text `Login authentication failed` → `Err(OAuth("IRC auth failed"))`. Lines with `msg-id=msg_` or without tags → treated as a send rejection (see [§7](#7-native-chat--sending)) |
| Line containing `PRIVMSG` | `parse_privmsg`, push to buffer, emit `unified-chat-message` |
| WS `Ping` | Reply `Pong` |
| WS `Close` / stream end / read error | `Err(WebSocket)` → reconnect |
| Shutdown signal | Send `Close`, return `Ok(())` |
| Proactive deadline | Send `Close`, `Err(ProactiveRefresh)` |
| Heartbeat (every 60 s) | If nothing was read for more than 360 s → `Err(WebSocket)` |
| Outbound message | Write `PRIVMSG` and track it as pending |

Other IRC commands (USERNOTICE, CLEARCHAT, CLEARMSG, ROOMSTATE, USERSTATE) are ignored.

### Parsing (`parse_privmsg`)

Requires a tagged line (`@tags :prefix PRIVMSG #chan :text`).

| Field | Source |
| :--- | :--- |
| `id` | `id` tag; fallback `"{channel}-{username}-{timestamp_ms}"` |
| `channel` | Target without `#` |
| `username` | Prefix before `!` |
| `display_name` | `display-name` tag, fallback `username` |
| `message` | Trailing text, trailing CR/LF trimmed |
| `timestamp_ms` | **Local receive time** (`tmi-sent-ts` is not used) |
| `color` | `color` tag if non-empty |
| `badges` | `badges` tag split by `,` (raw `name/version` strings) |
| `emotes` | Raw `emotes` tag string (frontend parses ranges) |
| `reply` | From `reply-parent-msg-id`, `reply-parent-user-login`, `reply-parent-display-name`, `reply-parent-msg-body` (escaped values unescaped: `\s`, `\:`, `\r`, `\n`) |
| `custom_reward_id` | `custom-reward-id` tag |
| `msg_id` | `msg-id` tag (e.g. `highlighted-message`) |

Other tag values (including `display-name`) are not unescaped. There is no deduplication in the backend.

### Reconnection

```mermaid
stateDiagram-v2
    [*] --> Disconnected
    Disconnected --> ValidateToken: loop iteration
    ValidateToken --> Disconnected: no auth or TokenRefreshFailed (exit)
    ValidateToken --> Backoff: transient validate error
    ValidateToken --> Connected: socket + PASS/NICK/CAP
    Connected --> Backoff: socket error, close, heartbeat timeout
    Connected --> RefreshThenBackoff: ProactiveRefresh or IRC auth NOTICE
    RefreshThenBackoff --> Disconnected: TokenRefreshFailed (exit)
    RefreshThenBackoff --> Backoff: refreshed or transient error
    Backoff --> Reconnecting: delay elapsed
    Reconnecting --> ValidateToken
    Connected --> [*]: shutdown
    Backoff --> [*]: shutdown
```

`backoff_delay(attempt)`: `0` for attempt 0, otherwise `min(2^min(attempt,6) s, 60 s) + random 0–399 ms`. The first retry is about 2 s. If a connection lasted more than 60 s, `attempt` resets to 0, so the next reconnect is immediate. The emitted state is `disconnected` on attempt 0 and `reconnecting` after that.

## 7. Native Chat — Sending

`twitch_send_message(channel, text, reply_parent_msg_id?, local_message_id?)` ([commands.rs](../apps/desktop/src-tauri/src/twitch/commands.rs#L219-L300)). The frontend passes camelCase (`replyParentMsgId`, `localMessageId`).

1. If present, `reply_parent_msg_id` must be 1–128 chars of `[A-Za-z0-9_-]` and must not start with `local-`. Otherwise `Internal("Invalid reply target")`.
2. If there is no outbound sender: `WebSocket("Not connected to IRC")`.
3. `reserve()` a slot in the queue (waits if 32 messages are queued).
4. ID = `local_message_id` or a new `local-<uuid v4>`. It must match `local-<valid UUID>`. Otherwise `Internal("Invalid local message ID")`.
5. Build a local `UnifiedChatMessage` (username from auth, no color/badges/emotes, reply context taken from the buffer if the parent is present) and push it into the buffer.
6. **Only when the caller did not supply `local_message_id`** does the backend emit `unified-chat-message` for this local echo. The frontend supplies its own optimistic ID, so it renders the message itself.
7. Queue the `OutboundIrcMessage`. The IRC loop writes `PRIVMSG #chan :text`, or `@reply-parent-msg-id=<id> PRIVMSG #chan :text` for replies.

The command does not check auth explicitly. It depends on an active IRC loop, which requires auth.

**Rejection and rollback.** After a successful write the loop records `PendingSend { channel, id, sent_at }`. When a matching NOTICE arrives, `take_rejected_send` drops entries older than `PENDING_SEND_TIMEOUT` (8 s) and takes the **most recent** pending send for that channel (case-insensitive). `reject_local_send` removes it from the buffer and emits `twitch-chat-error { channel, message, localMessageId? }`. A failed socket write emits the same event right away. In the frontend, `useUnifiedChat` removes the optimistic row and `TwitchNativeChat.vue` restores the draft.

Twitch's own echo of the user's message is not received: Twitch IRC does not echo your own PRIVMSG, so the optimistic row stays as the final row. There is no local rate limiter.

## 8. Additional Features

### Followed live channels (`twitch_get_followed_streams`)

- Requires auth; validates/refreshes first.
- Pages through `GET https://api.twitch.tv/helix/streams/followed?user_id={id}&first=100[&after=cursor]` with `Authorization: Bearer` and `Client-Id`.
- On a 401 during paging: refresh once and retry. A second 401 revokes the session (`TokenRefreshFailed`).
- Avatars come from `GET https://api.twitch.tv/helix/users?id=…` in chunks of 100. Avatar failures are ignored.
- Maps to `FollowedChannel { id: user_login, platform: "twitch", display_name, avatar_url, is_live: true, viewer_count, game, thumbnail_url (320x180), title }`.
- Sorted by viewers descending, then by display name (case-insensitive).

### Native HLS URL (`twitch_get_hls_url`)

Used by the experimental native player.

1. Lowercase the channel; it must match `[a-z0-9_]`.
2. `POST https://gql.twitch.tv/gql` `PlaybackAccessToken` (`playerType: "site"`, platform `web`, backend `mediaplayer`) with the public web `Client-ID: kimne78kx3ncx6brgo4mv6wki5h1ko`, a random `Client-Session-Id`, and a Chrome 131 user agent. **No user auth is sent.**
3. `GET https://usher.ttvnw.net/api/channel/hls/{channel}.m3u8?client_id=…&token=…&sig=…&allow_source=true&allow_audio_only=true&fast_bread=true&p={rand}`.
4. 404 → "offline". The master playlist is returned as a `data:application/x-mpegurl;base64,…` URI.

## 9. IPC Command Reference

All are registered in [lib.rs](../apps/desktop/src-tauri/src/lib.rs#L186-L202). App commands are not listed in `capabilities/default.json` (Tauri allows app-defined commands by default). That file scopes the HTTP plugin to `https://api.twitch.tv/**`, `https://gql.twitch.tv/**` and `https://id.twitch.tv/**` for frontend fetches.

| Command | Args | Returns | Notes |
| :--- | :--- | :--- | :--- |
| `twitch_login` | — | `DeviceFlowResponse` | Starts background polling |
| `twitch_cancel_login` | — | `()` | Aborts polling |
| `twitch_logout` | — | `()` | Local logout only |
| `twitch_get_auth_state` | — | `AuthState` | |
| `twitch_set_channels` | `channels: string[]` | `()` | No-op without auth; full reconnect |
| `twitch_get_messages` | — | `UnifiedChatMessage[]` | Up to 1,000 |
| `twitch_get_connection_state` | — | `ConnectionStateEvent` | |
| `twitch_send_message` | `channel: string, text: string, replyParentMsgId?: string, localMessageId?: string` | `()` | See [§7](#7-native-chat--sending) |
| `twitch_get_followed_streams` | — | `FollowedChannel[]` | Helix |
| `twitch_get_hls_url` | `channel: string` | `string` (data URI) | Anonymous GQL + Usher |

## 10. Event Reference

| Event | Payload | Emitted when | Consumed by |
| :--- | :--- | :--- | :--- |
| `twitch-auth-changed` | `{ authenticated: bool, username: string \| null }` | Login success, revocation, logout | `useTwitchAuth.ts` |
| `twitch-auth-error` | `string` (`"Expired"` or error text) | Device flow expired or failed | `useTwitchAuth.ts`, `TwitchAuthDialog.vue` |
| `twitch-auth-expired` | `null` | Every `revoke_auth_and_notify` (including manual logout) | `useUnifiedChat.ts` |
| `twitch-connection-state` | `{ state: "connected" \| "reconnecting" \| "disconnected" }` | Every loop transition | `useUnifiedChat.ts` |
| `unified-chat-message` | `UnifiedChatMessage` | Incoming PRIVMSG; local echo when no `localMessageId` | `useUnifiedChat.ts` |
| `twitch-chat-error` | `{ channel, message, localMessageId? }` | NOTICE rejection within 8 s, or socket write failure | `useUnifiedChat.ts`, `TwitchNativeChat.vue` |

> [!NOTE]
> The event name `unified-chat-message` is Twitch-only despite the name. Kick and YouTube use `kick-chat-message` and `youtube-chat-message`.

## 11. Data Models

Field names serialize in **snake_case** (no `rename_all`), except `twitch-chat-error`, which is camelCase.

```text
UnifiedChatMessage { id, channel, username, display_name, message, timestamp_ms,
                     color?, badges: string[], emotes?, reply?: ReplyInfo,
                     custom_reward_id?, msg_id? }   // reply/custom_reward_id/msg_id omitted when None
ReplyInfo          { parent_msg_id, parent_username, parent_display_name, parent_message }
AuthState          { authenticated, username? }
ConnectionStateEvent { state: "connected" | "reconnecting" | "disconnected" }
DeviceFlowResponse { device_code, expires_in, interval, user_code, verification_uri }
TwitchAuthInfo     { access_token, refresh_token, username, user_id }   // disk only
```

`FollowedChannel` lives in `crate::models`.

## 12. Error Model

`TwitchError` ([error.rs](../apps/desktop/src-tauri/src/twitch/error.rs)) serializes as its `Display` string, so the frontend receives a plain string.

| Variant | Display |
| :--- | :--- |
| `Http(reqwest::Error)` | `HTTP error: …` |
| `WebSocket(String)` | `WebSocket error: …` |
| `OAuth(String)` | `OAuth error: …` (also used for Helix/GQL/Usher failures) |
| `Storage(String)` | `Token storage error: …` |
| `TokenRefreshFailed` | `Token refresh failed` |
| `Api(String)` | `API error: …` |
| `ProactiveRefresh` | `Proactive token refresh required` (internal only) |
| `Internal(String)` | `Internal error: …` |

## 13. External Endpoints

| Method | URL | Auth | Purpose |
| :--- | :--- | :--- | :--- |
| POST | `https://id.twitch.tv/oauth2/device` | client_id | Start device flow |
| POST | `https://id.twitch.tv/oauth2/token` | client_id | Poll device code / refresh |
| GET | `https://id.twitch.tv/oauth2/validate` | Bearer | Validate, get login/user_id |
| WSS | `wss://irc-ws.chat.twitch.tv:443` | `PASS oauth:` | Chat |
| GET | `https://api.twitch.tv/helix/streams/followed` | Bearer + Client-Id | Followed live |
| GET | `https://api.twitch.tv/helix/users` | Bearer + Client-Id | Avatars |
| POST | `https://gql.twitch.tv/gql` | Public web Client-ID | Playback token |
| GET | `https://usher.ttvnw.net/api/channel/hls/{ch}.m3u8` | token+sig | HLS master playlist |

## 14. Constants, Timeouts & Limits

| Name | Value | Where |
| :--- | :--- | :--- |
| `SCOPES` | `chat:read chat:edit user:read:follows` | oauth.rs |
| `IRC_URL` | `wss://irc-ws.chat.twitch.tv:443` | irc.rs |
| `JOIN_DELAY_MS` | 350 ms; 10 s pause every 20 JOINs | irc.rs |
| `HEARTBEAT_INTERVAL_SECS` / `HEARTBEAT_TIMEOUT_SECS` | 60 s / 360 s | irc.rs |
| `TOKEN_PROACTIVE_REFRESH_SECS` | 12,600 s (3 h 30 m) | irc.rs |
| `PENDING_SEND_TIMEOUT` | 8 s | irc.rs |
| WS connect timeout | 10 s | irc.rs |
| Backoff | 2^n s (n ≤ 6), cap 60 s, + 0–399 ms jitter; reset after 60 s uptime | irc.rs |
| Outbound queue | 32 | irc.rs |
| `MAX_MESSAGES` | 1,000 | state.rs |
| HTTP timeouts | 10 s (login, followed, HLS, IRC loop client); none on `twitch_set_channels` and startup clients | commands.rs, lib.rs |

## 15. Security Considerations

- Tokens are stored in **plain JSON** in the user config dir. There is no encryption and no Unix `0600` mode.
- The access token is written into the IRC `PASS` line; logs do not print it.
- `reply_parent_msg_id` and `local_message_id` are strictly validated, which prevents IRC tag injection through the reply tag. `channel` and `text` are **not** sanitized for CR/LF in `build_privmsg_line`. The frontend controls them, but a newline in `text` would split into a second IRC line.
- `twitch_get_hls_url` restricts the channel to `[a-z0-9_]` before building URLs.
- The public web client ID is hardcoded for GQL. The app's own client ID comes from a build-time env var.

## 16. Testing

88 Rust unit tests in the module: `commands.rs` 25, `irc.rs` 39, `oauth.rs` 7, `state.rs` 17. They cover thumbnail formatting, followed-channel sorting, reply-ID validation, constants, PRIVMSG/tag parsing, reply unescaping, PRIVMSG line building, backoff, pending-send rejection, polling-body classification, and serialization.

- Run `cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml` and `bun run desktop:test:backend` (never plain `cargo test`).
- Frontend specs: `useTwitchAuth.spec.ts`, `useUnifiedChat.spec.ts`, `useFollowedChannels.spec.ts`.

## 17. Gotchas & Maintenance Notes

1. **Channel changes reconnect everything.** `update_subscriptions` always restarts the socket, so the 350 ms and 20-per-10 s JOIN pacing applies again each time.
2. **`connected` is optimistic.** It is emitted before Twitch accepts `PASS`. A bad token then shows up as an auth NOTICE.
3. **Rollback matches by channel, not by message.** Twitch NOTICEs do not carry the message ID, so the newest pending send on that channel within 8 s is rolled back. Two quick sends to the same channel could roll back the wrong one.
4. **Any untagged NOTICE is a rejection.** A non-`msg_` server NOTICE that includes `#channel :text` also triggers a rollback of the latest pending send.
5. **`timestamp_ms` is local time.** It is not Twitch's `tmi-sent-ts`.
6. **`twitch-auth-expired` fires on manual logout too**, because logout goes through `revoke_auth_and_notify`.
7. **Logout is local only.** The token stays valid on Twitch until it expires.
8. **`slow_down` does not change the interval.** Polling continues at the original interval.
9. **The name `STRONGHOLD_KEY` is historical.** It only sets the file name.

## 18. Discrepancies With Previous Docs

From [`src-tauri/README.md` §1](../apps/desktop/src-tauri/README.md):

- It says login "emits `twitch-auth-url`". No such event exists. `twitch_login` **returns** the `DeviceFlowResponse`.
- It lists the `twitch_send_message` params as `channel, message, replyParentMsgId`. The code uses **`text`** and also accepts **`localMessageId`**, which suppresses the backend echo.
- It says "`NOTICE Login authentication failed` → stops the loop, emits `twitch-auth-expired`". In the code the loop **tries a refresh and reconnects**, and revokes only if the refresh returns `TokenRefreshFailed`.
- It omits the `_dev` file suffix in debug builds, the 3 h 30 m proactive reconnect, the 20-JOIN / 10 s batching, the 8 s pending-send window, and the backoff reset after 60 s of uptime.
- "Exponential backoff 0s → ~2s → ~4s → … → ~60s" is accurate, but the first retry after a long-lived connection is immediate (0 s).

From AGENTS.md: "If the Rust IRC client receives a `NOTICE`… emits `twitch-chat-error`… restores the user's input text". This matches, with the caveat that matching is per channel (see [§17](#17-gotchas--maintenance-notes)).
