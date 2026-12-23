# Platform Integrations Overview (Twitch · Kick · YouTube)

A short comparison of how Multistream authenticates with and talks to each platform's chat. Each platform has a detailed document with the same 18-section structure:

- [Twitch](twitch-native-chat-architecture.md)
- [Kick](kick-native-chat-architecture.md)
- [YouTube](youtube-native-chat-architecture.md)

> [!IMPORTANT]
> Reflects the code as of 2026-12-14. The code in `apps/desktop/src-tauri/src/{twitch,kick,youtube}/` is the source of truth.

## At a glance

| | Twitch | Kick | YouTube |
| :--- | :--- | :--- | :--- |
| **Auth method** | OAuth Device Code flow | OAuth Authorization Code + PKCE (S256) + `state` | Incognito WebView → session cookies + `SAPISIDHASH` |
| **Secrets in binary** | `TWITCH_CLIENT_ID` | `KICK_CLIENT_ID` + `KICK_CLIENT_SECRET` | None (scrapes public `INNERTUBE_API_KEY`) |
| **Callback** | None (user enters code at twitch.tv/activate) | Website gateway → `multistream://kick-callback` deep link | WebView page load on `youtube.com` |
| **Credentials file** | `twitch_auth[_dev].json` (atomic) | `kick_auth[_dev].json` (not atomic) | `youtube_auth[_dev].json` (atomic, tempfile) |
| **Renewal** | Validate + refresh on 401; proactive reconnect every 3 h 30 m | Refresh on send 401/403 and at startup | `Set-Cookie` rotation; generation counter |
| **Logout ends on** | 400/401 from refresh | 400/401 from refresh | 401 or `UNAUTHENTICATED` |
| **Startup** | Sets auth at once, validates in background | Sets auth at once, validates in background | Validates first (5 retries), then sets auth |
| **Chat read protocol** | IRC over WebSocket | Pusher WebSocket (anonymous) | InnerTube HTTP polling per video |
| **Read needs login** | Yes | No | No (only `LOGIN_REQUIRED` videos) |
| **Channel key** | Lowercase login | `[slug, chatroom_id]` (resolved by frontend) | 11-char video ID (case-sensitive) |
| **Subscription change** | Full reconnect | Full reconnect | Incremental (per-video tasks) |
| **Reconnect** | 2^n s (cap 60 s) + jitter; reset after 60 s uptime | Same; immediate after Pusher key heal | 2 → 30 s backoff; poll every `timeoutMs` (≥1 s, default 3 s) |
| **Liveness** | 60 s heartbeat, dead after 360 s idle | `pusher:ping` every 120 s | Implicit (each poll) |
| **Send** | IRC `PRIVMSG` (+ reply tag) via mpsc queue | `POST api.kick.com/public/v1/chat` | `POST youtubei/v1/live_chat/send_message` |
| **Send rollback signal** | `twitch-chat-error` (NOTICE within 8 s, by channel) | Rejected IPC promise | Rejected IPC promise / `{ youtubeWriteCooldownMs }` |
| **Local rate guards** | JOIN pacing (350 ms, 20 per 10 s) | Subscribe pacing (150 ms) | 429 gates (READ/AUTH/WRITE), 1 send/s, 5 s duplicate block, 200 chars |
| **Backend message buffer** | 1,000 messages | None | None (500-ID dedup per poller) |
| **Message event** | `unified-chat-message` | `kick-chat-message` | `youtube-chat-message` |
| **Extras** | Followed live channels (Helix), native HLS URL (GQL + Usher) | Pusher key self-healing + `kick:check` CLI | SuperChat ticker, memberships, emotes, restrictions, 1-click subscribe, live discovery and search |
| **IPC commands** | 10 | 7 | 12 |

## Shared patterns

- **Rust owns every network call** to auth and chat endpoints, using `reqwest` with `rustls` (needed for Cloudflare on Kick and consistent everywhere else).
- **Config dir layout:** `dirs::config_dir()/multistream/`, with a `_dev` suffix in debug builds so dev sessions never touch production credentials.
- **Errors serialize as plain strings** to the frontend (YouTube's write cooldown is the one object-shaped exception).
- **Reply IDs** (Twitch, Kick) are validated as 1–128 chars of `[A-Za-z0-9_-]` that do not start with `local-`.
- **Optimistic UI** lives in the frontend. The backend only confirms (YouTube receipt) or signals rejection (Twitch event, Kick and YouTube promise rejection).
- **Refresh races** are serialized: a refresh lock plus a "token already changed?" check on Twitch and Kick, and an auth generation counter on YouTube.

## Known inconsistencies worth tracking

- Kick's frontend listens for `kick-chat-error`, but the backend never emits it.
- Kick writes credentials and the Pusher cache non-atomically, unlike Twitch and YouTube.
- Twitch's chat event is named `unified-chat-message` despite being Twitch-only.
- Twitch and Kick restart the whole socket on any channel change. YouTube diffs its tasks.
- Credentials are stored as plain JSON on all three platforms.
