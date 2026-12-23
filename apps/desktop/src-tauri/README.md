# Multistream — Rust Backend (`apps/desktop/src-tauri`)

Backend of the Multistream application, built with [Tauri 2](https://v2.tauri.app/) and Rust. Responsible for OAuth authentication, real-time chat, audio transcription, and exposing IPC commands to the Vue frontend.

---

## Table of Contents

1. [Twitch Authentication](#1-twitch-authentication)
2. [Kick Authentication](#2-kick-authentication)
3. [Whisper Transcription](#3-whisper-transcription)
4. [YouTube Live Status, Authentication & Native Chat](#4-youtube-live-status-authentication--native-chat)
5. [Global Commands (`lib.rs`)](#5-global-commands-librs)
6. [Auto-update](#6-auto-update)
7. [Build Script (`build.rs`)](#7-build-script-buildrs)
8. [Local Stream Recording](#8-local-stream-recording)
9. [Testing Strategy](#9-testing-strategy)

---

## 1. Twitch Authentication

**Protocol:** OAuth 2.0 Device Authorization Grant.

### Login flow

```
twitch_login
  └─ POST https://id.twitch.tv/oauth2/device
       → device_code, user_code, verification_uri, interval, expires_in
  └─ Returns DeviceFlowResponse to the frontend (user_code + verification_uri)
  └─ Background polling task (tokio::select! + oneshot abort channel)
       → POST /token every `interval` seconds until `expires_in` (then emits twitch-auth-error "Expired")
       → authorization_pending or slow_down → keep polling (interval unchanged)
       → token received → GET /validate (fetches login + user_id)
       → Persists credentials → emits twitch-auth-changed
```

`twitch_cancel_login` signals the polling `oneshot::Sender`, stopping it immediately.

### Persistence

Credentials are saved to `%APPDATA%\multistream\twitch_auth.json` (`twitch_auth_dev.json` in debug builds) as plain JSON using **Atomic Writes** (write to `.tmp` then OS-level `rename`) to prevent JSON corruption during power outages (Disk Tearing). Loaded on app startup — if the token is expired, a refresh is attempted in the background. Network errors **do not** clear credentials. Strict directory creation ensures silent IO errors do not leave ghost sessions.

### IRC Chat

After authenticating, `twitch_set_channels` connects to `wss://irc-ws.chat.twitch.tv:443` with the `twitch.tv/tags` and `twitch.tv/commands` capabilities. The IRC loop runs in a separate task with **exponential backoff + jitter** (~2s → ~4s → ... → ~60s cap; the counter resets to an immediate retry after a connection that lasted more than 60s). Any channel change restarts the whole connection, and JOINs are paced at 350ms with a 10s pause every 20 JOINs:

- `PING` / `PRIVMSG` / `NOTICE` are all processed in a **single pass** over each incoming WebSocket frame
- `PRIVMSG` → parses tags (id, color, badges, emotes) → emits `unified-chat-message`
- `NOTICE msg-id=msg_*` → rolls back the most recent pending send on that channel (sent within 8s) and emits `twitch-chat-error { channel, message, localMessageId }`
- `NOTICE Login authentication failed` / `msg_bad_auth` → attempts a token refresh and reconnects; only a failed refresh (400/401) revokes the session and emits `twitch-auth-expired`
- Every connection closes and reconnects after 3h30m to renew the token proactively

**Heartbeat:** A timer checks every 60s whether any data was received in the last 6 minutes (Twitch sends `PING` every ~5 min). If the connection is idle beyond this threshold, it is presumed dead and the loop triggers a reconnect.

**Outbound channel:** If the `mpsc` sender is dropped (e.g. `update_subscriptions` replaced it), `outbound_rx.recv()` returns `None` and the loop exits cleanly to reconnect.

Outbound messages (`twitch_send_message`) are sent via an `mpsc` channel (capacity 32) to the IRC loop and stored in the local buffer. The backend emits the local echo only when the caller does not pass `localMessageId`; the frontend passes its own optimistic ID and renders it itself. Rejections arrive via `NOTICE`.

### IPC Commands

| Command | Parameters | Description |
|---|---|---|
| `twitch_login` | — | Starts the Device Flow, returns `DeviceFlowResponse` |
| `twitch_cancel_login` | — | Aborts the polling loop |
| `twitch_logout` | — | Disconnects IRC, clears state and credentials |
| `twitch_get_auth_state` | — | Returns `{ authenticated, username }` |
| `twitch_set_channels` | `channels: string[]` | Sets IRC channels (validates/refreshes token first) |
| `twitch_get_messages` | — | Returns the message buffer (max 1,000) |
| `twitch_get_connection_state` | — | Returns the current connection state |
| `twitch_send_message` | `channel: string, text: string, replyParentMsgId?: string, localMessageId?: string` | Sends a message via the IRC channel; when `replyParentMsgId` is set, prefixes `@reply-parent-msg-id` to make it a threaded reply. `localMessageId` must be `local-<uuid>` |
| `twitch_get_followed_streams` | — | Fetches followed channels currently live with viewer count, game, thumbnail, and avatar |
| `twitch_get_hls_url` | `channel: string` | Obtains raw HLS (`.m3u8`) playback URL via Twitch GQL playback access token |

### Emitted Events

| Event | When |
|---|---|
| `twitch-auth-changed` | Login, logout, or confirmed expiration |
| `twitch-auth-expired` | Session revoked (failed refresh or logout) |
| `twitch-auth-error` | Error or timeout in the Device Flow |
| `twitch-connection-state` | `connected / reconnecting / disconnected` |
| `unified-chat-message` | New message received or sent |
| `twitch-chat-error` | Message rejected by the IRC server |

---

## 2. Kick Authentication

**Protocol:** OAuth 2.0 Authorization Code with PKCE.

Kick is protected by Cloudflare. All HTTP traffic **must go through the Rust backend** using `rustls` (not `native-tls`), which avoids TLS fingerprint blocking.

### Login flow

```
kick_login
  └─ Generates PKCE: verifier  (32 random bytes, Base64 URL-safe no-pad)
                     challenge  (SHA-256 of verifier, Base64 URL-safe no-pad)
                     state      (16 random bytes — CSRF protection)
  └─ Generates redirect_uri based on locale (e.g. https://usemultistream.vercel.app/en/ or /pt-br/)
  └─ Emits kick-auth-url → frontend opens the browser
  └─ User authorizes on Kick → redirected to landing page gateway → deep link triggered:
       multistream://kick-callback?code=...&state=...
  └─ Frontend captures the deep link and calls `kick_handle_callback(code, oauthState)`
       → forwards (code, state) through the oneshot channel to the waiting `kick_login` (timeout: 5 min)
       → if no login is waiting, emits kick-auth-error "OAuth callback arrived after timeout"
  └─ kick_login validates state (CSRF protection) — mismatch → kick_login rejects
  └─ POST https://id.kick.com/oauth/token (exchanges code + verifier for tokens)
  └─ GET https://api.kick.com/public/v1/users (fetches username)
  └─ Persists credentials → emits kick-auth-changed
```

`kick_cancel_login` signals the callback channel with cancellation, stopping the pending flow immediately.

> `KICK_CLIENT_ID` and `KICK_CLIENT_SECRET` are injected via `option_env!()` **at compile time** from the `.env` file.

### Persistence

Credentials are saved as plain JSON (direct, non-atomic write) to `%APPDATA%\multistream\kick_auth.json` (or `kick_auth_dev.json` in debug builds). On startup, stored credentials are validated in the background with `GET /public/v1/users`; any non-2xx triggers a refresh, and only a 400/401 refresh response logs the user out. Legacy tokens missing the `has_chat_write = true` flag are discarded on startup, forcing a new login with the correct permissions.

### Chat via Pusher

After authenticating, `kick_set_channels` connects to Kick's Pusher WebSocket endpoint. It receives `(slug, chatroom_id)` pairs from the frontend (which resolves them via `https://kick.com/api/v1/channels/{slug}`) and subscribes to `chatrooms.<chatroom_id>.v2` channels, 150ms apart. Reading is anonymous, so chat keeps working after logout. Any channel change restarts the connection. The reconnection loop follows the same exponential backoff pattern as Twitch. A `pusher:ping` is sent every **120s**; there is no idle timeout.

`App\Events\ChatMessageEvent` events arrive with `data` as a **JSON string inside the outer Pusher JSON** (double-encoded). The backend parses it and emits `kick-chat-message`.

#### Pusher Key Self-Healing & Disk Cache
Kick occasionally rotates its public Pusher credentials or migrates clusters (as part of its gradual transition to Centrifugo). The backend handles this autonomously via a multi-tier self-healing mechanism:
- **Zero-Latency Boot:** `KickState::new()` loads the cached configuration from `%APPDATA%\multistream\kick_pusher_config.json` (or `kick_pusher_config_dev.json` in debug builds). If absent or invalid, it silently falls back to the compiled default (`32cbd69e4b950bf97679` on cluster `us2`).
- **Handshake Error 4001/4003 Detection:** `check_handshake_message` inspects incoming `pusher:error` text frames and WebSocket close codes during connection establishment. If Pusher rejects the key (`4001` / `4003` / `"not in this cluster"` / `"Application does not exist"`), it returns `KickError::InvalidPusherKey`.
- **Dynamic Realtime Negotiation:** Upon receiving `InvalidPusherKey`, `heal_pusher_config` queries Kick's internal realtime negotiation endpoint (`POST https://web.kick.com/api/v1/realtime/connection`) with `capabilities: { accepted_providers: [{ provider: "pusher" }] }` using `reqwest` (`rustls-tls` + Chrome User-Agent).
- **Persistent Disk Caching:** The discovered `app_key` and `cluster` are validated for alphanumeric safety, updated in memory inside `KickState.pusher_config`, and written to the JSON file on disk (plain write; the file is removed when the config equals the compiled default). When healing succeeds, the connection loop resets `attempt = 0` and reconnects immediately. If discovery fails while a cached non-default key is broken, the cache is deleted and the compiled default is retried. Discovery failures are throttled by a 5s → 15s → 30s → 60s cooldown. All subsequent application launches read the new key from disk, completely avoiding failed handshakes or boot latency.
- **Developer CLI Auditor:** Run `bun run kick:check` (or `bun run kick:check --fix`) to audit and synchronize the compiled fallback constants against Kick's live infrastructure.

### Sending messages

`kick_send_message` performs `POST https://api.kick.com/public/v1/chat`. On `401`/`403`, it refreshes the token and retries once, transparently to the frontend. `429` returns `Rate limited by Kick API` without retry. Failures reject the IPC promise; the frontend rolls back its optimistic message. The backend does not emit `kick-chat-error`.

### IPC Commands

| Command | Parameters | Description |
|---|---|---|
| `kick_login` | `locale?: string` | Starts the PKCE Flow and awaits callback channel |
| `kick_cancel_login` | — | Cancels the login in progress |
| `kick_handle_callback` | `code: string, oauthState: string` | Forwards the OAuth code and state from the deep link to the waiting `kick_login` |
| `kick_logout` | — | Disconnects Pusher, clears credentials |
| `kick_get_auth_state` | — | Returns `{ authenticated, username }` |
| `kick_send_message` | `broadcasterUserId: number, message: string, replyToMessageId?: string` | Sends a message (with one automatic retry after token refresh) |
| `kick_set_channels` | `channels: [string, number][]` | Sets Pusher channels: `[slug, chatroom_id][]` |

### Emitted Events

| Event | When |
|---|---|
| `kick-auth-url` | PKCE authorization URL generated |
| `kick-auth-changed` | Login, logout, or failed refresh |
| `kick-auth-error` | OAuth callback arrived with no login waiting |
| `kick-connection-state` | `connected / reconnecting / disconnected` |
| `kick-chat-message` | New chat message received |

---

## 3. Whisper Transcription

Local, offline audio transcription via the `whisper.cpp` sidecar. **Windows only** (WASAPI loopback capture).

### Capture pipeline

```
start_transcription
  └─ Opens the default output device in loopback mode (cpal)
  └─ Normalizes sample format (F32 / I16 / U16) to f32 [-1.0, 1.0]
  └─ sync_channel buffer of 10s (samples dropped if full)
  └─ Dedicated thread (outside the tokio runtime):
       ├─ Downmix to mono (arithmetic mean per frame)
       ├─ Linear resample to 16 kHz
       ├─ Accumulates a buffer of chunk_duration seconds [5–30s]
       ├─ Backlog protection: drops oldest samples if > chunk_duration * 2s
       ├─ Silence (RMS < 0.001) → skip (prevents Whisper hallucinations)
       ├─ Writes 16-bit PCM mono 16 kHz WAV to a temp directory
       └─ Spawns the whisper-cli sidecar:
            -m <model> -f <wav> -nt --suppress-nst -t <threads> [-tr] -l auto
```

The `whisper-cli` sidecar is a pre-compiled `whisper.cpp` binary bundled with the app. Output is collected from `stdout` with a 45s timeout.

### Output filters

Text is not emitted if it:
- Is empty or contains `[BLANK_AUDIO]`
- Starts with `[_` (Whisper internal token)
- Is entirely wrapped in `[...]` or `(...)` (action caption)

### Session control

`TranscriptionHandle` holds two `Arc<Atomic>` values:
- `running: AtomicBool` — signals the capture loop to stop
- `chunk_duration: AtomicU32` — allows changing chunk duration **in real time** without restarting the session

The `Drop` impl of `TranscriptionHandle` kills the `whisper-cli` process and sets `running = false` automatically — ensuring cleanup even on panics.

### Model download

`download_whisper_model` downloads from HuggingFace (`ggml-<model>.bin`) with direct streaming to disk. Emits `transcription:download-progress` every 100ms. Supports cancellation via a global atomic flag `CANCEL_DOWNLOAD`.

Available models: `tiny`, `base`, `small`.

### IPC Commands

| Command | Parameters | Description |
|---|---|---|
| `is_transcription_supported` | — | `true` on Windows only |
| `download_whisper_model` | `model_name` | Downloads model from HuggingFace |
| `cancel_whisper_download` | — | Cancels a download in progress |
| `delete_whisper_model` | `model_name` | Removes model from disk |
| `get_transcription_status` | — | `{ installed_models, active }` |
| `start_transcription` | `model_name, translate, chunk_duration` | Starts capture and transcription |
| `stop_transcription` | — | Stops the active session |
| `set_chunk_duration` | `seconds` [5–30] | Adjusts chunk duration in real time |

### Emitted Events

| Event | Payload | When |
|---|---|---|
| `transcription:download-progress` | `{ downloaded, total, percent }` | During download |
| `transcription:text` | `{ text, timestamp }` | Transcribed text available |
| `transcription:status` | `"processing" / "active" / "error"` | Pipeline phase change |

---

## 4. YouTube Live Status, Authentication & Native Chat

Fetches trending live streams, checks channel live status with canonical handle resolution, and performs native channel search without requiring OAuth or YouTube Data API keys.

### Scraping & Parsing Pipeline

```
youtube_get_suggested_streams(locale, limit)
  ├─ Maps app locale to YouTube metadata:
  │    (hl: language code, gl: region code, accept_lang: HTTP Accept-Language)
  │    e.g. "pt-BR" → hl: "pt-BR", gl: "BR"
  ├─ Configures reqwest client with rustls and browser User-Agent
  ├─ Sets PREF cookie: PREF=hl=<hl>&gl=<gl>&tz=UTC
  ├─ Fetches YouTube landing pages sequentially:
  │    1. https://www.youtube.com/live?hl=<hl>&gl=<gl>
  │    2. https://www.youtube.com/gaming?hl=<hl>&gl=<gl>
  ├─ Extracts inline JavaScript state `ytInitialData`:
  │    Searches for `var ytInitialData = `, `window["ytInitialData"] = `, or `ytInitialData = `
  │    Parses raw JSON payload into serde_json::Value
  ├─ Traverses YouTube component hierarchy:
  │    Contents → Tabs → richGridRenderer / itemSectionRenderer → videoRenderer / compactVideoRenderer
  ├─ Normalizes localized live badge and viewer counts (supports K, M, 万, mil, etc.)
  └─ Deduplicates streams by channel ID and returns `Vec<YouTubeSuggestedStream>`
```

### Two-Phase Detection Pipeline, Rate Limiting & TTL Cache

```
youtube_check_channels_status(channels)
  ├─ Global In-Memory TTL Cache Check (45s TTL):
  │    Indexed by @handle, clean handle, display name, video_id, and sub-streams.
  │    Sub-stream hits clone the entry and dynamically set video_id = sub_stream_id.
  ├─ Global Static Semaphore Gatekeeper (limit: 2 permits):
  │    Prevents HTTP 429 rate limiting across concurrent component queries.
  ├─ Phase 1: Mandatory Gatekeeper
  │    GET https://www.youtube.com/@<channel>/live
  │    - Offline? Returns is_live = false immediately with sub-millisecond meta tag extraction.
  │    - Active? Confirms live status and proceeds to Phase 2.
  ├─ Phase 2: Tiered Multiplexer
  │    1. Tier 1: GET /@<channel>/streams (10s timeout)
  │       - Parses active lockupViewModel elements and populates live_streams: Vec<...>.
  │       - If active streams are found, skips Tier 2 entirely (50% bandwidth saved).
  │    2. Tier 2 (Fallback): GET /@<channel> (Home page)
  │       - Executed only if Tier 1 yields 0 live streams (defeats the 30-item upcoming pagination trap).
  │       - Inspects the prominent top "Live Now" ("Ao Vivo Agora") shelf.
  ├─ Writes resolved payload to GLOBAL_CACHE (45s TTL).
  └─ Returns Vec<YouTubeChannelStatus> { is_live, video_id, viewer_count, handle, display_name, avatar_url, live_streams }
```

### Native YouTube Channel Search Engine

```
youtube_search_channels(query)
  ├─ Executes search with channel-only filter:
  │    https://www.youtube.com/results?search_query=<query>&sp=EgIQAg%253D%253D
  ├─ Extracts `ytInitialData` and traverses DFS for `channelRenderer` components:
  │    ├─ Canonical handle from `canonicalBaseUrl`
  │    ├─ Public display name from `title.simpleText` / `runs`
  │    ├─ Avatar URL from `thumbnail.thumbnails`
  │    ├─ Live status from `badges` (e.g. `BADGE_STYLE_TYPE_LIVE_NOW`)
  │    └─ Subscriber count / description snippet
  └─ Returns up to 5 `YouTubeSearchResult` items
```

### Pure Unit Tests

The parsing pipeline is rigorously tested with AAA unit tests against real JSON snippets and edge cases:
- Localized viewer count parsing across languages (`1.5M`, `25k`, `10万`, `500 mil`).
- Real-time concurrent viewers vs cumulative views (`originalViewCount`, `"X assistindo agora"`, `"X watching now"`).
- Channel profile avatar extraction from `videoOwnerRenderer`, `channelThumbnailWithLinkRenderer`, and `yt3.ggpht.com` CDN patterns (preventing video thumbnail injection from `og:image`).
- Streaming JSON deserialization with trailing inline JavaScript (`ytInitialPlayerResponse`).
- Incomplete or malformed `ytInitialData` blobs.
- Channel search renderer traversal and handle extraction.
- Locale mapping validation for all 10 supported app languages.

### YouTube Authentication & Native Live Chat (Zero API Quota)

Instead of using YouTube Data API v3 (whose 10,000 units/day project-level quota is exhausted in minutes by live chat polling and message inserts), Multistream uses YouTube's internal **InnerTube API** (`youtubei/v1/*`) directly from Rust over `reqwest` (`rustls-tls`).

> For the full deep-dive architecture, reverse-engineering notes, and troubleshooting guide, see [`docs/youtube-native-chat-architecture.md`](../../../docs/youtube-native-chat-architecture.md).

#### Login Flow (`youtube/auth.rs`)

```
youtube_login
  ├─ Opens an isolated Tauri WebviewWindow ("youtube-login-{attemptId}") with:
  │    .incognito(true)
  │    .user_agent(USER_AGENT)              // Shared with main & splashscreen (WebView2 requirement)
  │    .additional_browser_args(BROWSER_ARGS)
  ├─ Navigates to Google's official YouTube ServiceLogin URL
  ├─ User signs in (+ picks Brand Account on Google's native channel switcher, if any)
  ├─ on_page_load(Finished) on www.youtube.com (excluding /signin, /channel_switcher, etc.):
  │    └─ Spawns async task OFF the WebView2 UI thread (calling cookies_for_url synchronously
  │       inside on_page_load deadlocks the Windows STA thread!)
  │    └─ Reads cookies exclusively from https://www.youtube.com (never accounts.google.com)
  │    └─ Filters via strict allowlist (16 cookies: SAPISID, APISID, HSID, SSID, SID, LOGIN_INFO, SIDCC, PREF, __Secure-1P/3P SID/APISID/SIDTS/SIDCC)
  │    └─ Closes the incognito window (also on cancel, window close, or 5 min timeout)
  ├─ authenticate_from_cookies(http, cookies)  [decoupled from WebView for future fallback sources]
  │    ├─ GET https://www.youtube.com/ → extracts INNERTUBE_API_KEY, INNERTUBE_CLIENT_VERSION,
  │    │   DELEGATED_SESSION_ID (Brand Account → X-Goog-PageId), SESSION_INDEX (→ X-Goog-AuthUser)
  │    └─ POST /youtubei/v1/account/account_menu (with SAPISIDHASH + SAPISID1PHASH + SAPISID3PHASH)
  │        → recursively resolves activeAccountHeaderRenderer for @handle, display name, and avatar
  ├─ Persists YouTubeAuthInfo atomically (tempfile in the same dir → sync_all → persist) to youtube_auth[_dev].json
  ├─ Emits youtube-auth-changed and calls resubscribe_all_channels() so active chats load send_params
```

**Cookie Rotation & Startup Validation:** Saved credentials become active only after startup validation succeeds (`youtube_restore_auth`, retried after 0/5/15/30/60s). Inconclusive responses keep the saved file. Every accepted cookie rotation is persisted and advances an auth generation counter, so stale responses can never restore or revoke a newer session. HTTP `401` and explicit `UNAUTHENTICATED` revoke the session. HTTP `403` without an explicit auth rejection, `429`, `503`, and transport errors preserve the saved credentials.

#### Native Live Chat Engine (`youtube/chat.rs`)

- **Public-first Reading (`get_live_chat`):** Works with zero login (same UX as Kick). Each active `videoId` (case-sensitive 11-char base64url) runs in its own task. Watch pages and polls are sent **without account cookies** unless the video is `LOGIN_REQUIRED`; signed-in users get a separate "account panel" request (signed bootstrap + one signed poll) for send params, restrictions, and emotes.
  1. **Bootstrap:** `GET https://www.youtube.com/watch?v={video_id}` → extracts `INNERTUBE_API_KEY`, `INNERTUBE_CLIENT_VERSION`, optional `VISITOR_DATA`, and the first available `continuations[]` token (invalidation/timed/replay/reload), falling back to `subMenuItems[0]`. A page with no chat renderer but a playable video emits `disabled` and ends the poller. Bootstrap failures retry with 2s → 30s backoff.
  2. **Polling Loop & Drip Pacing:** `POST /youtubei/v1/live_chat/get_live_chat` (omitting `visitorData` when `None` — sending `null` returns HTTP 400), waiting YouTube's own `timeoutMs` (minimum 1000ms, default 3000ms, no upper clamp) measured from the start of message delivery. The initial poll flushes immediately; subsequent polls drip new messages across `timeoutMs` (`40ms–500ms` per message via `compute_drip_interval_ms`).
  3. **Parsing, Colors, Ticker & Deduplication:** Parses `liveChatTextMessageRenderer`, `liveChatPaidMessageRenderer` (SuperChat), `liveChatPaidStickerRenderer` (SuperSticker), and `liveChatMembershipItemRenderer` (Memberships); maps `authorBadges` (`OWNER` → `broadcaster`, `MODERATOR` → `moderator`, `VERIFIED` → `vip`, custom thumbnail → `subscriber`) and assigns role colors (Owner `#FACC15`, Mod `#60A5FA`, Member `#4ADE80`, Verified `#38BDF8`, regular users `#959595`); parses `addLiveChatTickerItemAction` (`durationSec`, `fullDurationSec`, ARGB → `#RRGGBB`, inner `purchaseAmountText`) and `liveChatRestrictedParticipationRenderer` (`subscribers_only` / `members_only`); converts `message.runs` with emote domain validation; deduplicates with a rolling 500-ID `HashSet`.
  4. **Send Context & Subscribe:** Automatically captures `sendLiveChatMessageEndpoint.params` and broadcaster `channelId` (`UC...`) into `YouTubeState::send_contexts`. `youtube_subscribe_channel` calls `POST /youtubei/v1/subscription/subscribe` (owner-matched `subscribeEndpoint.params`, or `EgIIAhgA`), then restarts the poller and re-checks eligibility after 60s/120s/300s until the chat unlocks.
- **Sending Messages (`youtube_send_message`):** Validates `video_id` and message length (`1..=200` chars), applies local guards (1 send/s per account, identical text to the same video blocked for 5s), sends `POST /youtubei/v1/live_chat/send_message` with `SAPISIDHASH` + `X-Goog-PageId`, and returns a `YouTubeSendReceipt { message, channelName }`. HTTP 429 blocks the READ/AUTH/WRITE gate for `Retry-After` (or 30/60/120/300s); write cooldowns reject with `{ youtubeWriteCooldownMs }`.

### IPC Commands

| Command | Parameters | Description |
|---|---|---|
| `youtube_get_suggested_streams` | `locale?: string, limit?: number` | Fetches trending live streams localized to the user's language/region |
| `youtube_resolve_live_id` | `channel_or_handle: string` | Resolves active video ID if the channel is currently live |
| `youtube_check_channels_status` | `channels: string[]` | Batch checks live status, concurrent viewers, title, handle, and avatar for channels |
| `youtube_search_channels` | `query: string` | Searches YouTube channels matching query, returning handles and live status |
| `youtube_login` | `attemptId: number` | Opens incognito Google/YouTube login WebView, captures session cookies, and validates profile; returns `false` if cancelled |
| `youtube_cancel_login` | `attemptId: number` | Cancels that login attempt (also attempts that have not started yet) and closes the login WebView |
| `youtube_restore_auth` | — | Validates saved credentials (auto-run at startup) |
| `youtube_logout` | — | Clears YouTube session from memory/disk and resubscribes active chats anonymously |
| `youtube_get_auth_state` | — | Returns `{ authenticated, username, avatarUrl }` |
| `youtube_set_channels` | `channels: string[]` | Diffs active YouTube live chat pollers by exact case-sensitive `videoId` |
| `youtube_send_message` | `videoId: string, message: string` | Sends a live chat message via InnerTube `send_message`, returns `YouTubeSendReceipt` |
| `youtube_subscribe_channel` | `videoId: string` | Subscribes the authenticated account to the stream's broadcaster via InnerTube |

### Emitted Events

| Event | Payload | When |
|---|---|---|
| `youtube-auth-changed` | `{ authenticated, username, avatarUrl }` | Login, session restoration, logout, or confirmed session expiration |
| `youtube-auth-expired` | `()` | Session rejected with `401` or `UNAUTHENTICATED` |
| `youtube-auth-storage-error` | `()` | Saved credentials could not be deleted |
| `youtube-connection-state` | `{ channel, state }` | `connected / reconnecting / disconnected / disabled` per `videoId` |
| `youtube-chat-message` | `YouTubeChatMessage` | New chat message, SuperChat, SuperSticker, or membership event |
| `youtube-chat-restriction` | `{ channel, restricted, mode, detail }` | Subscribers-only / members-only / unrestricted state transitions |
| `youtube-ticker-item` | `YouTubeTickerItem` | Pinned SuperChat / SuperSticker ticker item with `durationSec` countdown |
| `youtube-emotes` | `{ channel, emotes }` | Unlocked custom emotes available to the user |

---

## 5. Global Commands (`lib.rs`)

In addition to the platform modules, `lib.rs` registers utility commands for desktop shell integration, screenshots, and window lifecycle:

### `send_notification`

```
invoke("send_notification", { title, body })
```

Displays a native OS notification via `tauri-plugin-notification`. The text is localized by the frontend before invocation.

### `save_screenshot`

```
invoke("save_screenshot", bytes, { headers: { "x-filename": encodedFilename } }) → string (file path)
```

Receives raw PNG image bytes (`Uint8Array`) directly across Tauri IPC with the sanitized filename in the `x-filename` header (or alternatively a base64 JSON payload for backwards compatibility) and saves the PNG to:
```
~/Pictures/Multistream/<filename>
```

Creates the directory if it does not exist. Returns the absolute path of the saved file.

### `open_screenshot_folder`

```
invoke("open_screenshot_folder")
```

Opens the `~/Pictures/Multistream/` folder in the OS native file manager (e.g. Windows File Explorer) via `tauri-plugin-opener`.

### `splashscreen_ready` & `close_splashscreen`

```
invoke("splashscreen_ready")
invoke("close_splashscreen")
```

Controls the seamless startup transition:
- `splashscreen_ready`: Displays the dedicated splash screen window while background initializations run.
- `close_splashscreen`: Closes the splash screen and unminimizes/focuses the main window when the frontend is fully mounted and ready.

---

## 6. Auto-update

Managed by `tauri-plugin-updater`, pointing to the GitHub Releases endpoint:

```
https://github.com/ilanzgx/multistream/releases/latest/download/latest.json
```

The `latest.json` file is generated automatically by GitHub Actions when a release is published. It contains the installer URLs per platform and a cryptographic signature (minisign).

The updater verifies the signature against the public key embedded in `tauri.conf.json` before applying any update — preventing unauthorized updates.

**Required permissions** (declared in `capabilities/default.json`):
```
updater:allow-check
updater:allow-download
updater:allow-install
```

---

## 7. Build Script (`build.rs`)

Run by Cargo before compiling the crate. Performs three tasks:

### Environment variable injection

Reads the `.env` file and exposes each `KEY=VALUE` as a compile-time variable via `cargo:rustc-env`. This enables:

```rust
let client_id = option_env!("KICK_CLIENT_ID").unwrap_or("");
```

Secrets never appear in source code — they are baked into the binary at compile time. In CI, they must be injected as `env:` in the build step of the workflow.

### whisper-cli download

On the `windows/x86_64` target, if the binary `whisper-cli-x86_64-pc-windows-msvc.exe` is missing or empty:

1. Downloads the ZIP from the `ggml-org/whisper.cpp` release via `curl`
2. Extracts it with `tar`
3. Moves `whisper-cli.exe` (renamed with the target triplet) and all `.dll` files to `binaries/`

On other targets, creates empty placeholder files so the Tauri bundler does not fail when the declared sidecar is not found.

### `tauri_build::build()`

Generates capability schemas and prepares the Tauri security manifest. Must be the last call in the script.

---

## 8. Local Stream Recording

Local live stream recording is powered by [Streamlink](https://streamlink.github.io/) for HLS/DASH chunk capture and [FFmpeg](https://ffmpeg.org/) for stream-copy remuxing (`.ts` to `.mp4`), executed directly via `tokio::process::Command`. **Supported on Windows (x86_64), Linux (x86_64), and macOS.**

### Architecture Insight: On-Demand Portable Sandbox

To maintain Multistream's core philosophy of being lightweight and performant, we intentionally avoid bundling Streamlink, Python, and FFmpeg as [Tauri Sidecars](https://v2.tauri.app/concept/sidecar/) in the installer.

Instead, an **On-Demand Portable Environment** is provisioned dynamically when the user installs the feature:
- **Windows:** Downloads official `python-3.11-embed-amd64.zip` and standalone `ffmpeg.exe`. Patches `python311._pth` to enable `site-packages`, downloads `get-pip.py`, and installs `streamlink` natively via pip.
- **Linux:** Downloads `Streamlink.AppImage` and a static `ffmpeg` build, extracting them natively without relying on system FUSE.
- **macOS:** Downloads a standalone Python build, installs `streamlink` via pip, and extracts a static macOS FFmpeg binary.
- The environment is completely sandboxed in `%APPDATA%\multistream\recording_env` (or its equivalent on Unix) and does not pollute or rely on the host system PATH.


### 2-Stage Recording & Remuxing Pipeline

```
start_recording
  ├─ Validates stream_id (UUID), channel, platform (twitch/kick/youtube), and quality
  ├─ Checks available disk space (minimum 2.00 GB free required)
  ├─ Resolves target path: <Videos>/Multistream/YYYY/MM/<platform>_<channel>_<timestamp>.ts
  ├─ Spawns Streamlink process:
  │    python.exe -m streamlink <url> <quality_fallbacks> --output <temp.ts> --force --retry-streams 5 --retry-open 5
  ├─ Emits recording:started
  └─ Monitors process exit in an asynchronous tokio task:
       ├─ Clean exit / User stop → runs FFmpeg remuxing pipeline
       ├─ Non-clean exit → emits recording:error
       └─ Empty file (< 1 byte) → removes temp file and alerts frontend

run_remux (Stream Copy)
  ├─ Emits recording:remux-started
  ├─ Checks disk space for conversion (free bytes >= ts_size)
  ├─ Spawns FFmpeg in stream-copy mode (0% transcoding CPU overhead):
  │    ffmpeg.exe -y -i <temp.ts> -c copy -movflags +faststart -progress pipe:1 -nostats <output.mp4>
  ├─ Parses stdout `total_size=<bytes>` and emits recording:remux-progress
  ├─ On success: deletes <temp.ts> and emits recording:remux-finished
  └─ On failure: retains <temp.ts> for recovery and emits recording:remux-failed
```

### Safety, Disk Space & Process Tree Management

- **Process Tree Termination (`taskkill`):** When stopping a recording on Windows, `taskkill /F /T /PID` is executed with `CREATE_NO_WINDOW` (`0x08000000`) flag, cleanly terminating all child worker threads spawned by Python without leaving zombie processes.
- **Pre-Flight Disk Space Checks:** Native OS APIs (`GetDiskFreeSpaceExW` on Windows) verify sufficient disk space before starting a stream and before launching FFmpeg remuxing.
- **Graceful Application Shutdown:** When the application window is closing or the app is shutting down, `shutdown_all_recordings` terminates all active Streamlink processes and awaits up to 30s for any in-flight remuxing tasks to complete before exit.
- **Input Sanitization:** All channel names, stream IDs, and qualities are validated against strict whitelists in `validation.rs` to eliminate command injection risks.

### Orphan Recording Recovery

If the application is terminated abruptly during recording (e.g., system crash, power outage), the captured `.ts` file remains intact on disk.
- `scan_orphans` scans the recording directory for `.ts` files without a matching `.mp4`.
- `recover_orphan_recording` triggers the FFmpeg remux pipeline on the selected orphan.
- `dismiss_orphan_recording` permanently deletes the unneeded `.ts` file.

### Folder Management

`open_recording_folder` uses `tauri-plugin-opener` to open the configured recording directory (or default `Videos/Multistream/YYYY/MM`) in Windows File Explorer.

### IPC Commands

| Command | Parameters | Description |
|---|---|---|
| `is_recording_supported_cmd` | — | Returns `true` on supported architectures (Windows x86_64, Linux x86_64, macOS) |
| `recording_check_dependencies` | — | Checks if Python, Streamlink, and FFmpeg are installed in `recording_env` |
| `recording_install_dependencies` | — | Downloads and sets up the portable environment with SHA-256 validation |
| `recording_uninstall_dependencies` | — | Completely deletes `%APPDATA%\multistream\recording_env` |
| `recording_get_env_size` | — | Calculates total size in bytes of `recording_env` |
| `start_recording` | `stream_id, channel, platform, quality, output_dir` | Starts Streamlink recording in the background |
| `stop_recording` | `stream_id` | Terminates the recording process tree |
| `is_recording` | `stream_id` | Checks if a specific stream is actively recording |
| `list_recordings` | — | Returns all active recording entries and statuses |
| `scan_orphans` | `output_dir` | Scans for incomplete `.ts` files |
| `recover_orphan_recording` | `orphan_id` | Remuxes an orphaned `.ts` file into `.mp4` |
| `dismiss_orphan_recording` | `orphan_id` | Deletes an orphaned `.ts` file from disk |
| `open_recording_folder` | `stream_id, output_dir` | Opens the recording destination directory in File Explorer |

### Emitted Events

| Event | Payload | When |
|---|---|---|
| `recording-install-progress` | `{ step: string, progress: number }` | Progress updates during dependency download/installation |
| `recording:started` | `{ streamId, channel, platform }` | Streamlink process successfully spawned |
| `recording:stopping` | `{ streamId }` | Recording stop requested |
| `recording:stream-ended` | `{ streamId, channel }` | Stream finished naturally (clean exit code 0) |
| `recording:error` | `{ streamId, error }` | Streamlink process error or non-zero exit |
| `recording:remux-started` | `{ streamId }` | FFmpeg `.ts` to `.mp4` remuxing started |
| `recording:remux-progress` | `{ streamId, bytes, totalBytes }` | Real-time byte conversion progress from FFmpeg |
| `recording:remux-finished` | `{ streamId }` | Remuxing completed successfully, `.ts` deleted |
| `recording:remux-failed` | `{ streamId, error }` | FFmpeg remuxing failed |
| `recording:orphans-found` | `{ orphans: OrphanRecording[] }` | Unconverted `.ts` files detected |

---

## 9. Testing Strategy

The Rust backend adopts a pragmatic **AAA (Arrange, Act, Assert)** unit testing methodology, heavily focused on separating pure business logic from side-effect-heavy Tauri/I/O boundaries.

Because testing deep IPC interactions or WebSocket lifecycles can be brittle and slow, we use the **Extract Method** pattern to isolate core logic.

### Pure Function Extraction

Functions containing complex business rules, conditional logic, or data formatting are extracted into pure `pub(crate)` helper functions so they can be comprehensively unit tested without invoking `tauri::AppHandle`, `reqwest::Client`, or actual network sockets.

**Examples:**
- `twitch/irc.rs`: The complex logic to parse IRC strings was extracted into `parse_tags` and `parse_privmsg`, which are now protected by exhaustive unit tests simulating real edge cases (missing attributes, malformed tags, empty payloads) without needing a real WebSocket.
- `kick/oauth.rs`: The username extraction from deeply nested HTTP JSON responses is isolated to `extract_username`, tested against empty arrays to prevent panics.
- `kick/api.rs`: Mapping HTTP status codes (401, 403, 429) to internal domain errors (`KickError::OAuth`) is isolated and tested in `map_api_status`.
- `audio/transcription.rs`: Determining the correct `whisper-cli` filename depending on the compilation target (`OS` + `ARCH`) is tested across matrix combinations without needing the actual file system.

This surgical approach ensures the highest code reliability across Windows, macOS, and Linux without the overhead of heavy Mocking libraries or End-to-End flaky tests for pure business rules.

### Test Runner (`cargo-nextest`)

The repository uses [`cargo-nextest`](https://nexte.st/) as the recommended test runner for the Rust backend. Nextest runs each unit test in an isolated process with a unified work-stealing thread pool, reducing local test suite execution time from minutes to ~2 seconds without mutex contention in async runtimes.

```bash
# Recommended (runs nextest if installed, falls back to cargo test automatically):
bun run desktop:test:backend

# Direct CLI execution:
cargo nextest run --manifest-path apps/desktop/src-tauri/Cargo.toml

# Filter by module or test name:
cargo nextest run --manifest-path apps/desktop/src-tauri/Cargo.toml -E 'test(twitch)'
cargo nextest run --manifest-path apps/desktop/src-tauri/Cargo.toml -E 'test(kick)'
```
