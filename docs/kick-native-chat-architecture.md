# Kick Authentication & Native Chat Architecture

This document covers how Multistream authenticates with Kick (OAuth 2.1 Authorization Code + PKCE through a website gateway and deep link), reads Kick chat over Kick's public Pusher WebSocket, sends messages through the Kick Public API, and heals rotated Pusher credentials.

> [!IMPORTANT]
> This document reflects the code as of 2026-12-14. The source of truth is [`src/kick/`](../apps/desktop/src-tauri/src/kick/) and its wiring in [`lib.rs`](../apps/desktop/src-tauri/src/lib.rs). If the code and this document disagree, the code wins. The self-healing deep dive lives in [kick-credentials-self-healing.md](kick-credentials-self-healing.md). Read it together with [§18](#18-discrepancies-with-previous-docs).

---

## 1. Scope & Design Constraints

- **Auth:** OAuth Authorization Code with **PKCE (S256)** and a `state` parameter against `id.kick.com`. Kick requires a **client secret**, so `KICK_CLIENT_ID` and `KICK_CLIENT_SECRET` are compiled in through `option_env!` ([oauth.rs](../apps/desktop/src-tauri/src/kick/oauth.rs#L86-L93)).
- **Redirect:** Kick redirects to the Multistream website (`https://usemultistream.vercel.app/en/` or `/pt-br/`). The site forwards to the `multistream://kick-callback?code=…&state=…` deep link, which the desktop app catches. There is no local HTTP callback server.
- **Chat read:** anonymous Pusher WebSocket (`wss://ws-{cluster}.pusher.com/app/{key}`). It needs **no user auth**, so chat works while logged out.
- **Chat send:** `POST https://api.kick.com/public/v1/chat` with the user's bearer token (scope `chat:write`).
- **Cloudflare:** Kick sits behind Cloudflare. Backend clients use `rustls` and a desktop Chrome user agent. Pusher-key discovery hits `web.kick.com` from Rust for the same reason.
- **Frontend-side lookups:** the slug → `chatroom.id` / `user_id` lookup (`https://kick.com/api/v1/channels/{slug}`) runs in the **frontend** through the Tauri HTTP plugin (`useKickChat.ts`, `KickNativeChat.vue`), not in this Rust module.

## 2. Module Map

### Backend

| File | Responsibility | Key items |
| :--- | :--- | :--- |
| [mod.rs](../apps/desktop/src-tauri/src/kick/mod.rs) | Module declarations | — |
| [oauth.rs](../apps/desktop/src-tauri/src/kick/oauth.rs) | PKCE flow, token exchange, refresh, auth file | `generate_pkce`, `start_pkce_flow`, `refresh_token`, `redirect_uri_for_locale`, `store_auth`, `load_auth`, `clear_auth`, `extract_username` |
| [commands.rs](../apps/desktop/src-tauri/src/kick/commands.rs) | IPC commands, send with refresh-retry | 7 commands, `init_stored_auth`, `refresh_kick_token_locked`, `is_valid_kick_reply_id`, `is_retryable_auth_error`, `is_auth_valid` |
| [api.rs](../apps/desktop/src-tauri/src/kick/api.rs) | Public chat API and realtime negotiation | `send_message`, `map_api_status`, `fetch_realtime_pusher_config`, `parse_realtime_pusher_response` |
| [pusher.rs](../apps/desktop/src-tauri/src/kick/pusher.rs) | Pusher connection loop, handshake, parsing, key healing, config file | `update_kick_subscriptions`, `run_pusher_loop`, `connect_pusher`, `check_handshake_message`, `heal_pusher_config`, `parse_chat_message`, `parse_kick_reply`, `load_pusher_config`, `store_pusher_config` |
| [state.rs](../apps/desktop/src-tauri/src/kick/state.rs) | Managed state, models, heal backoff | `KickState`, `KickAuthInfo`, `KickAuthState`, `KickPusherConfig`, `PusherHealBackoff`, `heal_backoff_duration` |
| [error.rs](../apps/desktop/src-tauri/src/kick/error.rs) | Error enum | `KickError` |

### Frontend

| File | Uses |
| :--- | :--- |
| `composables/useKickAuth.ts` | `kick_login`, `kick_cancel_login`, `kick_logout`, `kick_get_auth_state`; listens to `kick-auth-url`, `kick-auth-changed`, `kick-auth-error` |
| `composables/useDeepLink.ts` | On `multistream://kick-callback`, calls `kick_handle_callback({ code, oauthState })` |
| `composables/useKickChat.ts` | Resolves `chatroom.id` and `user_id` through `https://kick.com/api/v1/channels/{slug}`, calls `kick_set_channels([[slug, chatroomId], …])`, listens to `kick-chat-message`, `kick-connection-state` |
| `components/chat/KickNativeChat.vue` | Optimistic send, `kick_send_message`, listens to `kick-chat-error` (never emitted, see [§17](#17-gotchas--maintenance-notes)) |
| `components/dialogs/KickAuthDialog.vue` | Login UI, `kick-auth-error` |
| `composables/useUnifiedChat.ts` | Merges `kick-chat-message`; also calls `kick_send_message` |
| `scripts/check-kick-keys.ts` (`bun run kick:check [--fix]`) | Dev CLI that audits the compiled Pusher defaults against Kick's realtime API |

## 3. End-to-End Flow

```mermaid
sequenceDiagram
    participant FE as Vue Frontend
    participant RS as Rust (kick/)
    participant ID as id.kick.com
    participant WEB as usemultistream.vercel.app
    participant API as api.kick.com
    participant PS as Pusher (ws-cluster.pusher.com)

    FE->>RS: invoke("kick_login", locale)
    RS-->>FE: emit kick-auth-url (authorize URL)
    FE->>ID: open browser
    ID->>WEB: redirect ?code&state
    WEB->>FE: multistream://kick-callback?code&state
    FE->>RS: invoke("kick_handle_callback", code, oauthState)
    RS->>ID: POST /oauth/token (code + verifier + secret)
    RS->>API: GET /public/v1/users
    RS-->>FE: emit kick-auth-changed; kick_login resolves

    FE->>FE: GET kick.com/api/v1/channels/slug (chatroom.id, user_id)
    FE->>RS: invoke("kick_set_channels", [[slug, chatroomId]])
    RS->>PS: connect, wait pusher:connection_established
    RS->>PS: pusher:subscribe chatrooms.ID.v2 (150 ms apart)
    PS-->>RS: App\Events\ChatMessageEvent
    RS-->>FE: emit kick-chat-message

    FE->>RS: invoke("kick_send_message", broadcasterUserId, message)
    RS->>API: POST /public/v1/chat (refresh + retry once on 401/403)
```

## 4. State & Persistence

### `KickState` ([state.rs](../apps/desktop/src-tauri/src/kick/state.rs#L84-L106))

All fields use `tokio::sync::Mutex`.

| Field | Type | Purpose |
| :--- | :--- | :--- |
| `auth` | `Option<KickAuthInfo>` | Current credentials |
| `auth_refresh_lock` | `()` | Serializes refreshes |
| `pusher_shutdown_tx` | `Option<oneshot::Sender<()>>` | Stops the current Pusher loop |
| `pusher_config` | `KickPusherConfig { app_key, cluster }` | Active Pusher credentials, loaded from disk at construction |
| `pusher_heal_lock` | `()` | One heal at a time |
| `pusher_heal_backoff` | `PusherHealBackoff { failures, next_retry_at }` | Cooldown for realtime discovery |
| `oauth_callback_tx` | `Option<oneshot::Sender<Result<(code, state), String>>>` | Hands the callback to the waiting `kick_login` |

Unlike Twitch, there is **no message buffer** in the backend. Messages only exist as emitted events.

### Disk files (`dirs::config_dir()/multistream/`)

| File (release / debug) | Content | Write |
| :--- | :--- | :--- |
| `kick_auth.json` / `kick_auth_dev.json` | `KickAuthInfo { access_token, refresh_token, username, has_chat_write }` | Direct `fs::write` (**not atomic**) |
| `kick_pusher_config.json` / `kick_pusher_config_dev.json` | `KickPusherConfig { app_key, cluster }` | Direct `fs::write` (**not atomic**). Removed when the config equals the compiled default |

If `config_dir()` is unavailable, both fall back to `./multistream/`. Directory creation errors are ignored. Files are plain JSON without permission hardening.

## 5. Authentication

### 5.1 Login flow

`kick_login(locale?)` ([commands.rs](../apps/desktop/src-tauri/src/kick/commands.rs#L9-L55)):

1. Build a rustls client (Chrome 125 user agent, 30 s timeout).
2. If `oauth_callback_tx` is already set: `OAuth("An authentication is already in progress.")`. Otherwise store a new oneshot sender.
3. `start_pkce_flow` ([oauth.rs](../apps/desktop/src-tauri/src/kick/oauth.rs#L80-L155)):
   - Fail if the client ID or secret is empty.
   - `verifier` = base64url (no pad) of 32 random bytes (43 chars). `challenge` = base64url(SHA-256(verifier)).
   - `state` = base64url of 16 random bytes.
   - `redirect_uri`: `pt` or `pt-br` → `https://usemultistream.vercel.app/pt-br/`; any other locale → `/en/`. The default locale is `"en"`.
   - Emit `kick-auth-url` with `https://id.kick.com/oauth/authorize?response_type=code&client_id=…&redirect_uri=…&scope=user:read+chat:write&code_challenge=…&code_challenge_method=S256&state=…`. `redirect_uri` is not URL-encoded.
   - Wait up to **300 s** for the callback. Timeout → `OAuth("Authentication timeout (5 minutes).")`. Dropped sender → `"Login cancelled by user"`. An `Err(String)` payload (from cancel) → `OAuth(that string)`.
   - Compare the returned `state` with the generated one. Mismatch → `OAuth("Invalid state parameter (CSRF protection failed)")`.
   - `POST https://id.kick.com/oauth/token` with form `grant_type=authorization_code, client_id, client_secret, redirect_uri, code, code_verifier`. Non-2xx → `Http`.
   - `GET https://api.kick.com/public/v1/users` with the bearer token. `username = data[0].name`, or `"Unknown"`.
   - Return `KickAuthInfo { …, has_chat_write: true }`.
4. Clear `oauth_callback_tx` whatever the result.
5. On success: `store_auth` (errors propagate), set state, emit `kick-auth-changed { authenticated: true, username }`. The command resolves with `()`.

`kick_handle_callback(code, oauth_state)` sends `(code, state)` into the waiting oneshot. If nothing is waiting, it emits `kick-auth-error` with `"OAuth callback arrived after timeout"`. It always returns `Ok(())`. State validation happens inside `start_pkce_flow`, not here.

`kick_cancel_login` takes the sender and sends `Err("Login cancelled by user")`.

```mermaid
sequenceDiagram
    participant FE as Frontend
    participant L as kick_login (awaiting)
    participant CB as kick_handle_callback
    participant ID as id.kick.com
    FE->>L: kick_login(locale)
    L-->>FE: kick-auth-url
    Note over L: waits up to 300 s on oneshot
    FE->>CB: deep link code + state
    CB->>L: Ok((code, state))
    L->>L: verify state
    L->>ID: POST /oauth/token
    L-->>FE: kick-auth-changed, resolve
```

### 5.2 Token storage

See [§4](#4-state--persistence). The `has_chat_write` flag uses `#[serde(default)]`, so older files without it load as `false`.

### 5.3 Startup restore ([lib.rs](../apps/desktop/src-tauri/src/lib.rs#L273-L323))

1. `init_stored_auth()` loads the file. If `has_chat_write` is false, it **deletes the file** and returns `None`. This forces re-login for tokens issued before the `chat:write` scope.
2. Valid auth goes into `state.auth` synchronously.
3. A background task calls `GET https://api.kick.com/public/v1/users`:
   - 2xx: nothing to do.
   - Any non-2xx: try `refresh_token`. Success → store and update state. `TokenRefreshFailed` → clear state and file, emit `kick-auth-changed { false }`. Other errors → keep credentials.
   - Network error: keep credentials.

### 5.4 Refresh

`oauth::refresh_token` posts `grant_type=refresh_token, client_id, client_secret, refresh_token` to `/oauth/token`.

- 400/401 → `TokenRefreshFailed`. Other non-2xx → `Http`.
- It then calls `/public/v1/users` with the new token. 400/401 there is also `TokenRefreshFailed`.
- Missing new refresh token → keep the old one.

`refresh_kick_token_locked` (used by send) takes `auth_refresh_lock`. If the stored refresh token already differs from the one that failed, another caller refreshed, so it reuses the stored auth. On `TokenRefreshFailed` it clears state and file and emits `kick-auth-changed { false }`.

There is no proactive or periodic refresh. Refresh only happens at startup and on send failures.

### 5.5 Logout

`kick_logout` clears `state.auth`, deletes the auth file, emits `kick-auth-changed { false }`. It does **not** stop the Pusher connection (reading is anonymous) and does not revoke the token with Kick.

### 5.6 Failure modes

| Condition | Behavior |
| :--- | :--- |
| Concurrent `kick_login` | Second call errors "already in progress" |
| No callback in 5 min | `kick_login` rejects with a timeout |
| Late callback | `kick-auth-error` "OAuth callback arrived after timeout" |
| State mismatch | `kick_login` rejects (CSRF) |
| Legacy token without `has_chat_write` | Deleted at startup |
| Refresh 400/401 | Logged out, `kick-auth-changed { false }` |
| Refresh network or 5xx | Error returned; credentials kept |

## 6. Native Chat — Reading

### Subscription sync

`kick_set_channels(channels: [slug, chatroom_id][])` puts the pairs into a `HashSet` and calls `update_kick_subscriptions` ([pusher.rs](../apps/desktop/src-tauri/src/kick/pusher.rs#L90-L122)). That function signals shutdown to the old loop, then either emits `disconnected` (empty set) or spawns a new `run_pusher_loop` with the full set. As with Twitch, **every change reconnects** the socket. The command does not check auth.

### Connection (`connect_pusher`)

1. URL: `wss://ws-{cluster}.pusher.com/app/{app_key}?protocol=7&client=js&version=8.4.0-rc2&flash=false`.
2. `connect_async` with a 10 s timeout.
3. Handshake: read frames for up to 10 s until `check_handshake_message` returns `true` on `pusher:connection_established`.
   - Text containing `pusher:error` plus one of `4001`, `4003`, `not in this cluster`, `Application does not exist` → `InvalidPusherKey`.
   - Close frame with code 4001 or 4003 → `InvalidPusherKey`. Other close codes → `WebSocket`.
4. Emit `connected`.
5. For each pair, send `{"event":"pusher:subscribe","data":{"auth":"","channel":"chatrooms.{id}.v2"}}` and sleep 150 ms.
6. Main loop:
   - Every 120 s, send `{"event":"pusher:ping","data":{}}`. Failures are only logged.
   - Text frames → `handle_pusher_message`.
   - WS `Ping` → `Pong`.
   - `Close`, stream end or read error → `Err(WebSocket)`.

Subscription errors (`pusher:subscription_error`) and `pusher:pong` are silently ignored. There is no idle or heartbeat timeout: a half-open socket is only detected when the ping write fails or the OS closes it.

### Parsing (`parse_chat_message`)

Only `event == "App\Events\ChatMessageEvent"` is handled. `data` is a **JSON string inside the JSON** and is parsed a second time.

| Field | Source |
| :--- | :--- |
| `id` | `payload.id` (or `""`) |
| `channel` | Slug matched by the `chatrooms.{id}.v2` chatroom ID; falls back to the numeric ID as a string |
| `username`, `display_name` | Both `sender.username` |
| `message` | `payload.content` (raw, including Kick's `[emote:ID:name]` tokens; the frontend renders them) |
| `color` | `sender.identity.color` |
| `badges` | `sender.identity.badges[].type` |
| `emotes` | Always `null` |
| `timestamp_ms` | Local receive time (`created_at` is ignored) |
| `reply` | `metadata.original_message.{id, content}`; username from `metadata.original_sender.username` or `original_message.sender.username`. `parent_display_name` = `parent_username` |

Other events (deletions, bans, pinned messages, subscriptions, gifts) are ignored.

### Reconnection & key healing

```mermaid
stateDiagram-v2
    [*] --> Disconnected
    Disconnected --> Handshake: connect with pusher_config
    Handshake --> Connected: connection_established
    Handshake --> Healing: InvalidPusherKey
    Handshake --> Backoff: other error
    Connected --> Backoff: socket error or close
    Healing --> Immediate: healed (attempt = 0)
    Healing --> Backoff: not healed
    Immediate --> Handshake
    Backoff --> Reconnecting: delay elapsed
    Reconnecting --> Handshake
    Connected --> [*]: shutdown
    Backoff --> [*]: shutdown
    Healing --> [*]: shutdown
```

`run_pusher_loop` ([pusher.rs](../apps/desktop/src-tauri/src/kick/pusher.rs#L231-L303)) computes the next attempt like this:

- After a successful heal: `attempt = 0`, so it reconnects at once.
- After a connection that lasted more than 60 s: `attempt = 1` (about 2 s).
- Otherwise: `attempt + 1`.
- `backoff_delay` uses the same formula as Twitch: `min(2^min(n,6) s, 60 s) + 0–399 ms`, and 0 when `n = 0`.

It emits `disconnected` when `attempt == 0` and `reconnecting` otherwise.

`heal_pusher_config` ([pusher.rs](../apps/desktop/src-tauri/src/kick/pusher.rs#L124-L229)):

1. Take `pusher_heal_lock`. If the in-memory config already differs from the one that failed, another task healed it, so return `true`.
2. If `PusherHealBackoff` is cooling down, return `false`.
3. `POST https://web.kick.com/api/v1/realtime/connection` with `{"client":{"id":"3fa85f64-5717-4562-b3fc-2c963f66afa6","type":"web"},"capabilities":{"accepted_providers":[{"provider":"pusher"}]}}` (Chrome 131 user agent, 10 s timeout). Parse `data.connections[]` for `provider == "pusher"` and validate that `app_key` and `cluster` are non-empty ASCII alphanumerics.
4. On a discovery failure: record a backoff failure. If the failing config is not the compiled default, delete the disk cache and **fall back to the default** (not counted as a live success). If it already was the default, return `false`.
5. If the new config equals the failing one: record a failure and return `false`.
6. On a live success: reset the backoff, update memory, then write the file, or delete it if the new config equals the default. Return `true`.

Heal cooldown: 5 s, 15 s, 30 s, then 60 s.

## 7. Native Chat — Sending

`kick_send_message(broadcaster_user_id: u64, message, reply_to_message_id?)` ([commands.rs](../apps/desktop/src-tauri/src/kick/commands.rs#L166-L223)). The frontend passes `broadcasterUserId`, `message`, `replyToMessageId`.

1. If present, the reply ID must be 1–128 chars of `[A-Za-z0-9_-]` and must not start with `local-`. Otherwise `Validation("Invalid reply target")`.
2. Requires auth (`OAuth("Not authenticated with Kick")`).
3. `POST https://api.kick.com/public/v1/chat` with the bearer token and body `{ broadcaster_user_id, content, type: "user", reply_to_message_id? }`. Chrome 125 user agent, 10 s timeout.
4. `map_api_status`: 401/403 → `OAuth("Auth error sending message: <status>")`; 429 → `OAuth("Rate limited by Kick API")`; other non-2xx → `OAuth("Failed to send message: <status>")`.
5. On 401/403 only: `refresh_kick_token_locked`, then **one** retry with the new token.

**Optimistic UI contract (frontend-owned).** `KickNativeChat.vue` inserts a pending local message, resolves the broadcaster ID (cached from `useKickChat` or fetched from `kick.com/api/v1/channels/{slug}`), and invokes the command. If the command rejects, it calls `removeLastLocalMessage` and shows a toast with the error string. Confirmation arrives as the user's own message over Pusher. The backend returns `()` and the response body is ignored. No local rate limit is applied.

## 8. Additional Features

- **Pusher credential self-healing and disk cache:** see [§6](#reconnection--key-healing).
- **`kick:check` dev CLI** (`scripts/check-kick-keys.ts`): queries the realtime endpoint (requesting both `pusher` and `centrifugo`), compares the result with `DEFAULT_PUSHER_APP_KEY` in `pusher.rs`, and can rewrite the constant or the local cache with `--fix`. It is not part of the app runtime.
- **Followed channels, search, live status:** not in this module. The frontend fetches them from `kick.com/api` and `web.kick.com/api` through the Tauri HTTP plugin (allowed in `capabilities/default.json`).

## 9. IPC Command Reference

All seven are registered in [lib.rs](../apps/desktop/src-tauri/src/lib.rs#L194-L200).

| Command | Args (frontend names) | Returns | Notes |
| :--- | :--- | :--- | :--- |
| `kick_login` | `locale?: string` | `()` after login completes (up to 5 min) | Emits `kick-auth-url` |
| `kick_cancel_login` | — | `()` | Rejects the pending `kick_login` |
| `kick_handle_callback` | `code: string, oauthState: string` | `()` (always ok) | Late callback → `kick-auth-error` |
| `kick_logout` | — | `()` | Local only; Pusher keeps running |
| `kick_get_auth_state` | — | `KickAuthState` | |
| `kick_send_message` | `broadcasterUserId: number, message: string, replyToMessageId?: string` | `()` | Refresh + 1 retry on 401/403 |
| `kick_set_channels` | `channels: [string, number][]` | `()` | `[slug, chatroom_id]`; full reconnect |

## 10. Event Reference

| Event | Payload | Emitted when | Consumed by |
| :--- | :--- | :--- | :--- |
| `kick-auth-url` | `string` (authorize URL) | `kick_login` start | `useKickAuth.ts` (opens browser) |
| `kick-auth-changed` | `{ authenticated, username }` | Login, logout, refresh failure (startup or send) | `useKickAuth.ts`, settings, chat |
| `kick-auth-error` | `string` | Callback arrives with no pending login | `useKickAuth.ts`, `KickAuthDialog.vue` |
| `kick-connection-state` | `{ state: "connected" \| "reconnecting" \| "disconnected" }` | Loop transitions | `useKickChat.ts` |
| `kick-chat-message` | `KickChatMessage` | Each `ChatMessageEvent` | `useKickChat.ts`, `useUnifiedChat.ts` |

## 11. Data Models

All fields serialize in snake_case.

```text
KickChatMessage  { id, channel, username, display_name, message, timestamp_ms,
                   color?, badges: string[], emotes: null, reply?: ReplyInfo }
ReplyInfo (crate::models) { parent_msg_id, parent_username, parent_display_name, parent_message }
KickAuthState    { authenticated, username? }
KickConnectionStateEvent { state: "connected" | "reconnecting" | "disconnected" }
KickAuthInfo     { access_token, refresh_token, username, has_chat_write }   // disk only
KickPusherConfig { app_key, cluster }                                        // disk only
KickSendChatRequest { broadcaster_user_id, content, type: "user", reply_to_message_id? }
```

## 12. Error Model

`KickError` serializes as its `Display` string.

| Variant | Display |
| :--- | :--- |
| `Http` | `HTTP error: …` |
| `OAuth` | `OAuth error: …` (also used for send API failures, e.g. `OAuth error: Rate limited by Kick API`) |
| `Validation` | `Validation error: …` |
| `Storage` | `Token storage error: …` |
| `TokenRefreshFailed` | `Token refresh failed` |
| `WebSocket` | `WebSocket error: …` |
| `InvalidPusherKey` | `Invalid Pusher key: …` (internal) |
| `Io` | `IO error: …` |

`KickNativeChat.vue` shows the string in a toast.

## 13. External Endpoints

| Method | URL | Auth | Purpose |
| :--- | :--- | :--- | :--- |
| GET (browser) | `https://id.kick.com/oauth/authorize` | PKCE | User consent |
| POST | `https://id.kick.com/oauth/token` | client_id + secret | Code exchange / refresh |
| GET | `https://api.kick.com/public/v1/users` | Bearer | Username, startup validation |
| POST | `https://api.kick.com/public/v1/chat` | Bearer | Send message |
| WSS | `wss://ws-{cluster}.pusher.com/app/{key}` | none | Chat read |
| POST | `https://web.kick.com/api/v1/realtime/connection` | none | Pusher key discovery |
| GET (frontend) | `https://kick.com/api/v1/channels/{slug}` | none | `chatroom.id`, `user_id` |

## 14. Constants, Timeouts & Limits

| Name | Value | Where |
| :--- | :--- | :--- |
| `DEFAULT_PUSHER_APP_KEY` / `DEFAULT_PUSHER_CLUSTER` | `32cbd69e4b950bf97679` / `us2` | pusher.rs |
| `JOIN_DELAY_MS` | 150 ms between subscribes | pusher.rs |
| Ping interval | 120 s | pusher.rs |
| WS connect / handshake timeout | 10 s / 10 s | pusher.rs |
| Reconnect backoff | 2^n s (n ≤ 6), cap 60 s, + 0–399 ms; immediate after heal | pusher.rs |
| Heal cooldown | 5 s, 15 s, 30 s, 60 s | state.rs |
| Login callback timeout | 300 s | oauth.rs |
| OAuth scopes | `user:read chat:write` | oauth.rs |
| Redirect URIs | `https://usemultistream.vercel.app/en/`, `/pt-br/` | oauth.rs |
| Realtime client ID | `3fa85f64-5717-4562-b3fc-2c963f66afa6` | api.rs |
| HTTP timeouts | login 30 s, send 10 s, heal 10 s; startup client has none | commands.rs, pusher.rs, lib.rs |

## 15. Security Considerations

- **CSRF:** a random 16-byte `state` is compared in Rust before the code exchange. **PKCE S256** protects the code.
- **The client secret is compiled into the binary**, so it can be extracted from a shipped build. Kick's OAuth requires it, and PKCE limits the damage.
- Tokens are stored in plain JSON with non-atomic writes.
- Reply IDs are strictly validated. `content` is sent as JSON, so there is no injection surface.
- Discovered Pusher keys and clusters must be alphanumeric before they go into the WebSocket URL, which blocks URL injection from a malicious upstream.
- The deep link handler only forwards `code` and `state`. The pending oneshot ensures a callback is only accepted during an active login.

## 16. Testing

23 Rust unit tests: `api.rs` 7 (request serialization, status mapping, realtime parsing and rejection), `commands.rs` 3 (reply ID, `has_chat_write`, retryable errors), `oauth.rs` 3 (redirect URI, PKCE, username), `pusher.rs` 10 (chat and reply parsing, non-chat events, missing slug, backoff cap, URL building, 4001 detection, config validation, heal backoff, config store/load/clear).

> [!NOTE]
> `should_store_load_and_clear_pusher_config` writes and deletes the **real** `kick_pusher_config_dev.json` in the user config dir.

- Run `cargo check` and `bun run desktop:test:backend`.
- Frontend specs: `useKickAuth.spec.ts`, `useKickChat.spec.ts`, `useUnifiedChat.spec.ts`.

## 17. Gotchas & Maintenance Notes

1. **`kick-chat-error` is never emitted.** `KickNativeChat.vue` listens for it, but no Rust code emits it. Rollback only happens through the rejected `kick_send_message` promise.
2. **The deep link host is `kick-callback`**: `multistream://kick-callback?code=…&state=…` ([useDeepLink.ts](../apps/desktop/src/composables/useDeepLink.ts#L90-L101)).
3. **`kick_login` blocks for the whole flow.** The IPC promise stays pending until the callback, cancel, or the 5-minute timeout.
4. **Logout leaves chat connected**, because reading is anonymous.
5. **No idle detection.** Unlike Twitch, there is no "no data for N seconds" check. Only ping write errors or socket closure trigger a reconnect.
6. **A failed heal can roll back to the compiled default.** If discovery fails while a cached key is broken, the cache is deleted and the compiled default is tried.
7. **`display_name` equals `username`.** Kick's payload has no separate display name in this parser.
8. **The send API error for 429 is `OAuth("Rate limited…")`.** It is not retried.
9. **Startup validation refreshes on any non-2xx** from `/users`, including 429 and 5xx. Only a 400/401 refresh response logs the user out.

## 18. Discrepancies With Previous Docs

From [`src-tauri/README.md` §2](../apps/desktop/src-tauri/README.md):

- The deep link is documented as `multistream://oauth/kick?code=…&state=…`. The code handles **`multistream://kick-callback`**.
- It says `kick_handle_callback` "validates state … if invalid → returns error". The command **only forwards** the values. Validation happens inside `kick_login`, which is the call that rejects.
- The compiled default Pusher key is documented as `34bf7a0ff419a2a775b9`. The code has **`32cbd69e4b950bf97679`** (cluster `us2`). The newer key is only reachable through healing or the cache.
- "Close codes 4001/4003 or `not in this cluster`" leaves out the `Application does not exist` text match.
- "The connection loop resets `attempt = 0`" is true only when the heal returns `true`. Long-lived connections reset to `attempt = 1`, not 0.
- `kick_set_channels` param `channels: [string, number][]` matches. The README omits that the send command does **not** need the chatroom ID and that the frontend resolves the IDs.
- The `kick-auth-error` event is missing from the README's event table.

From [kick-credentials-self-healing.md](kick-credentials-self-healing.md):

- §7.3 claims "file writes use safe atomic overwrites". `store_pusher_config` uses a **plain `fs::write`**.
- §7.3 claims a corrupt cache "logs a warning". `load_pusher_config` falls back **silently**.
- The doc does not mention that a failed discovery with a cached non-default key deletes the cache and falls back to the compiled default.

From AGENTS.md:

- "If `code` is missing, the backend must return an HTTP 400 error page." There is no backend HTTP callback server. The frontend ignores deep links without `code` and `state`.
- "Pusher returns `4001`" → the code also handles `4003` and the text matches listed above.
