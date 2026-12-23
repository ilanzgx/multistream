# YouTube Authentication & Native Chat Architecture

This document covers how Multistream signs users into YouTube without any Google API key (an incognito WebView captures session cookies), reads live chat through YouTube's internal InnerTube API, sends messages and subscribes to channels, and protects the account with local rate guards.

> [!IMPORTANT]
> This document reflects the code as of 2026-12-14. The source of truth is [`src/youtube/`](../apps/desktop/src-tauri/src/youtube/) and its wiring in [`lib.rs`](../apps/desktop/src-tauri/src/lib.rs). If the code and this document disagree, the code wins. Live detection and search scraping (`api.rs`, `parser.rs`) are covered in [youtube-live-architecture.md](youtube-live-architecture.md) and only summarized here.

---

## 1. Scope & Design Constraints

- **No Data API v3.** Its 10,000 units/day quota (about 50 units per `liveChatMessages.insert`) and the paid verification for `youtube.force-ssl` do not fit a local, keyless app. Everything uses `https://www.youtube.com/youtubei/v1/*` with the public web `INNERTUBE_API_KEY` scraped from the page.
- **Auth = browser session cookies.** An **incognito** Tauri WebView opens Google's ServiceLogin. After the user lands back on `youtube.com`, the app reads allowlisted cookies and signs requests with `SAPISIDHASH`. No OAuth, no tokens, no client ID.
- **Chat = HTTP polling.** InnerTube offers no unauthenticated push channel, so each video gets its own poller task that calls `get_live_chat` with continuation tokens.
- **Public first.** Watch pages and polls run **without account cookies** whenever possible. Account headers are used only when a page is `LOGIN_REQUIRED`, or for a separate "account panel" request that fetches per-user data (send params, restrictions, emotes).
- **Shared WebView2 environment.** The login window uses the same `USER_AGENT` (Chrome 134) and `BROWSER_ARGS` as the main window ([lib.rs](../apps/desktop/src-tauri/src/lib.rs#L58-L63)). On Windows, mismatched WebView2 environment options break window creation.
- All HTTP goes through `build_innertube_http_client()`: rustls, `crate::USER_AGENT`, 15 s timeout.

## 2. Module Map

### Backend

| File | Responsibility | Key items |
| :--- | :--- | :--- |
| [auth.rs](../apps/desktop/src-tauri/src/youtube/auth.rs) | WebView login, cookie filtering, SAPISIDHASH, account validation, auth file | `start_webview_login`, `authenticate_from_cookies`, `validate_stored_auth`, `apply_auth_headers`, `build_sapisidhash_from_cookies`, `merge_set_cookie_headers`, `read_authenticated_json`, `parse_account_menu_profile`, `store_auth` / `load_auth` / `clear_auth`, `ALLOWED_COOKIES` |
| [chat.rs](../apps/desktop/src-tauri/src/youtube/chat.rs) | Bootstrap, per-video pollers, parsing, ticker, emotes, restrictions, send, subscribe, revocation | `update_youtube_subscriptions`, `resubscribe_all_channels`, `spawn_channel_poller`, `extract_live_chat_bootstrap`, `parse_chat_actions`, `parse_ticker_actions`, `extract_chat_restriction`, `extract_youtube_emotes`, `send_chat_message`, `subscribe_to_channel`, `revoke_auth`, `apply_cookie_rotation` |
| [commands.rs](../apps/desktop/src-tauri/src/youtube/commands.rs) | 12 IPC commands, startup restore | `youtube_restore_auth`, `apply_restore`, `youtube_login`, … |
| [state.rs](../apps/desktop/src-tauri/src/youtube/state.rs) | Managed state, auth generation, login attempts, models | `YouTubeState`, `YouTubeAuthInfo`, `YouTubeLoginAttempt`, `YouTubeChatTask`, `YouTubeLiveChatContext`, event payloads |
| [limits.rs](../apps/desktop/src-tauri/src/youtube/limits.rs) | 429 gates and local send guard | `READ`, `AUTH`, `WRITE` (`Gate`), `Sends` |
| [error.rs](../apps/desktop/src-tauri/src/youtube/error.rs) | Error enum | `YouTubeError` |
| [types.rs](../apps/desktop/src-tauri/src/youtube/types.rs) | Discovery and search DTOs | `YouTubeSuggestedStream`, `YouTubeChannelStatus`, `YouTubeSearchResult`, `YouTubeLiveStreamInfo` |
| [api.rs](../apps/desktop/src-tauri/src/youtube/api.rs) / [parser.rs](../apps/desktop/src-tauri/src/youtube/parser.rs) | Live status, suggestions, search; `ytInitialData` / `ytInitialPlayerResponse` extraction | see [§8](#8-additional-features) |

### Frontend

| File | Uses |
| :--- | :--- |
| `composables/useYoutubeAuth.ts` | `youtube_login`, `youtube_cancel_login`, `youtube_logout`, `youtube_get_auth_state`, `youtube_restore_auth`; listens to `youtube-auth-changed`, `youtube-auth-expired`, `youtube-auth-storage-error` |
| `composables/useYoutubeChat.ts` | `youtube_set_channels`, `youtube_send_message`; listens to `youtube-chat-message`, `youtube-connection-state`, `youtube-chat-restriction`, `youtube-ticker-item`, `youtube-emotes` |
| `components/chat/YoutubeNativeChat.vue` | Native chat UI, optimistic send, `youtube_subscribe_channel` |
| `components/chat/YoutubeChat.vue`, `YoutubeSuperChatTicker.vue`, `dialogs/YoutubeAuthDialog.vue` | Tauri-vs-iframe switch, ticker, login UI |
| `composables/useUnifiedChat.ts` | Merges `youtube-chat-message` |
| `composables/useLiveStatus.ts`, `useChannelSearch.ts`, `lib/streamResolver.ts`, `dialogs/AddDialog.vue` | Discovery commands |

## 3. End-to-End Flow

```mermaid
sequenceDiagram
    participant FE as Vue Frontend
    participant RS as Rust (youtube/)
    participant WV as Incognito WebView
    participant YT as www.youtube.com

    FE->>RS: youtube_login(attemptId)
    RS->>WV: open youtube-login-ID at accounts.google.com ServiceLogin
    WV->>YT: user signs in, lands on youtube.com
    RS->>WV: cookies_for_url(youtube.com) off the UI thread
    RS->>YT: GET / then POST /youtubei/v1/account/account_menu
    RS-->>FE: youtube-auth-changed; returns true

    FE->>RS: youtube_set_channels([videoId])
    loop per video poller
        RS->>YT: GET /watch?v=ID (public)
        RS->>YT: POST /youtubei/v1/live_chat/get_live_chat (continuation)
        opt signed in
            RS->>YT: account panel (watch + poll with cookies)
        end
        RS-->>FE: youtube-chat-message / ticker / restriction / emotes
    end

    FE->>RS: youtube_send_message(videoId, message)
    RS->>YT: POST /youtubei/v1/live_chat/send_message (SAPISIDHASH)
    RS-->>FE: YouTubeSendReceipt
```

## 4. State & Persistence

### `YouTubeState` ([state.rs](../apps/desktop/src-tauri/src/youtube/state.rs#L190-L246))

| Field | Type | Purpose |
| :--- | :--- | :--- |
| `auth` | `Mutex<Option<YouTubeAuthInfo>>` | Current session |
| `auth_generation` | `AtomicU64` | Incremented on login, logout, revocation, restore, and every cookie rotation. Stale async work compares it before writing |
| `login_attempt` | `Mutex<YouTubeLoginAttempt>` | `cancelled_through`, `active_id`, cancel sender |
| `pending_subscriptions` | `Mutex<HashMap<videoId, Instant>>` | Videos waiting for subscriber-only chat to unlock |
| `sends` | `Mutex<limits::Sends>` | Local send guard history |
| `restoring_auth` / `retry_restore` | `Mutex<()>` / `Notify` | One restore at a time; a second call wakes the retry sleep |
| `login_finished` | `Notify` | Startup validation waits for an active login to finish |
| `chat_tasks` | `Mutex<HashMap<videoId, YouTubeChatTask { identity: Arc<()>, shutdown }>>` | One poller per video |
| `send_contexts` | `Mutex<HashMap<videoId, YouTubeLiveChatContext>>` | `api_key`, `client_version`, `visitor_data`, `channel_id`, `subscribe_params`, `send_params`, `emote_ids` |

**Generation guard.** `lock_current_auth(generation)` returns the auth lock only if the generation has not changed. `lock_current_task` returns the task map only if the poller's `identity` still matches (`Arc::ptr_eq`). Together they ensure that an old poller or an old HTTP response can never emit, persist cookies, or revoke a newer session.

### Disk

- `dirs::config_dir()/multistream/youtube_auth.json` (release) or `youtube_auth_dev.json` (debug).
- JSON of `YouTubeAuthInfo { cookies: {name: value}, username, channel_name?, avatar_url?, page_id?, auth_user (default "0") }`.
- **Atomic write:** `tempfile::NamedTempFile` in the same directory, `write_all`, `sync_all`, `persist`. tempfile creates the file with owner-only permissions on Unix.
- `load_auth` discards files missing the required cookie pair (see [§5.1](#51-login-flow)).
- `clear_auth` treats `NotFound` as success. Other failures emit `youtube-auth-storage-error`.

## 5. Authentication

### 5.1 Login flow

`youtube_login(attempt_id: u64) -> bool` ([commands.rs](../apps/desktop/src-tauri/src/youtube/commands.rs#L131-L182)):

1. Lock `auth`, record the generation, then `login_attempt.start(id)`:
   - `id <= cancelled_through` → return `Ok(false)`. A cancel that raced ahead of the start wins.
   - Another attempt active → `Auth("An authentication is already in progress.")`.
2. `start_webview_login` ([auth.rs](../apps/desktop/src-tauri/src/youtube/auth.rs#L486-L583)):
   - Window label `youtube-login-{attempt_id}`, title "YouTube Login", **`.incognito(true)`**, 520×680, centered, shared `USER_AGENT` and `BROWSER_ARGS`.
   - URL: `https://accounts.google.com/ServiceLogin?service=youtube&uilel=3&passive=true&continue=…youtube.com/signin?action_handle_signin=true&app=desktop&next=https://www.youtube.com/`.
   - `on_page_load(Finished)`: if the URL is on `www.youtube.com`, `youtube.com` or `m.youtube.com` and the path does not start with `/signin`, `/ServiceLogin`, `/channel_switcher`, `/select_site` or `/logout`, it spawns a task (**off the WebView2 UI thread**, see [§17](#17-gotchas--maintenance-notes)) that reads `cookies_for_url("https://www.youtube.com")`, filters them through `ALLOWED_COOKIES`, and resolves once `has_required_cookies` is true.
   - Required pair: (`SAPISID` or `__Secure-3PAPISID`) **and** (`SID` or `__Secure-3PSID`).
   - Closing the window → `LoginCancelled`. Cancel signal → `LoginCancelled`. 300 s → `Auth("Authentication timeout (5 minutes).")`. The window is closed afterwards in every case.
3. `authenticate_from_cookies` ([auth.rs](../apps/desktop/src-tauri/src/youtube/auth.rs#L245-L300)), cancellable:
   - `GET https://www.youtube.com` with `Cookie` and `Accept-Language: en-US,en;q=0.9` through the `AUTH` gate. Merge `Set-Cookie`.
   - Extract from the page config: `INNERTUBE_API_KEY` (required), `INNERTUBE_CLIENT_VERSION` (default `2.20260101.00.00`), `DELEGATED_SESSION_ID` → `page_id` (Brand Accounts), `SESSION_INDEX` → `auth_user` (default `"0"`).
   - `POST /youtubei/v1/account/account_menu?key=…` with signed headers. It recursively finds `activeAccountHeaderRenderer`: `username` = `channelHandle` without `@`, or `accountName`; `channel_name` = `accountName`; `avatar_url` = `accountPhoto.thumbnails[0].url`.
4. Commit only if the generation is unchanged and the attempt was not cancelled: `store_auth` (errors propagate), reset `sends`, set auth, advance the generation, emit `youtube-auth-changed`.
5. `finish()` the attempt and `notify_waiters` on `login_finished`. On success, `resubscribe_all_channels` restarts every poller with the new identity, and the command returns `true`. Cancellation returns `false`. Errors after a cancel are swallowed as `false`.

`youtube_cancel_login(attempt_id)` raises `cancelled_through` to `max(current, id)` and fires the cancel sender if that attempt is active.

```mermaid
sequenceDiagram
    participant FE as Frontend
    participant L as youtube_login
    participant WV as youtube-login-ID (incognito)
    participant YT as youtube.com
    FE->>L: youtube_login(id)
    L->>WV: open ServiceLogin
    WV-->>L: page Finished on youtube.com (post-login path)
    L->>WV: cookies_for_url (spawned task)
    L->>WV: close
    L->>YT: GET / (ytcfg) and account_menu
    L-->>FE: youtube-auth-changed, true
    FE->>L: youtube_cancel_login(id) (optional)
```

### 5.2 Request signing (`apply_auth_headers`)

| Header | Value |
| :--- | :--- |
| `Cookie` | Allowlisted cookies sorted by name, `k=v; …` |
| `Authorization` | Space-joined `SAPISIDHASH <ts>_<sha1>` (from `SAPISID`, falling back to `__Secure-3PAPISID`), `SAPISID1PHASH …` (from `__Secure-1PAPISID`), `SAPISID3PHASH …` (from `__Secure-3PAPISID`). Each hash is `SHA1("{ts} {value} https://www.youtube.com")` in lowercase hex |
| `Origin`, `X-Origin` | `https://www.youtube.com` |
| `Referer` | `https://www.youtube.com/` |
| `X-Goog-AuthUser` | `auth_user` |
| `X-Goog-PageId` | `page_id`, if present |

InnerTube calls also send `X-YouTube-Client-Name: 1` and `X-YouTube-Client-Version`, and the body `context.client = { clientName: "WEB", clientVersion, hl: "en", gl: "US", visitorData? }`.

### 5.3 Startup restore (`youtube_restore_auth`)

Spawned from [lib.rs](../apps/desktop/src-tauri/src/lib.rs#L325-L328) and also invocable from the frontend.

- If a restore is already running, it only `notify_one`s `retry_restore` (skipping the current sleep) and returns.
- It stops if the generation is not `0` (a login or logout already happened) or if no valid file exists.
- **The user is not marked signed in until validation succeeds.** Unlike Twitch and Kick, nothing is placed in `state.auth` up front.
- Attempts happen at delays of 0, 5, 15, 30 and 60 s. Each waits for the `AUTH` gate, then calls `validate_stored_auth`:
  - `GET /` with signed headers. 401 → `AuthExpired`. Other non-2xx → `Http`. Missing `INNERTUBE_API_KEY` → `Auth`, which keeps credentials.
  - `account_menu` with the same parsing as login. Changed profile or cookies → `changed = true`.
- `lock_startup_auth` waits for any active login to finish and requires generation `0`. Then `apply_restore`:
  - `Ok(changed)`: persist if changed (save errors are only logged), set auth.
  - `Err(AuthExpired)`: delete the file.
  - Any other error: try the next delay. After the last attempt it gives up silently and keeps the file.
- On a conclusive result: advance the generation, emit `youtube-auth-changed`, emit `youtube-auth-expired` if the session is now empty, and resubscribe all pollers.

### 5.4 Cookie rotation

There are no tokens to refresh. Google rotates cookies through `Set-Cookie`. `merge_set_cookie_headers` accepts only allowlisted names with non-empty values and reports whether anything changed. Rotations are applied from: login/validation home pages, `account_menu`, private polls (only when a `Set-Cookie` header is present), account-panel requests, send and subscribe responses.

`apply_cookie_rotation` requires the current generation (and the current poller identity when called from a poller). If cookies changed, it persists them (errors only logged) and **advances the generation**.

### 5.5 Logout & revocation

`youtube_logout`: clear `sends` and `auth`, advance the generation, emit `youtube-auth-changed { authenticated: false }`, delete the file, resubscribe all pollers (public mode). The Google session is not signed out remotely. The cookies only lived in the incognito WebView, which is gone.

`revoke_auth_for_task(generation, task?)` runs when a signed request returns **HTTP 401 or a JSON `error.status == "UNAUTHENTICATED"`** (`read_authenticated_json`). It does the same as logout, plus `youtube-auth-expired`, but only if the generation (and the task identity, if given) still match.

### 5.6 Failure modes

| Condition | Behavior |
| :--- | :--- |
| 401 / `UNAUTHENTICATED` on a signed request | Revoke (if generation is current) |
| 403 without that signal, 5xx, transport errors | Credentials kept; error returned |
| 429 | Gate cool-down ([§7](#7-native-chat--sending)); credentials kept |
| Home page without `INNERTUBE_API_KEY` during restore | Retried; credentials kept |
| Window closed / cancel / 5 min | `youtube_login` → `false` or timeout error |
| Concurrent login | "already in progress" |
| Clearing the file fails | `youtube-auth-storage-error` |

## 6. Native Chat — Reading

### Subscription sync (`update_youtube_subscriptions`)

`youtube_set_channels(channels: string[])` takes **video IDs**. They are trimmed and filtered to 11 chars of `[A-Za-z0-9_-]` (case-sensitive). The sync is **incremental**, unlike Twitch and Kick:

- Videos no longer desired: send shutdown, drop their `send_contexts` and `pending_subscriptions`.
- Desired videos with a live task (shutdown receiver not closed): kept.
- Missing or dead tasks: clear the context and `start_poller` (a new `identity`).

`resubscribe_all_channels` replaces **every** poller (used on login, logout, revocation and restore) and clears all contexts and pending subscriptions.

### Bootstrap (`bootstrap_live_chat_http`)

1. `GET https://www.youtube.com/watch?v={id}` with `Accept-Language: en-US,en;q=0.9` through the `READ` gate (fails fast while throttled). Signed only when `auth` is passed.
2. Public request with `ytInitialPlayerResponse.playabilityStatus.status == "LOGIN_REQUIRED"` → `LoginRequired`.
3. `extract_live_chat_bootstrap`:
   - Page config: `INNERTUBE_API_KEY`, `INNERTUBE_CLIENT_VERSION`, `VISITOR_DATA`.
   - `channel_id` from `videoDetails.channelId`. It must start with `UC` and have at least 12 chars.
   - The chat node is `continuationContents.liveChatContinuation`, or the first `liveChatRenderer` found anywhere in `ytInitialData`.
   - **No chat node**, player status `OK` and a `videoId` present → `disabled: true` (chat turned off). Otherwise `None` → `Chat("Failed to initialize YouTube live chat")`.
   - Continuation: the first of `continuations[].{invalidation,timed,liveChatReplay,reload}ContinuationData.continuation`. Fallback: `header…sortFilterSubMenuRenderer.subMenuItems[0].continuation.reloadContinuationData.continuation`.
   - `initial_delay` = that entry's `timeoutMs` (at least 1,000), or 0.
   - `send_params` from `actionPanel.liveChatMessageInputRenderer…sendLiveChatMessageEndpoint.params`, or any `sendLiveChatMessageEndpoint.params`.
   - `subscribe_params` from a `subscribeEndpoint` whose `channelIds` is exactly `[channel_id]`.

### Poller (`spawn_channel_poller`)

```mermaid
stateDiagram-v2
    [*] --> PublicBootstrap
    PublicBootstrap --> PrivateBootstrap: LoginRequired and signed in
    PublicBootstrap --> Retry: error or missing continuation
    PrivateBootstrap --> Revoked: AuthExpired (current generation)
    PrivateBootstrap --> Retry: other error
    PublicBootstrap --> Disabled: chat disabled
    PrivateBootstrap --> Disabled: chat disabled
    PublicBootstrap --> Connected: continuation
    PrivateBootstrap --> Connected: continuation
    Connected --> Connected: poll, emit, wait timeoutMs
    Connected --> Retry: poll error or no next continuation
    Connected --> Revoked: AuthExpired on private poll
    Retry --> PublicBootstrap: backoff 2,4,8,16,30 s
    Disabled --> [*]
    Revoked --> [*]: all pollers restarted
```

- **Outer loop:** bootstrap publicly. If the result is `LoginRequired` and the user is signed in, bootstrap again with cookies (`private = true`), and store its context in `send_contexts`. Errors or a missing continuation → emit `reconnecting`, sleep `backoff_secs` (starting at 2, doubling, capped at 30), retry. `disabled` → emit `disabled` and **exit** the task. Success → emit `connected` and sleep `initial_delay`.
- **Inner loop:**
  1. `POST /youtubei/v1/live_chat/get_live_chat?key=…` with body `{ context, continuation }`. **`visitorData` is omitted when empty** (InnerTube rejects `null`). Account headers are sent **only when `private`**. The request waits on the `READ` gate (`wait = true`).
  2. Private poll → `AuthExpired`: revoke if the generation is current, otherwise break and rebootstrap.
  3. **Account panel** (public chat, signed in, poll OK). Runs on the first poll, when a panel retry is due, or when the public action panel changed. `account_panel` = signed bootstrap + one signed poll. On success: apply cookie rotation, reset failures, clear the pending subscription if the personalized panel is no longer `subscribers_only`, schedule the next check from `eligibility_delay` (60 s if the subscription is under 5 min old, 120 s under 15 min, 300 s after that) while pending. On `AuthExpired`: revoke. Other errors: retry after 30, 60, 120, then 300 s.
  4. Private poll with `Set-Cookie` → cookie rotation.
  5. Metadata source = panel response if present, otherwise the public poll. When `private`, or a panel exists, or the user is signed out, it updates `send_params`, emits `youtube-chat-restriction` when it differs from the last one, and emits `youtube-emotes` once per bootstrap or panel refresh (also filling `emote_ids`).
  6. Ticker items → `youtube-ticker-item`, deduplicated by ID for the task's lifetime.
  7. Messages → deduplicated against the last `MAX_SEEN_IDS = 500` IDs.
  8. **Drip pacing:** on the first poll or with one or fewer new messages, emit all at once. Otherwise emit one every `clamp(timeoutMs / n, 40, 500)` ms.
  9. No next continuation → `reconnecting` and rebootstrap. Otherwise reset the backoff to 2 s and sleep the rest of `timeoutMs`. The deadline includes the time spent dripping.

`timeoutMs` comes from the continuation, at least 1,000 ms, default 3,000 ms. Every emit happens under `lock_current_task`, so a replaced poller stops publishing at once.

### Parsing (`parse_single_item`)

Only `addChatItemAction.item` renderers are parsed:

| Renderer | `youtube_meta` | Notes |
| :--- | :--- | :--- |
| `liveChatTextMessageRenderer` | — | Dropped if empty |
| `liveChatPaidMessageRenderer` | `{ kind: "superchat", amount }` | `purchaseAmountText` |
| `liveChatPaidStickerRenderer` | `{ kind: "supersticker", amount }` | Empty message |
| `liveChatMembershipItemRenderer` | `{ kind: "membership", header }` | `headerPrimaryText`, falling back to `headerSubtext` |

- `display_name` = `authorName.simpleText` (default `"YouTube User"`). `username` = the same without a leading `@`.
- `timestamp_ms` = `timestampUsec / 1000`, falling back to now.
- Badges: icon `OWNER` → `broadcaster`, `MODERATOR` → `moderator`, `VERIFIED` → `vip`, a custom thumbnail (membership) → `subscriber`.
- Color by role: broadcaster `#FACC15`, moderator `#60A5FA`, subscriber `#4ADE80`, vip `#38BDF8`, otherwise `#959595`.
- `runs`: text runs, and custom emojis whose thumbnail URL starts with `https://yt3.ggpht.com/`, `https://www.youtube.com/` or `https://fonts.gstatic.com/` become `Emote { code, url }`. Other emojis become text (the `emojiId`, which is the Unicode character for standard emoji).
- `channel` = the video ID. `platform: "youtube"`.

Deletions, bans, polls, banners and replay actions are ignored.

### Restrictions, ticker, emotes

- **Restriction** (`actionPanel`): `liveChatRestrictedParticipationRenderer` gives `restricted: true`. The mode comes from the message text: contains `subscriber` or `inscrit` → `subscribers_only`; `member`, `membro` or `sponsor` → `members_only`; otherwise `restricted`. `liveChatMessageInputRenderer` gives `restricted: false`.
- **Ticker** (`addLiveChatTickerItemAction` with `durationSec > 0`): `liveChatTickerPaidMessageItemRenderer` → `superchat`. Amount from `amount`, falling back to the inner `purchaseAmountText`; author and message from the inner renderer. `liveChatTickerPaidStickerItemRenderer` → `supersticker`. `accentColor` = ARGB `startBackgroundColor` → `#RRGGBB` (default `#F59E0B`). `fullDurationSec` is at least `durationSec`. The avatar must pass the URL allowlist.
- **Emotes:** from `liveChatContinuation.emojis` or `emojiPickerRenderer.emojis`. Only custom, unlocked emojis with a shortcut and an allowlisted URL are kept, unique by code. `isChannel` is true if the emoji ID appears in a picker category whose ID starts with `UC` or that uses `useAlphaIndexing`, or if the emoji ID itself starts with `UC`.

## 7. Native Chat — Sending

`youtube_send_message(videoId, message) -> YouTubeSendReceipt` ([chat.rs](../apps/desktop/src-tauri/src/youtube/chat.rs#L1352-L1458)):

1. Validate the video ID. Trim the text: empty → `Validation`; more than **200 chars** → `Validation("Message exceeds 200 characters")`.
2. Requires auth (`Auth("Not authenticated with YouTube")`). Capture the generation.
3. Context = `send_contexts[videoId]`. If it has no `send_params`, run a fresh signed bootstrap (`AuthExpired` → revoke). Disabled → `Chat("Live chat is disabled")`. No params → `Chat("Sending messages is not available in this chat")`.
4. Body: `{ context, params, clientMessageId: uuid v4, richMessage: { textSegments } }`. `build_rich_message_segments` splits the text on whitespace and turns words that match a known emote code into `{ emojiId }` segments; everything else stays in `{ text }` segments.
5. Guards under the current generation (a changed generation → `Throttled`):
   - `WRITE` gate blocked → `Throttled`.
   - `Sends::reserve`: **one send per second across all videos**, and the **same trimmed text (SHA-256) to the same video within 5 s** is rejected (`Throttled`). Memory only.
6. `POST /youtubei/v1/live_chat/send_message?key=…` through `WRITE` (no waiting). 429 → cooldown + `Throttled`.
7. `read_chat_response`: `AuthExpired` → revoke. Otherwise apply cookie rotation.
8. `parse_send_confirmation`: a top-level `error` → `Chat(error.message)`. Action error texts (`liveChatErrorMessageRenderer.errorText`, `liveChatPlaceholderItemRenderer.message`) → `Chat(text)`. The first `liveChatTextMessageRenderer` becomes `receipt.message`. If there is none, `message: null` (acknowledged only).
9. The command maps `Throttled` to `WriteCooldown(ms)` while the `WRITE` gate still has time left. It serializes as `{ "youtubeWriteCooldownMs": ms }`.

**Rate gates** (`limits.rs`): three static gates, `READ`, `AUTH` and `WRITE`. When a response is 429, the gate is blocked for `Retry-After` (seconds or an RFC 2822 date) or, without it, for 30, 60, 120, then 300 s by consecutive failures. A delay is only ever extended, never shortened. A success outside a cooldown resets the failure count. `wait` sleeps in chunks of up to 1 h. Writes are **never retried automatically**.

**Frontend contract:** the native chat inserts an optimistic row with a local ID. A receipt with `message` replaces it with the server message. `message: null` clears the pending style and leaves the row to be reconciled when the poll echoes it. On failure only that local ID is rolled back. A `youtubeWriteCooldownMs` error disables send and subscribe in all YouTube chats for that long while drafts stay editable.

## 8. Additional Features

### Subscribe to channel (`youtube_subscribe_channel`)

Used by the "Subscribe" pill in subscribers-only chats.

1. Requires auth. Context = cached, or a fresh signed bootstrap when `channel_id` is missing.
2. `POST /youtubei/v1/subscription/subscribe?key=…` with `{ context, channelIds: [channel_id], params }`. `params` = the discovered `subscribe_params` for that exact owner, or the built-in `EgIIAhgA`.
3. Goes through `WRITE` (cooldown mapping as for send). A changed generation → `Throttled`. A JSON `error.status` → `Chat(message)`.
4. On success, if a poller exists: clear its context, add `pending_subscriptions[videoId] = now`, and **restart that poller**. The account-panel eligibility checks then detect when YouTube unlocks the chat, which can take several minutes.

### Live detection, suggestions, search (`api.rs`, `parser.rs`)

| Command | Behavior (summary) |
| :--- | :--- |
| `youtube_check_channels_status(channels)` | Batch live status by handle, channel, or video ID: two-phase scraping (`/@handle/live` gate, then `/streams` with Home "Live Now" fallback), global semaphore of 4, 45 s TTL cache |
| `youtube_resolve_live_id(channelOrHandle)` | Returns the live `videoId` or `null` |
| `youtube_get_suggested_streams(locale?, limit = 30)` | Locale-aware suggested live streams |
| `youtube_search_channels(query)` | Native channel search results |

These return `Result<_, String>` and do not use the auth session. Details: [youtube-live-architecture.md](youtube-live-architecture.md).

## 9. IPC Command Reference

All 12 are registered in [lib.rs](../apps/desktop/src-tauri/src/lib.rs#L219-L230).

| Command | Args | Returns | Notes |
| :--- | :--- | :--- | :--- |
| `youtube_login` | `attemptId: number` | `boolean` | `false` = cancelled or superseded |
| `youtube_cancel_login` | `attemptId: number` | `()` | Also cancels attempts that have not started yet |
| `youtube_logout` | — | `()` | |
| `youtube_get_auth_state` | — | `YouTubeAuthState` | |
| `youtube_restore_auth` | — | `()` | Also auto-spawned at startup |
| `youtube_set_channels` | `channels: string[]` (video IDs) | `()` | Incremental |
| `youtube_send_message` | `videoId: string, message: string` | `YouTubeSendReceipt` | May reject with `{ youtubeWriteCooldownMs }` |
| `youtube_subscribe_channel` | `videoId: string` | `()` | Same cooldown mapping |
| `youtube_check_channels_status` | `channels: string[]` | `YouTubeChannelStatus[]` | String errors |
| `youtube_resolve_live_id` | `channelOrHandle: string` | `string \| null` | |
| `youtube_get_suggested_streams` | `locale?: string, limit?: number` | `YouTubeSuggestedStream[]` | |
| `youtube_search_channels` | `query: string` | `YouTubeSearchResult[]` | |

## 10. Event Reference

| Event | Payload (camelCase unless noted) | Emitted when | Consumed by |
| :--- | :--- | :--- | :--- |
| `youtube-auth-changed` | `{ authenticated, username, avatarUrl }` | Login, logout, revoke, restore result | `useYoutubeAuth.ts` |
| `youtube-auth-expired` | `null` | Revocation; restore found an expired session | `useYoutubeAuth.ts` |
| `youtube-auth-storage-error` | `null` | Auth file could not be deleted | `useYoutubeAuth.ts` |
| `youtube-connection-state` | `{ channel: videoId, state: "connected" \| "reconnecting" \| "disconnected" \| "disabled" }` | Poller transitions | `useYoutubeChat.ts` |
| `youtube-chat-message` | `YouTubeChatMessage` (**snake_case**) | Each new message (dripped) | `useYoutubeChat.ts`, `useUnifiedChat.ts` |
| `youtube-chat-restriction` | `{ channel, restricted, mode?, detail? }` | Panel changes | `useYoutubeChat.ts` |
| `youtube-ticker-item` | `YouTubeTickerItem` | New ticker ID | `useYoutubeChat.ts` |
| `youtube-emotes` | `{ channel, emotes: [{ code, emojiId, url, isChannel }] }` | Once per bootstrap or panel refresh | `useYoutubeChat.ts` |

## 11. Data Models

```text
YouTubeChatMessage (snake_case) {
  id, channel /* videoId */, username, display_name, message, timestamp_ms: i64,
  color, badges: string[], emotes: null,
  runs: ({ type: "text", content } | { type: "emote", code, url })[],
  youtube_meta?: { kind: "superchat"|"supersticker"|"membership", amount?, header? },
  platform: "youtube"
}
YouTubeSendReceipt { message: YouTubeChatMessage | null, channelName: string | null }
YouTubeTickerItem  { id, channel, kind, author, avatarUrl?, amount, message, runs,
                     durationSec, fullDurationSec, accentColor, receivedAtMs }
YouTubeAuthState   { authenticated, username, avatarUrl }
YouTubeAuthInfo    { cookies, username, channel_name?, avatar_url?, page_id?, auth_user }  // disk only
```

## 12. Error Model

`YouTubeError` serializes as its `Display` string, **except** `WriteCooldown(ms)`, which serializes as `{ "youtubeWriteCooldownMs": ms }`.

| Variant | Display |
| :--- | :--- |
| `Throttled` | `YOUTUBE_THROTTLED` |
| `WriteCooldown(u64)` | object, see above |
| `LoginRequired` | `Login required` (internal) |
| `Http` | `HTTP request failed: …` |
| `Auth(String)` | `Authentication failed: …` |
| `AuthExpired` | `YouTube session expired` |
| `LoginCancelled` | `YouTube login cancelled` |
| `Chat(String)` | `Chat error: …` |
| `Validation(String)` | `Validation error: …` |
| `Storage(String)` | `Storage error: …` |
| `Webview(String)` | `WebView error: …` |

## 13. External Endpoints

| Method | URL | Auth | Purpose |
| :--- | :--- | :--- | :--- |
| WebView | `https://accounts.google.com/ServiceLogin?service=youtube…` | user | Sign-in |
| GET | `https://www.youtube.com/` | cookies | ytcfg, validation |
| POST | `/youtubei/v1/account/account_menu?key=` | signed | Profile |
| GET | `/watch?v={id}` | public or signed | Chat bootstrap |
| POST | `/youtubei/v1/live_chat/get_live_chat?key=` | public or signed | Poll |
| POST | `/youtubei/v1/live_chat/send_message?key=` | signed | Send |
| POST | `/youtubei/v1/subscription/subscribe?key=` | signed | Subscribe |

## 14. Constants, Timeouts & Limits

| Name | Value | Where |
| :--- | :--- | :--- |
| `MIN_POLL_MS` / `DEFAULT_POLL_MS` | 1,000 / 3,000 ms | chat.rs |
| `MAX_MESSAGE_CHARS` | 200 | chat.rs |
| `MAX_SEEN_IDS` | 500 | chat.rs |
| Drip interval | 40–500 ms | chat.rs |
| Bootstrap backoff | 2 s doubling, cap 30 s | chat.rs |
| Eligibility checks | 60 / 120 / 300 s (by subscription age 0–5 / 5–15 / 15+ min) | chat.rs |
| Panel failure retry | 30, 60, 120, 300 s | chat.rs |
| 429 fallback | 30, 60, 120, 300 s per gate | limits.rs |
| Local send guard | 1 send/s per account; same text + video within 5 s | limits.rs |
| Restore retries | 0, 5, 15, 30, 60 s | commands.rs |
| Login timeout | 300 s | auth.rs |
| HTTP timeout | 15 s | auth.rs |
| Default client version | `2.20260101.00.00` | auth.rs, chat.rs |
| Default subscribe params | `EgIIAhgA` | chat.rs |
| `ALLOWED_COOKIES` | `SAPISID, APISID, HSID, SSID, SID, LOGIN_INFO, SIDCC, PREF, __Secure-1PSID, __Secure-3PSID, __Secure-1PAPISID, __Secure-3PAPISID, __Secure-1PSIDTS, __Secure-3PSIDTS, __Secure-1PSIDCC, __Secure-3PSIDCC` | auth.rs |

## 15. Security Considerations

- **Session cookies are full-account credentials.** Only the 16 allowlisted cookies are stored, written atomically, in the user config dir. They are not encrypted.
- Login is incognito, so no Google cookies leak into the main WebView2 profile, and each login can pick a different account or Brand Account.
- Public requests never carry account cookies. Only an explicit `LOGIN_REQUIRED`, the account panel, send and subscribe use them, which limits exposure and avoids personalizing the shared public feed.
- Revocation needs a conclusive signal (401 / `UNAUTHENTICATED`) **and** the current generation, so a late response from an old session cannot log out a new one.
- Video IDs are strictly validated before they reach URLs. Emote and avatar URLs must match the allowlist. Message length is capped at 200.
- The local guards (1/s, 5 s duplicate) reduce the risk of the account being flagged. They are not official limits.

## 16. Testing

32 Rust unit tests in the chat/auth files: `chat.rs` 18 (eligibility and panel delays, public polls without account headers, poll windows and initial delay, rotation and publication tied to the current poller, disabled-chat bootstrap, send receipts and errors, subscribe owner params, emotes and rich segments, colors, restrictions, ticker and ARGB, drip clamp, video ID, emote domains, renderers), `auth.rs` 8 (atomic storage, restore surviving connectivity and permission failures via local test servers, revocation only on explicit rejection, SAPISIDHASH, cookie filtering, Set-Cookie merge, post-login URL detection, account menu parsing), `state.rs` 3, `limits.rs` 3. `api.rs` and `parser.rs` have their own tests.

- Run `cargo check` and `bun run desktop:test:backend`.
- Frontend specs: `useYoutubeAuth.spec.ts`, `useYoutubeChat.spec.ts`, `useUnifiedChat.spec.ts`, `useLiveStatus.spec.ts`, `useChannelSearch.spec.ts`.

## 17. Gotchas & Maintenance Notes

1. **WebView2 STA deadlock.** `on_page_load` runs on the Windows UI thread. Calling `cookies_for_url` synchronously there freezes the window. It must run in `tauri::async_runtime::spawn` ([auth.rs](../apps/desktop/src-tauri/src/youtube/auth.rs#L530-L551)).
2. **Read only `https://www.youtube.com` cookies.** Mixing in `accounts.google.com` cookies would overwrite `.youtube.com` values with the same names.
3. **Never serialize `"visitorData": null`.** Omit the key.
4. **Bootstrap from `/watch`, not `/live_chat`.** The watch page reliably embeds the chat continuation.
5. **Video IDs are case-sensitive.** They key tasks, contexts, pending subscriptions and events.
6. **Every cookie rotation advances the generation.** In-flight work captured before the rotation then fails the generation check (for example, send returns `Throttled`). This is intended: stale cookies must not decide the session state.
7. **Restore never marks the user signed in early.** The UI may briefly show logged out until validation returns.
8. **A `disabled` chat ends the poller.** It restarts only on a later `youtube_set_channels` (dead task) or a resubscribe.
9. **Restriction modes depend on language heuristics** (`subscriber`/`inscrit`, `member`/`membro`/`sponsor`). Requests are pinned to `hl=en` to keep them stable.
10. **InnerTube is undocumented.** Endpoints, params and renderers may change without notice.

## 18. Discrepancies With Previous Docs

From the previous version of this file:

- The login window label is now **`youtube-login-{attemptId}`**, and login and cancel take an **`attemptId`**. Cancellation is monotonic (`cancelled_through`).
- "`subMenuItems[1]` returns 400; use `continuations[0]`": the code tries every continuation type first, then falls back to **`subMenuItems[0]`**.
- "Persisted atomically (`.tmp` → `rename`, `0600`)": the code uses `tempfile::NamedTempFile` + `sync_all` + `persist`.
- "Poll interval minimum 1s, no upper clamp" matches. The bootstrap backoff (2 → 30 s) and the `disabled` state that ends the task were not documented.
- Role color labels: the code maps the `VERIFIED` badge to `vip` (`#38BDF8`) and membership thumbnails to `subscriber` (`#4ADE80`).
- `youtube-connection-state`, `youtube-auth-storage-error` and the `WriteCooldown` error shape were missing from the event and error lists.

From [`src-tauri/README.md` §4](../apps/desktop/src-tauri/README.md) and [`architecture.md`](architecture.md): any description of a single `youtube-login` label, of a synchronous restore that pre-populates auth, or of polling with account cookies by default is outdated. Public-first polling plus a separate account panel is the current design.
