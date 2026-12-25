# Multistream

## Overview

Multistream is a cross-platform desktop application that enables power users to watch multiple live streams (Twitch, Kick, YouTube) simultaneously, featuring an integrated real-time chat interface. The full operational map is [docs/architecture.md](docs/architecture.md).

A primary, ongoing mission of the project is to eliminate the need for users to open a web browser to discover, verify, and import streams. Initially, adding broadcasts was a fragmented, manual process—users had to navigate to Twitch, Kick, and YouTube across multiple browser tabs, search for channels, verify who was online, and copy-paste URLs into the app. Since December 2025, Multistream has evolved to bring this entire workflow natively inside the desktop client: automated background status detection, multi-platform search, channel suggestions, and single-click extension deep linking, ensuring users never have to leave the app to discover and manage their live broadcasts.

### Core Objectives & Philosophy

- **Privacy by Design:** 100% local processing. No middleman servers, no data collection, and no telemetry. Never introduce third-party tracking or cloud analytics.
- **Direct Connections:** Streams and chat use direct connections (e.g., standard iframes, WebSocket) to official platforms.
- **Lightweight & Performant:** Built with Tauri and Rust to maintain incredibly low memory usage and high performance compared to traditional Electron apps. Keep dependencies minimal.
- **Zero-Browser Workflow:** Everything required to discover, verify, search, and watch live streams must be available directly within the desktop application, removing any need for manual browser tab hunting.
- **Local AI Transcription:** Real-time translation and transcription must remain 100% local, offline, and free, powered by Whisper.cpp on the CPU. Do not integrate paid cloud AI APIs for this feature.

## Hard Rules

- AVOID unnecessary comments. Match the surrounding file's conventions: naming, comment density, module structure. Comments explain why, never restate what.
- NEVER run the backend or frontend manually. The human is already doing this.
- NEVER run standard 'cargo test' (it is extremely slow). ALWAYS test rust backend changes by running 'cargo check', and if you modify any business logic or important commands, run 'bun run desktop:test:backend'.
- ALWAYS test desktop UI/frontend changes using the **Tauri MCP** (`driver_session` → `start` on `127.0.0.1:9223`, then `webview_screenshot` / `webview_interact` / `webview_execute_js`) instead of Playwright MCP. This requires the Tauri dev app (`bun run desktop:tauri:dev`) to be running with `tauri-plugin-mcp-bridge` (active in debug builds); never start it yourself — if `driver_session` cannot connect, inform the user that the dev app must be running so they can start it.
- ALWAYS follow the current design system and minimalist aesthetics of the application. Do not invent new visual patterns, do not introduce jarring colors, and strictly respect the dark/neutral color palette (e.g., bg-[#0f1115], text-gray-400) used across the app.
- ALWAYS profile before suggesting architectural performance changes. Do not recommend virtualization, caching, memoization, background workers, or other advanced optimizations unless there is evidence they address the actual bottleneck.
- NEVER write a text hardcoded ALWAYS write following i18n pattern (on frontend)
- ALWAYS validate changes according to scope: UI/interface changes require running 'bun run desktop:typecheck'; logic/composable changes require running both 'bun run desktop:typecheck' and unit tests.

## Local Agent Skills

This repository contains custom, specialized skills for AI Agents located in the `.agents/skills/` directory. **ALWAYS** invoke and read these local skills when working on the respective domains:

- **[`multistream-desktop-frontend`](.agents/skills/desktop-frontend/SKILL.md)**: Pragmatic architecture guide, TypeScript types, Composables, Vue 3 components, i18n, and tests for the desktop app (`apps/desktop/src/`).
- **[`multistream-desktop-backend`](.agents/skills/desktop-backend/SKILL.md)**: Pragmatic architecture guide, IPC command patterns, Tokio async concurrency, error handling, security, and unit testing guidelines for the Multistream Tauri 2 Rust backend in `apps/desktop/src-tauri/`.
- **[`multistream-website`](.agents/skills/website/SKILL.md)**: Pragmatic architecture guide, Astro SSG setup, Tailwind CSS v4 styling, i18n, Deep Link Gateway, and dynamic GitHub release links for the website (`apps/website/`).
- **[`multistream-desktop-frontend-testing`](.agents/skills/desktop-frontend-testing/SKILL.md)**: Comprehensive guide, AAA pattern, Tauri IPC mocking, fake timers, and best practices for writing unit tests in `apps/desktop/src/`.
- **[`multistream-graveyard`](.agents/skills/graveyard/SKILL.md)**: Explains the Multistream Graveyard mechanism, how it works, and why it is necessary to prevent WebView IPC crashes.
- **[`multistream-adding-language`](.agents/skills/adding-language/SKILL.md)**: Guides agents and developers through the exact process of adding a new language to the Multistream application.
- **[`multistream-critical-edge-case-analysis`](.agents/skills/critical-edge-case-analysis/SKILL.md)**: Rigorous, egoless methodology for auditing business logic, identifying hidden edge cases, questioning assumptions, remediating logic flaws, and authoring bulletproof unit tests (AAA pattern) across Multistream.
- **[`multistream-code-structure-standards`](.agents/skills/code-structure-standards/SKILL.md)**: Rigorous, judgment-driven refactoring protocol for TypeScript, Vue, and Rust in Multistream. Applies Clean Code, DRY, and readability rules with objective triggers, explicit exceptions, and mandatory proof that behavior didn't change.
- **[`multistream-local-qa`](.agents/skills/local-qa/SKILL.md)**: Deterministic local E2E regression and benchmark workflow (`bun run desktop:qa`) talking directly to `tauri-plugin-mcp-bridge`, with structured JSON reporting and failure diagnostics in `qa-failures/`.

## Technology stack

- **Desktop Framework:** Tauri 2 (Rust core, IPC bridge, capabilities ACL)
- **Frontend App:** Vue 3 (Composition API, `<script setup>`), Vite, TypeScript
- **Component Primitives & Icons:** Reka UI (headless), Lucide Icons, Tailwind CSS v4
- **State & Reactivity:** VueUse (`createSharedComposable`, `useStorage`), LocalStorage
- **Internationalization:** vue-i18n v11 (10 locales), custom CLI automation
- **Backend Systems:** Rust (Tokio async runtime, Reqwest with rustls-tls, CPAL audio loopback)
- **Native Sidecars:** Whisper.cpp (`whisper-cli`), Streamlink, FFmpeg
- **Landing Website:** Astro 7 (SSG, zero-JS default), Tailwind CSS v4, Vercel
- **Browser Extension:** Manifest V3 (Chromium Service Worker & Gecko background scripts)
- **Testing & QA:** Vitest (AAA pattern), Cargo Nextest, Lighthouse CI
- **Monorepo & Tooling:** Bun workspaces, Oxlint, ESLint, Prettier, Husky, Commitlint

## Development

### Commands

| Action                  | Command                              |
| :---------------------- | :----------------------------------- |
| **Dev (Tauri)**         | `bun run desktop:tauri:dev`          |
| **Build (Tauri)**       | `bun run desktop:build:tauri`        |
| **Tests (Frontend)**    | `bun run desktop:test`               |
| **Tests (Frontend Single)** | `bun run desktop:test -- <filename>` |
| **Tests (Backend)**     | `bun run desktop:test:backend`       |
| **Coverage**            | `bun run desktop:test:coverage`      |
| **Local QA (Desktop)**  | `bun run desktop:qa`                 |
| **Local QA (JSON)**     | `bun run desktop:qa:json`            |
| **Local QA (Baseline)** | `bun run desktop:qa:baseline`        |
| **Type Check**          | `bun run desktop:typecheck`          |
| **Linting**             | `bun run lint`                       |
| **i18n Check**          | `bun run i18n:check`                 |
| **i18n Test**           | `bun run i18n:test`                  |
| **i18n CLI**            | `bun run i18n <get|set|del|batch>`   |

## Architecture & Conventions

- The project structure is split into three main parts:
  - `apps/desktop/src/`: Vue frontend for the Desktop App.
  - `apps/desktop/src-tauri/`: Rust backend for the Desktop App.
  - `apps/website/`: Astro-based static landing page for the product.

### Frontend Structure (`apps/desktop/src/`)

_(See [`multistream-desktop-frontend`](.agents/skills/desktop-frontend/SKILL.md) for full guide)_

- `components/`: UI components (primitives, chat, streams, dialogs).
- `composables/`: Shared reactive logic (favorites, live status, stream management).
- `lib/`: Utility functions and URL parsers.
- `config/`: Platform and API configurations.
- `i18n/`: Internationalization setup and locale files.

### Backend Structure (`apps/desktop/src-tauri/`)

_(See [`multistream-desktop-backend`](.agents/skills/desktop-backend/SKILL.md) for full guide)_

- `src/`: Rust backend source code.
  - `audio/`: System audio loopback capture logic and transcription pipeline/sidecar management.
  - `core/`: Scripts and assets injected into WebViews (e.g., keyboard shortcuts) or handled internally.
  - `kick/`: Kick API integration, OAuth flows, and WebSocket chat subscriptions.
  - `twitch/`: Twitch API integration and IRC chat connections.
  - `recording/`: Logic for capturing and recording streams/VODs.
  - `youtube/`: YouTube live discovery, multi-stream suggestions, Google session management, and native live chat.
  - `models.rs`: Shared data structures and serialization models.
  - `main.rs`: Application entry point.
  - `lib.rs`: Main Tauri Builder setup, plugins initialization, and IPC commands registration.
- `binaries/`: Pre-compiled external sidecar binaries (e.g., `whisper.cpp`) required by the app.
- `capabilities/`: Tauri 2 security configurations defining granular permissions and accessible commands for the frontend.
- `icons/`: Application icons for different platforms and sizes.

### Landing Page (`apps/website/`)

_(See [`multistream-website`](.agents/skills/website/SKILL.md) for full guide)_

- **Framework:** Built with Astro (Static output mode).
- **Design:** Minimalist, using Tailwind CSS v4.
- **i18n:** Supports multiple languages (e.g., `/en/` and `/pt-br/`).
- **Deployment:** Deployed on Vercel.
- **Analytics:** Uses `@vercel/analytics` and `@vercel/speed-insights` native components directly in `Layout.astro`.
- **Dependencies:** Relies on the root `package.json` for some types (like `@vue/tsconfig`). CI must always run `bun install` at the root before building the `website/` directory.

### Testing

- **Unit/Integration:** Implemented using `vitest` in the `apps/desktop/src/` directory.
  - **Pattern:** Always structure unit tests using the AAA (Arrange, Act, Assert) pattern. Clearly separate the phases in every test case using explicit comments: `// Arrange`, `// Act`, and `// Assert`.
- **Desktop UI Verification:** Performed live against the running Tauri app via **Tauri MCP** (`driver_session`, `webview_screenshot`, `webview_interact`, `webview_execute_js`).
- **Local E2E Regression & Benchmarks (`scripts/qa/`):** Deterministic zero-token regression suite (`bun run desktop:qa`) connecting directly via WebSocket to `tauri-plugin-mcp-bridge` (`127.0.0.1:9223`). Supports `--attach`, `--isolated`, `--online`, `--json`, and `--save-baseline`, saving structured reports and failure screenshots to `qa-failures/`. See [`scripts/qa/README.md`](scripts/qa/README.md).

### Git

- **Git Hooks & Background Tasks (CRITICAL):** `husky` is configured for pre-commit and pre-push hooks to enforce code quality. These take ~60 seconds to run.
  - ALWAYS execute one commit at a time.
  - If a terminal command is sent to the background as a task (e.g., `git commit`), you MUST STOP calling tools, end your turn, and wait for the system's asynchronous `<SYSTEM_MESSAGE>` with the task's final exit code before proceeding. 
  - NEVER queue up sequential git commands blindly. NEVER assume a background task succeeded just because it didn't throw a synchronous error.
- **Git Commits:**
  - Follow the **Conventional Commits** specification.
  - **Format:** `<type>(<optional scope>): <description>` (e.g., `feat(ui): add share dialog`).
  - **CLI Multiline:** When writing commit messages with bodies via the command line (`git commit -m "..."`), use `` `n`n `` to create a blank line between the subject and the body to satisfy commitlint rules. **Only add a body if additional context or explanation is necessary.**
  - **Allowed Types:** `feat`, `fix`, `chore`, `style`, `refactor`, `test`, `ci`, `perf`, `debug`.
  - **Case Convention:** Use lowercase for the type, the optional scope, and the start of the description (e.g., `feat: watch timer...` instead of `feat: Watch timer...`).
  - **No Trailing Period:** Do not end the commit subject line with a period.
  - **Breaking Changes:** Append `!` to the type/scope (e.g., `fix!: prevent xss...`).
- **Pull Requests (GitHub CLI):** When creating a Pull Request via GitHub CLI (`gh pr create`), ALWAYS use the structure from [`.github/pull_request_template.md`](.github/pull_request_template.md) as the template/base for the PR body (filling in Description, Key Changes, Release Impact, Test Plan, and Notes).
- **State Management:** Leverage Vue's Composition API and Composables located in `apps/desktop/src/composables/`.
- **Code Style:** Prioritize clarity and maintainability. Use early returns to minimize `if/else` nesting and extract duplicated logic into reusable helpers to keep the codebase DRY.

### Performance Philosophy

> Make it work. Make it simple. Measure. Then optimize only if the measurements justify it.

- Prefer simple, maintainable solutions over complex optimizations.
- Never optimize based on assumptions.
- Every performance optimization must solve a measured bottleneck.
- If an optimization significantly increases complexity, its measurable benefit must clearly outweigh its maintenance cost.

### Important Observations & Environment Context

- **Platform Architectures & Integrations (Twitch, Kick, YouTube, Custom):**
  - **Platform Capabilities Matrix:**
    | Platform | Stream | Chat Read | Chat Send | Chat Protocol | Live Status Detection | Desktop Push Notifications | Graveyard Required |
    | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
    | **Twitch** | Official Iframe / Native HLS (Experimental) | ✅ Native | ✅ Native | IRC over WebSocket | GQL / API | ✅ Supported | ✅ Yes (Iframe) / ❌ No (HLS) |
    | **Kick** | Official Iframe / Native HLS (Experimental) | ✅ Native | ✅ Native | Pusher WebSocket (+ Centrifugo fallback) | HTTP + Cloudflare bypass | ✅ Supported | ✅ Yes (Iframe) / ❌ No (HLS) |
    | **YouTube** | Official Iframe | ✅ Native on desktop, iframe on web | ✅ Native on desktop with login | InnerTube HTTP polling on desktop | Local 2-Phase Scraping | ❌ Disabled (CDN drift) | ✅ Yes |
    | **Custom** | Embed URL (Iframe) | ❌ None | ❌ None | None | None (Embed URL only) | ❌ Disabled | ❌ No (Immediate GC) |

  - **Twitch Integration:**
    - **Chat Protocol:** Twitch uses standard IRC connections.
    - **Unified Chat (`useUnifiedChat.ts`):** The view is read-only and combines Twitch, Kick, and YouTube messages from the active tab. Keep send controls in the individual chat views. Use platform plus channel as the feed identity, with case-insensitive Twitch and Kick names and exact YouTube video IDs.
    - **Native Individual Chat (`TwitchNativeChat.vue`):** Supports sending messages via `twitch_send_message` IPC.
    - **Optimistic UI & Smart Rollback:** Messages sent are optimistically injected with `isPending=true`. If the Rust IRC client receives a `NOTICE` (error) from Twitch, it emits a `twitch-chat-error` event. The frontend intercepts this, removes the pending message, restores the user's input text, and displays a toast. Never wait for a server round-trip to render user messages.
    - **Optimistic Deletion Strategy:** When rolling back an optimistic message (e.g., in `removeLastLocalMessage`), always iterate the message list from the **end to the beginning** (reverse scan) to ensure the _most recently_ sent pending message is targeted.

  - **Kick Integration:**
    - **TLS Fingerprinting & Cloudflare:** Kick is aggressively protected by Cloudflare. Frontend requests will fail CORS and fingerprint checks. All authentication and HTTP requests **must** be routed through the Rust backend.
    - **Reqwest Config (CRITICAL):** By default, `reqwest` uses Windows native Schannel TLS (`native-tls`) whose fingerprint is blocked by Cloudflare (403 Forbidden). **Always** configure `reqwest` to use `rustls` globally: `reqwest = { version = "0.12", default-features = false, features = ["rustls-tls", "stream"] }`.
    - **OAuth Flow:** The Kick OAuth callback requires strict validation of both the `code` and `state` parameters to prevent CSRF spoofing. If `code` is missing, the backend must return an HTTP 400 error page.
    - **Two-Step Chat Protocol:** Kick chat does not use IRC. The backend must first fetch the `chatroom_id` and `broadcaster_user_id` via an HTTP API, and then subscribe to real-time events via a Pusher WebSocket connection.
    - **Pusher Key Self-Healing & Disk Cache:** Kick public Pusher credentials (`app_key` / `cluster`) are loaded from `%APPDATA%\multistream\kick_pusher_config.json` (falling back to compiled defaults). If Pusher returns `4001` (`InvalidPusherKey`), the backend automatically discovers the new key via `POST https://web.kick.com/api/v1/realtime/connection`, updates memory, saves to disk for future sessions, and reconnects immediately with zero boot delay. Use `bun run kick:check [--fix]` to audit or synchronize keys from CLI.
    - **Send & Retry Mechanism:** Sending messages is handled via `kick_send_message` IPC. The Rust backend intercepts 401/403 HTTP errors and automatically triggers a token refresh (`auth.refresh_token`), saving the new session and retrying the request transparently.
    - **Detailed Architecture Reference:** See [`docs/kick-credentials-self-healing.md`](docs/kick-credentials-self-healing.md) for full reverse-engineering notes, self-healing pipeline, and recovery workflows.

  - **YouTube Integration & Scraping Architecture:**
    - **Zero API Quotas / 100% Local Scraping:** YouTube provides no unauthenticated WebSocket or push feed without paid Google Cloud quotas. Statuses are resolved client-side via lightweight HTTP scraping using `reqwest` in Rust (`apps/desktop/src-tauri/src/youtube/`).
    - **Two-Phase Detection Pipeline:**
      - **Phase 1 (Mandatory Gatekeeper):** Queries `/@{handle}/live`. If the channel is offline, it exits immediately. Offline channels NEVER reach Phase 2, preventing past recorded broadcasts (VODs with millions of views) from leaking into the UI.
      - **Phase 2 (Tiered Discovery):** If Phase 1 confirms the channel is live, queries `/@{handle}/streams` first with a 4-second timeout (and 6-second client timeout). If active lives are found, it skips the Channel Home page entirely (saving 50% bandwidth). If 0 active streams are found, it falls back to the Channel Home page (`/@{handle}`) to check the "Live Now" ("Ao Vivo Agora") shelf and defeat the 30-item pagination trap. Combining and deduplicating by 11-char `videoId` solves this trap.
      - **The 30-Item Pagination Trap:** Channels scheduling 30+ upcoming events (e.g. sports tournaments like CazéTV) push active broadcasts past index 30 on `/streams` (accessible only via client-side pagination). The Channel Home page always pins active live broadcasts to the prominent "Live Now" ("Ao Vivo Agora") shelf in the initial HTML.
    - **Global Semaphore & Rate-Limiting (Anti-429):** All YouTube scraping requests are strictly throttled through a static global semaphore (`GLOBAL_SCRAPE_SEMAPHORE: OnceLock<Semaphore>` with `Semaphore::new(4)`). Never instantiate local semaphores for scraping endpoints.
    - **Global In-Memory TTL Cache (45 Seconds) & Offline Fallbacks:** Results are cached for 45s in `GLOBAL_CACHE` across multiple keys (`@handle`, clean handle, display name, primary `video_id`, and all sub-stream `video_id`s). Queries matching a sub-stream dynamically clone and update `res.video_id = Some(sub.video_id)` to preserve distinct stream IDs during multi-stream imports. Offline channels and video IDs are cached with `is_live: false` to eliminate redundant slow scrape requests.
    - **Skeleton Loader Zero-Request Avatar:** `BaseStream.vue` leverages `liveStatus.value?.avatarUrl` (scraped by Rust during channel status check) directly in the loading skeleton, avoiding redundant profile picture network requests.
    - **Channel Page Trailer Trap:** Never call `is_not_currently_live` on channel pages. It inspects the channel's featured trailer clip and falsely marks actively broadcasting channels as offline.
    - **Concurrent Viewers vs. Lifetime Views:** Never use `videoDetails.viewCount` (cumulative lifetime views). Strictly extract real-time concurrent viewers via `videoViewCountRenderer.originalViewCount` or localized watching text regex.
    - **YouTube offline confirmation:** Keep a previously live channel visible through nine distinct conclusive offline observations. On the tenth, retire its sidebar cards and video aliases. A newer live observation resets the count. Cached replays, older observations and inconclusive requests preserve the current state.
    - **Zero Desktop Notifications for YouTube:** Desktop push notifications are strictly disabled for YouTube due to CDN caching and scraping jitter.
    - **Multi-Language Parity:** Network requests enforce `Accept-Language: en-US` and consent cookies. View-model parsing prioritizes structural identifiers (`badgeStyle: "THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE"`, `imageName: "LIVE"`, `isLive: true`), backed by a multilingual fallback dictionary covering all 10 supported locales.
    - **Detailed Architecture Reference:** See [`docs/youtube-live-architecture.md`](docs/youtube-live-architecture.md) for full reverse-engineering notes and test matrices.

- **Live Transcription (Whisper.cpp):**
  - **Platform Limitation:** Currently, the transcription feature is strictly Windows-only. Always verify platform conditions (e.g., checking if the OS is Windows) before rendering transcription-related UI components or invoking sidecars.

- **Stream Recording Architecture (`recording/`):**
  - **Tooling:** Uses Streamlink for stream acquisition and FFmpeg for remuxing.
  - **Remuxing Pipeline:** Streams are piped directly and remuxed into `.mp4` containers (`-c copy`) without lossy video re-encoding, preserving native source quality with minimal CPU footprint.
  - **Security & Validation:** Channel names, output filenames, and process arguments are strictly validated against path traversal (`..`, control characters) and allowed platform enums before spawning sidecars.

- **WebView IPC & Graveyard Mechanism:**
  - **Mojo Crash Prevention:** In Tauri/WebView2 (Chromium), completely removing an `iframe` from the DOM while it has active internal connections (like media or websockets) can cause catastrophic `ChannelError` Mojo crashes that bring down the entire application window.
  - **Two-Phase Removal (Graveyard):** To prevent this, when a user closes a stream in `StreamGrid.vue`, the app uses a "Graveyard" approach. The stream is marked as `_isDead = true`, visually hidden (`v-show="false"`), and its iframe is sent a `MULTISTREAM_GRAVEYARD_SUSPEND` postMessage. A globally injected Rust script (`graveyard_script` in `lib.rs`) intercepts this message to monkey-patch and silence `HTMLMediaElement.play` and `AudioContext`, effectively pausing all media without tearing down the iframe immediately.
  - **Garbage Collection (GC):** The "dead" iframes are kept alive in the background until the _last_ active stream of that same platform is closed. When no active streams remain for a platform (e.g., all Twitch streams are closed), the GC safely removes all graveyard iframes of that platform from the DOM at once.
  - **Graveyard Bypass Exceptions:** Streams with `platform === 'custom'` and Twitch streams in Native HLS mode (`nativePlayerEnabled`) bypass graveyard logic entirely and are removed from the DOM immediately, as native `<video>` elements with `Hls.js` have no risk of WebView IPC Mojo crash cascades.

- **Internationalization (i18n) & Automation (`scripts/i18n.ts`):**
  - **Always translate UI text:** Every new user-facing text string must be localized across all 10 supported languages in `apps/desktop/src/i18n/locales/` (`en.json`, `pt.json`, `es.json`, `de.json`, `ru.json`, `cn.json`, `fr.json`, `tr.json`, `hi.json`, `id.json`).
  - **NEVER edit 10 JSON files manually — ALWAYS use `scripts/i18n.ts`:**
    Never open, edit, or search through 10 individual JSON files by hand. Use the automated CLI tool `bun run i18n` or programmatic utilities in `scripts/i18n.ts`:
    - **Check parity / missing keys:** `bun run i18n:check` (validates all 10 languages against `en.json`).
    - **Inspect a key across all 10 languages:** `bun run i18n get <key.path>` (e.g., `bun run i18n get onboarding.step1.title`).
    - **Add or update a key:** `bun run i18n set <key.path> --en "Text" --pt "Texto" [--all "Fallback"]`.
    - **Delete a key across all languages:** `bun run i18n delete <key.path>` (automatically cleans and prunes empty parent groups).
    - **Batch update from JSON:** `bun run i18n batch <path/to/batch.json>`.
  - **Pre-Flight Checklist:** Always run `bun run i18n:check` before considering any UI implementation complete to guarantee 100% key parity across all 10 files. Do not rely solely on Vue `$t` fallbacks.

- **UI Components (shadcn-vue):**
  - ALWAYS use shadcn-vue components whenever possible. However, carefully evaluate the trade-off between the component's size/performance and simpler native or lightweight alternatives, choosing what is best for the specific context.

- **Auth & Network State Handling (Tauri/Rust):**
  - **Distinguish Network Errors from Auth Revocations:** When validating OAuth tokens or making backend HTTP requests, do not treat transient network errors (e.g., offline status) as invalid tokens. Only clear local authentication state if the server explicitly rejects the token (e.g., HTTP 401/400).
  - **Type Safety on IPC Boundaries:** Always ensure `#[tauri::command]` return types (e.g., Rust structs) strictly match the expected TypeScript interfaces in the frontend.
  - **Cancellation-Safe Async Tasks:** When using `tokio::select!` for long-running polling alongside a cancellation channel, ensure the actual HTTP request future is awaited _inside_ the `select!` block so it can be aborted mid-flight.
  - **Async Locking & WebSockets:** When managing WebSocket connections or channels across threads, bundle shutdown logic inside a scope-bound `Mutex` guard to prevent race conditions during rapid reconnects. Always wrap connection handshakes with `tokio::time::timeout` to prevent tasks from hanging indefinitely.

- **Vitest Testing Gotchas:**
  - **Global Mock Leaks:** When mocking global objects (e.g., `window`, `fetch`) via `vi.stubGlobal()`, always explicitly call `vi.unstubAllGlobals()` in the `afterEach` hook to prevent leaking mocks into subsequent test suites.
  - **Composable Singleton State:** Composables that rely on module-level variables (e.g., `const map = new Map()`) retain their state across tests. Always export a test-only reset function (e.g., `__test_resetState()`) and call it inside the `beforeEach` block of the test suite to ensure strict test isolation.
- **CI/CD & Environment Variables:**
  - **Always Sync Secrets with Workflows:** When adding new features or APIs in Rust that depend on environment variables, ALWAYS verify and update .github/workflows/release.yml (and ci.yml) to inject those environment variables into the build steps.

- **NEVER DELETE TESTS:** But add or update tests for the code you change, even if nobody asked.
- **NO OVERENGINEERING:** Always prioritize simplicity and maintainability over adding unnecessary complexity.
- **AVOID TRIAL AND ERROR:** When lacking context or information about a framework, library, or API, do not rely on trial and error. Always use the **Context7 MCP** to query and fetch the most up-to-date documentation.
- **PRAGMATISM & PUSHBACK:** If a user requests a change or asks you to implement feedback from automated tools (e.g. CodeRabbit, linters) that adds significant maintenance burden, overengineering, or rigid corporate patterns (like strict hashes for all dependencies) to this personal project, YOU MUST QUESTION IT FIRST. Explain the trade-offs (e.g. 'If we do this, it will be a nightmare to maintain because X') and explicitly ask the user if they still want to proceed, or suggest a simpler pragmatic alternative. Do not blindly implement complex overhead without validating if it makes sense for the project's scale.

### YouTube Authentication & Native Live Chat

- **Session safety:** Read YouTube cookies in the incognito login WebView off the Windows UI thread. Apply validation results, cookie rotations, and revocations only if their captured session generation is still current under the auth lock. Revoke on HTTP 401 or explicit `UNAUTHENTICATED`. Preserve credentials on transport errors, HTTP 429/503, inconclusive responses, and 403 without an explicit auth rejection.
- **Poller lifecycle:** Serialize desired-channel IPC updates, invalidate an unfinished join on teardown, and replace ended pollers when synchronizing channels. Reload emote mappings after a new bootstrap and keep log excerpts UTF-8 safe.
- **Send and subscribe:** Roll back optimistic sends by their local message ID. Resolve the subscription target from `ytInitialPlayerResponse.videoDetails.channelId` and use discovered subscription parameters only when associated with that owner.
- **Unified feed:** Deduplicate YouTube events by video ID and message ID within and across batches. Resolve names and avatars reactively from live status as it arrives.

## Documentation Map

- **[`docs/architecture.md`](docs/architecture.md)**: Operational map for monorepo systems, frontend, backend IPC, and QA gates.
- **[`docs/youtube-live-architecture.md`](docs/youtube-live-architecture.md)**: Operational map for YouTube scraping, anti-429 semaphore, and pagination bypass.
- **[`docs/youtube-native-chat-architecture.md`](docs/youtube-native-chat-architecture.md)**: YouTube login, session generations, polling, and the active-tab chat feed.
