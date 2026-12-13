# YouTube Authentication & Native Live Chat Architecture

This document covers the architecture, design decisions, WebView2 gotchas, and maintenance notes for Multistream's quota-free YouTube Login and Native Live Chat implementation.

---

## 1. Why Not YouTube Data API v3?

YouTube Data API v3 enforces a **10,000 units/day global quota per Google Cloud project**:
- `liveChatMessages.list`: ~5 units per poll (1 viewer polling every 5s burns ~3,600 units/hour).
- `liveChatMessages.insert`: **50 units per message** (200 messages across *all* users exhausts the entire project quota).
- Public OAuth verification for `youtube.force-ssl` also requires a paid CASA security assessment, while asking end users to create their own Google Cloud credentials (BYOK) creates an unacceptable UX.

To preserve Multistream's **100% local, zero-server, zero-API-key** philosophy, both chat reading and message sending run directly against YouTube's internal **InnerTube API** (`youtubei/v1/*`) from the Rust backend using `reqwest` (`rustls-tls`).

---

## 2. End-to-End Architecture

```mermaid
sequenceDiagram
    participant U as User
    participant FE as Vue 3 Frontend
    participant RS as Rust Backend (youtube/)
    participant WV as Tauri Incognito WebView
    participant YT as YouTube InnerTube

    Note over FE,YT: Anonymous / Authenticated Reading
    FE->>RS: invoke("youtube_set_channels", [videoId])
    RS->>YT: GET /watch?v=videoId (public first)
    YT-->>RS: INNERTUBE_API_KEY, clientVersion, liveChatRenderer.continuations[0]
    opt Signed in
        RS->>YT: Fetch account permissions and emotes separately
    end
    loop Cooperative Poll (timeoutMs, minimum 1s, no upper clamp)
        RS->>YT: POST /youtubei/v1/live_chat/get_live_chat
        YT-->>RS: actions[] + next continuation + sendLiveChatMessageEndpoint.params
        RS-->>FE: emit("youtube-chat-message", msg)
    end

    Note over U,YT: Incognito WebView Login
    U->>FE: Clicks "Connect YouTube"
    FE->>RS: invoke("youtube_login")
    RS->>WV: Opens incognito WebviewWindow at Google ServiceLogin?service=youtube
    U->>WV: Signs in (+ selects Brand Account if applicable)
    WV-->>RS: on_page_load(Finished, www.youtube.com)
    RS->>WV: [spawned off UI thread] cookies_for_url("https://www.youtube.com")
    RS->>YT: GET / + POST /youtubei/v1/account/account_menu
    RS->>WV: close()
    RS-->>FE: emit("youtube-auth-changed", { authenticated: true, username })

    Note over U,YT: Sending Messages
    U->>FE: Submits message (optimistic UI)
    FE->>RS: invoke("youtube_send_message", { videoId, message })
    RS->>YT: POST /youtubei/v1/live_chat/send_message (SAPISIDHASH + X-Goog-PageId)
```

---

## 3. Authentication & Session Lifecycle (`youtube/auth.rs`)

### Incognito WebView Login
- Uses `WebviewWindowBuilder::new(app, "youtube-login", ...).incognito(true)` so:
  - Every login starts clean (users can switch Google accounts or Brand Accounts on re-login).
  - Logging out in Multistream leaves zero Google cookies in the main WebView2 profile.
- **Shared WebView2 Environment (Windows):** `USER_AGENT` (`Chrome/134.0.0.0`) and `BROWSER_ARGS` are shared across `main`, `splashscreen` (`tauri.conf.json`), and `youtube-login` to prevent `CoreWebView2Environment` crashes.

### Critical Gotchas (Verified Live)
1. **WebView2 STA Deadlock:** `on_page_load` executes synchronously on the Windows UI thread. Calling `window.cookies_for_url(...)` synchronously inside `on_page_load` deadlocks that window's STA thread (freezing both cookie extraction and the window close button). Always offload `cookies_for_url` and `window.close()` to `tauri::async_runtime::spawn`.
2. **Cookie Domain Isolation:** Only read `cookies_for_url("https://www.youtube.com")`. Reading `accounts.google.com` afterwards overwrites `.youtube.com` cookies in the map and causes `UNAUTHENTICATED`.
3. **Full `Authorization` Header:** Modern YouTube sessions require all available SAPISID hashes joined by spaces:
   ```text
   Authorization: SAPISIDHASH <ts>_<sha1> SAPISID1PHASH <ts>_<sha1_1p> SAPISID3PHASH <ts>_<sha1_3p>
   ```
   Alongside `Cookie`, `Origin: https://www.youtube.com`, `X-Origin: https://www.youtube.com`, `X-Goog-AuthUser` (`SESSION_INDEX`), and `X-Goog-PageId` (`DELEGATED_SESSION_ID` for Brand Accounts).
4. **Resilient `account_menu` Parsing:** `parse_account_menu_profile` recursively locates `activeAccountHeaderRenderer` and supports both `simpleText` and `runs[].text`.

### Storage & Cookie Rotation
- Only allowlisted cookies (`SAPISID`, `APISID`, `HSID`, `SSID`, `SID`, `LOGIN_INFO`, `SIDCC`, `PREF`, `__Secure-1PSID`, `__Secure-3PSID`, `__Secure-1PAPISID`, `__Secure-3PAPISID`, `__Secure-1PSIDTS`, `__Secure-3PSIDTS`, `__Secure-1PSIDCC`, `__Secure-3PSIDCC`) are stored.
- Persisted atomically (`.tmp` → `rename`, `0600` on Unix) in `<config_dir>/multistream/youtube_auth[_dev].json`.
- Startup validation, authenticated send, and channel subscription can receive rotated cookies. They capture `auth_generation` with the session they use and recheck it under the auth mutex before persisting updates or revoking the session. Login, logout, revocation, and stored credential updates advance the generation. An older response cannot restore a logged-out account or clear a newer session.
- Revoke credentials on HTTP `401` or an explicit InnerTube `UNAUTHENTICATED` response. A `403` without that signal can be an operation-level denial. Preserve credentials on `429`, `503`, transport failures, and homepage responses without the metadata needed to validate the account.
- `authenticate_from_cookies(http, cookies)` is decoupled from the WebView so a future fallback (e.g., via the Multistream Browser Extension) can plug in without modifying the chat engine.

---

## 4. Native Live Chat Engine (`youtube/chat.rs`)

### Bootstrap & Polling Gotchas
1. **Bootstrap from `/watch?v={video_id}`, not `/live_chat`:** YouTube's `/live_chat?is_popout=1&v=...` HTML does not reliably embed `liveChatContinuation` on initial GET. Fetching `https://www.youtube.com/watch?v={video_id}` reliably exposes `liveChatRenderer` inside `ytInitialData`.
2. **Use `continuations[0]` first:** `liveChatRenderer.continuations[0].reloadContinuationData.continuation` returns `200 OK` on `get_live_chat`, whereas `subMenuItems[1]` returns `400 Bad Request`.
3. **Never serialize `"visitorData": null`:** InnerTube rejects `null` for `visitorData` with `400 Bad Request`. Always omit the key when `visitor_data` is `None`.
4. **Case-sensitive `videoId`:** Use the exact 11-character base64url ID as the subscription, message, and cache key.
5. **Recoverable poller lifecycle.** Each desired video has one registered task. A later subscription sync replaces the task if its shutdown receiver has closed. HTTP errors and incomplete bootstrap data with a missing continuation can retry. HTTP error log excerpts are limited to 300 Unicode characters.

### Supported Renderers, Pacing, Restrictions & Ticker
- `liveChatTextMessageRenderer` (standard messages)
- `liveChatPaidMessageRenderer` (SuperChat → `youtube_meta.kind = "superchat"`, `amount`)
- `liveChatPaidStickerRenderer` (SuperSticker → `youtube_meta.kind = "supersticker"`, `amount`)
- `liveChatMembershipItemRenderer` (Memberships → `youtube_meta.kind = "membership"`, `header`)
- **Role Colors:** Owner `#FACC15`, Moderator `#60A5FA`, Member `#4ADE80`, Verified `#38BDF8`, regular users `#959595`.
- **Drip Pacing:** Initial poll flushes immediately; subsequent polls drip new messages smoothly across `timeoutMs` (`40ms–500ms` per message).
- **Restricted Mode & 1-Click Subscribe:** `liveChatRestrictedParticipationRenderer` emits `youtube-chat-restriction` (`subscribers_only` / `members_only`). For `subscribers_only`, `YoutubeNativeChat.vue` renders a YouTube-style pill **Subscribe** button calling `youtube_subscribe_channel` (`POST /youtubei/v1/subscription/subscribe`) and informs users about potential channel wait times (e.g. 10 min) until YouTube unlocks chat.
- The subscription target comes from `ytInitialPlayerResponse.videoDetails.channelId`. A discovered `subscribeEndpoint.params` is used only when the endpoint targets that owner. The backend uses the built-in parameters when it knows the owner but cannot find matching parameters.
- **SuperChat Ticker:** `addLiveChatTickerItemAction` emits `youtube-ticker-item` (`durationSec`, `fullDurationSec`, ARGB → `#RRGGBB`, `amount` with `inner.purchaseAmountText` fallback) rendered by `YoutubeSuperChatTicker.vue` with live countdown progress bars and expandable message cards.
- Custom emote URLs in `message.runs` are validated against an allowlist (`https://yt3.ggpht.com/`, `https://www.youtube.com/`, `https://fonts.gstatic.com/`).
- The poller reads available custom emotes from `liveChatContinuation.emojis` and uses picker categories to identify channel emotes. It publishes `youtube-emotes` and builds the shortcode-to-ID map for outgoing messages on each bootstrap that yields emotes, including after reconnection.

---

## 5. Frontend Integration (`apps/desktop/src/`)

- **Composables:** `useYoutubeAuth.ts`, `useYoutubeChat.ts`, `useUnifiedChat.ts`, `useUnifiedChatState.ts`, `useEmotes.ts` (`parseYouTubeRuns`).
- **Components:** `YoutubeChat.vue` (renders `YoutubeNativeChat.vue` on Tauri, iframe fallback on web), `YoutubeNativeChat.vue`, `YoutubeSuperChatTicker.vue`, `YoutubeAuthDialog.vue`, `LoginPrompt.vue`, `UnifiedChat.vue`, `UnifiedChatMessage.vue`, `SettingsConnectionsTab.vue`, `SidebarPanel.vue`, `App.vue`.
- **i18n:** 19 keys synced across all 10 locales via `bun run i18n`.

### Individual chat lifecycle

- `useYoutubeChat` serializes `youtube_set_channels` updates. Closing a chat invalidates an unfinished join so delayed listener registration cannot subscribe the closed video.
- The native chat inserts an optimistic message with a local ID. A successful `youtube_send_message` response replaces it with the server message when available. If the response acknowledges the send without a message item, the local row loses the pending style and is reconciled when the poll delivers the echo. Repeated events with an existing server ID leave other pending rows alone. A failed send rolls back only its local ID.

### Unified Chat and workspace tabs

The read-only Unified Chat derives its feed from the active tab's streams. Membership uses the platform and channel together, with case-insensitive Twitch and Kick names and exact YouTube video IDs. Moving a stream makes its new messages and any messages still in memory visible in the destination tab. The 1,000-message retention limit applies to the shared buffer, so background traffic can still evict older messages from a quieter tab.

YouTube events are deduplicated by video ID and message ID within a batch and against the retained messages. Channel names and avatars update reactively as live status arrives. If the channel name is unavailable, the tooltip uses the known handle or stays hidden until a label resolves.

### Validation

Use `cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml`, `bun run desktop:test:backend` with Cargo Nextest, `bun run desktop:test`, `bun run desktop:typecheck`, and `bun run i18n:check`. Check login, reconnect, and active-tab behavior on the running desktop dev app through the Tauri MCP bridge.

## Request boundaries

Public watch pages and continuations use their own visitor context without account cookies. Only an explicit LOGIN_REQUIRED player response permits authenticated polling. Public responses cannot rotate or revoke credentials. Signed-in clients fetch a separate account panel for restrictions, sending parameters and emotes on initialization and public permission changes. Account changes restart tasks and subscription success refreshes the affected chat.

After a subscription, the next successful public poll checks eligibility when the account refresh is due. The interval starts at one minute, increases to two minutes after five minutes and reaches five minutes after fifteen minutes. A missing panel leaves the subscription pending. Failed account requests retry after 30, 60, 120 and then 300 seconds until recovery.

When YouTube limits writes, the backend returns the remaining delay to the desktop client. All YouTube chats disable sending and subscribing for that duration. Users can keep editing their drafts. The client never resubmits a blocked action automatically.

The initial continuation honors an explicit delay. Subsequent polls default to three seconds and wait at least one second including time spent delivering messages. HTTP 429 pauses the affected request group (reading, authentication or writing). Retry-After accepts seconds or an HTTP date. Missing or invalid guidance uses 30, 60, 120 and then 300 seconds. Writes are never replayed automatically.

The local guard allows one send per second across the account and blocks identical trimmed text for five seconds per case-sensitive video ID. It keeps recent attempts in memory only. These safeguards are not official service limits. Internal endpoints may change or become unavailable.
