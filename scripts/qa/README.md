# Multistream Local QA & Benchmark Runner (`scripts/qa`)

Deterministic local end-to-end regression and benchmark suite for the **real** Multistream desktop application (Vue 3 + WebView2/WebKit + Rust IPC + FFmpeg + local filesystem) — with **zero external dependencies**, **zero Playwright**, and **zero AI token cost**.

---

## 1. How It Works

`tauri-plugin-mcp-bridge` (compiled into debug builds only) runs a local WebSocket server inside the Tauri app (`ws://127.0.0.1:9223` by default). While AI agents talk to it through an MCP server, the bridge itself is simply a JSON-over-WebSocket control interface:

```text
scripts/qa/runner.ts (Bun) ──(ws://127.0.0.1:9223)──► tauri-plugin-mcp-bridge (Tauri Debug App)
                                                          ├── execute_js (DOM + window.__TAURI__.core.invoke)
                                                          ├── capture_native_screenshot (PNG diagnostics on failure)
                                                          ├── list_windows / get_backend_state
                                                          └── start_ipc_monitor / get_ipc_events
```

Unlike Vitest (where `invoke` is mocked) or browser-only Playwright (where `isTauri()` is `false`), this runner exercises the **full vertical stack**: Tauri capabilities/ACL, `serde` serialization, Rust commands, FFmpeg thumbnail extraction, OS trash deletion, and live WebView2/WebKit rendering.

---

## 2. Quick Start

### Prerequisites
- **Attach mode (default):** have the Tauri dev app running (`bun run desktop:tauri:dev`).
- **Isolated mode:** have the debug binary built at `apps/desktop/src-tauri/target/debug/multistream(.exe)` (running `desktop:tauri:dev` once produces it).
- **Optional:** `ffmpeg` in `PATH` enables synthetic 1-second `.mp4` fixture generation for video thumbnail benchmarks; without it, image fixtures still run cleanly.

### Commands

```bash
# Default (--attach): connects to the running Tauri dev app on port 9223
bun run desktop:qa

# Include live network/platform checks (suite 06-platforms)
bun run desktop:qa:online

# Spawn an isolated debug instance with a temporary APPDATA profile (port 9224)
bun run desktop:qa:isolated

# Run a single suite by prefix or title substring (fast ~2s iteration loop)
bun run desktop:qa -- --suite=03
bun run desktop:qa -- --suite=settings

# Structured JSON output (ideal for scripts/LLMs) + saves qa-failures/last-report.json
bun run desktop:qa:json

# Save your machine's local performance baseline (gitignored: scripts/qa/baseline.json)
bun run desktop:qa:baseline

# Custom bridge port
bun run desktop:qa -- --attach --port=9225
```

---

## 3. Execution Modes

| Mode | Flag | How it runs | Best for |
| :--- | :--- | :--- | :--- |
| **Attach** | `--attach` *(default)* | Connects to an already-running `tauri dev` on `127.0.0.1:9223`. Never restarts the app, restores UI state/locale in `finally`, and cleans up temporary fixtures. | Fast daily sanity checks (~15–20s) while developing. |
| **Isolated** | `--isolated` | Spawns the debug binary with temporary `APPDATA` / `LOCALAPPDATA` / `XDG_*` directories, `MULTISTREAM_QA_ISOLATED=1` (skips `tauri_plugin_single_instance` in debug builds only), `TAURI_MCP_BRIDGE_PORT=9224`, and `MULTISTREAM_LOCALHOST_PORT=14832`. Kills the process and deletes the temp profile on exit. | Clean pre-release regression runs without touching real user settings, favorites, or recordings. |

> **Release safety:** `MULTISTREAM_QA_ISOLATED`, `TAURI_MCP_BRIDGE_PORT`, and `MULTISTREAM_LOCALHOST_PORT` in `apps/desktop/src-tauri/src/lib.rs` are strictly guarded by `#[cfg(debug_assertions)]` and are completely compiled out of release builds.

---

## 4. Directory Structure

```text
scripts/qa/
├── runner.ts          # CLI entrypoint, suite orchestrator, JSON/table output, failure capture
├── benchmark.ts       # Percentile stats, baseline.json comparison, regression alerts, last-report.json
├── bridge-client.ts   # Native Bun WebSocket client for tauri-plugin-mcp-bridge
├── launcher.ts        # --attach and --isolated session lifecycle
├── fixtures.ts        # Temp .../Multistream folder with 2 valid PNGs + optional 1s MP4 (FFmpeg)
├── ui-helpers.ts      # Shared DOM interaction helpers (waits, clicks, Reka UI tabs, fillInput, pressKey)
├── types.ts           # QaContext, QaSuite, BenchmarkMetric, assertions
└── suites/
    ├── 00-general.ts            # Full-app smoke & benchmark (IPC 10x, DOM nodes, Settings cycle, Gallery cold/warm cache)
    ├── 01-boot-health.ts        # window.__TAURI__, main window, backend state, connectivity, zero fatal console errors
    ├── 02-settings-i18n.ts      # Vertical SettingsDialog layout, header X alignment, long locales (de, pt, id) overflow/clip check
    ├── 03-gallery.ts            # Real PNG/MP4 backend cycle + live Gallery UI clicks (viewer, ArrowRight, Escape)
    ├── 04-recording.ts          # Recording IPC + Recording tab directory list + live RecordingManager UI tabs
    ├── 05-streams.ts            # Temp tab + AddDialog (2 custom streams) + immersive toggle + teardown + tab cleanup
    ├── 06-platforms.ts            # (--online only) Live connectivity & platform auth states check
    ├── 07-workspace-controls.ts   # ImportDialog, ShareDialog, right-panel Chat/Transcription tabs, followed refresh
    ├── 08-gallery-deep.ts         # Pagination '< >' zero-shift regression, Ctrl+Shift range selection
    ├── 09-streams-tabs-share.ts   # ShareDialog base64 URL contract + ImportDialog negative validation
    ├── 10-auto-recording-rules.ts # AutomaticRecordings UI & localStorage isolation
    └── 11-sidebar-discovery.ts    # FollowedChannelsSidebar platform filter isolation & CategorySearchPopover
```

---

## 5. Benchmark Statistics & Local Baseline

Every run records timing and runtime metrics via `ctx.measure(...)` and `ctx.recordMetric(...)`, prints a summary table, and writes `qa-failures/last-report.json`:

- **Per-operation metrics:** IPC round-trip average (`10x`), `SettingsDialog` open & full tab cycle, `gallery_page` scan, `gallery_preview` PNG cold vs. warm cache speedup, `gallery_preview` MP4 (FFmpeg), `gallery_action` (`path`, `rename`, `trash`), `RecordingManager` open, `Add 2 custom streams`, `ImportDialog` open, and active DOM node count.
- **Aggregate percentiles:** `min`, `p50`, `avg`, `p95`, `max`, and total QA runtime.
- **Per-machine baseline (`scripts/qa/baseline.json`):**
  - Because execution speed depends heavily on each developer's CPU, disk, and OS, **`scripts/qa/baseline.json` is gitignored** and belongs strictly to your local machine.
  - Run `bun run desktop:qa:baseline` once on a known-good commit to record your hardware's normal timings.
  - Subsequent runs automatically compare against your local baseline and flag `REGRESSION` only when an operation is **both `> +50%` AND `> 25ms` slower** (anti-noise guard so 2ms → 4ms jitter never causes false alarms).

---

## 6. Failure Diagnostics (`qa-failures/`)

Whenever any test fails, `runner.ts` automatically captures:
1. `qa-failures/<suite>-<test>.png` — native WebView screenshot at the exact moment of failure.
2. `qa-failures/<suite>-<test>.json` — error stack trace, captured `console.error` / `window.error` / `unhandledrejection` entries, and the last 30 `ipc_monitor` events.
3. `qa-failures/last-report.json` — full structured JSON report of the run (always written, pass or fail).

The `qa-failures/` directory is gitignored.

---

## 7. Developer Onboarding: Writing New QA Scenarios

Adding a new scenario takes **3 steps**: create a suite file (or add a test case to an existing suite), use the shared helpers, and register it in `runner.ts`.

### Step 1: Available Primitives

#### `ctx` (`QaContext`)
| Method / Property | Purpose |
| :--- | :--- |
| `ctx.client.invokeTauri<T>(cmd, args)` | Invokes any Rust Tauri IPC command inside the live WebView (`window.__TAURI__.core.invoke`). |
| `ctx.client.evalJs<T>(script)` | Evaluates a JS expression or IIFE inside the `main` WebView and returns JSON-serializable data. |
| `ctx.measure(label, fn, detail?)` | Runs an async operation, records its duration in the benchmark table, and returns its result. |
| `ctx.recordMetric(label, value, detail?, unit?)` | Records a custom numeric metric (e.g. DOM nodes, iframe count, average latency). |
| `assert(cond, msg)` / `assertEqual(a, b, msg)` | Lightweight assertions from `../types` with clear failure messages. |
| `skipTest(reason)` | Explicitly skips a test with `[SKIP: reason]` (exit code 0, recorded in `last-report.json`) when an OS/environment precondition is missing. |

#### UI Helpers (`scripts/qa/ui-helpers.ts`)
| Helper | Why & When to Use |
| :--- | :--- |
| `waitForSelector(client, sel, ms?)` | Polls until an element mounts in the DOM (never use blind `Bun.sleep` for dialog opens). |
| `waitForGone(client, sel, ms?)` | Polls until an element unmounts (important for dialogs with fade-out animations). |
| `clickSelector(client, sel)` | Standard `.click()` on buttons, checkboxes, and cards. |
| `clickRekaTab(client, sel)` | **Required for Reka UI `TabsTrigger`:** dispatches `mousedown` + `click` (Reka UI activates tabs on pointerdown, not click alone). |
| `fillInput(client, sel, value)` | Focuses input, sets value via native prototype setter, and dispatches `input` + `change` so Vue `v-model` updates reactively. |
| `pressKey(client, key)` | Dispatches `keydown` on `activeElement` and `window` (e.g. `"Escape"`, `"ArrowRight"`, `"f"`). |
| `openSettingsDialog(client)` / `closeSettingsDialog(client)` | Safely opens/closes `SettingsDialog` and waits for mount/unmount transitions to complete. |

### Step 2: Copy-Paste Template (UI + Rust IPC)

Create `scripts/qa/suites/08-my-feature.ts`:

```ts
import {
  clickSelector,
  fillInput,
  pressKey,
  waitForGone,
  waitForSelector,
} from "../ui-helpers";
import { assert, type QaSuite } from "../types";

export const myFeatureSuite: QaSuite = {
  id: "08-my-feature",
  title: "My Feature End-to-End",
  // Set `onlineOnly: true` if this suite requires live external network/platform calls
  tests: [
    {
      name: "opens dialog, submits form, and verifies backend state",
      run: async (ctx) => {
        try {
          const opened = await ctx.measure("MyDialog open", async () => {
            const clicked = await clickSelector(ctx.client, '[data-testid="my-open-btn"]');
            if (!clicked) return false;
            return waitForSelector(ctx.client, '[data-testid="my-dialog"]', 2_000);
          });
          assert(opened, "MyDialog should open");

          await fillInput(ctx.client, '[data-testid="my-input"]', "sample");
          await clickSelector(ctx.client, '[data-testid="my-submit"]');

          const backendOk = await ctx.client.invokeTauri<boolean>("my_rust_command");
          assert(backendOk === true, "my_rust_command should return true");
        } finally {
          // ALWAYS restore UI/state so --attach never pollutes the developer's live session
          await pressKey(ctx.client, "Escape").catch(() => {});
          await waitForGone(ctx.client, '[data-testid="my-dialog"]', 1_500);
        }
      },
    },
  ],
};
```

### Step 3: Register & Iterate Fast

1. Import and add `myFeatureSuite` to `ALL_SUITES` in [scripts/qa/runner.ts](./runner.ts).
2. Run **only** your new suite during development (~2 seconds):
   ```bash
   bun run desktop:qa -- --suite=08
   ```
3. Run the full suite and lint before committing:
   ```bash
   bun run desktop:qa
   bunx oxlint scripts/qa
   ```

---

## 8. Multistream Gotchas & Best Practices

Keep these project-specific rules in mind when writing new tests:

1. **Always clean up in `try { ... } finally { ... }`:**
   - Close every dialog you open, restore `localStorage` / locale changes, close any temporary stream tab you created, and delete temporary fixture folders. A failing test must never leave the user's live `--attach` session in a broken state.
2. **Design for Windows, macOS, and Linux:**
   - **Transcription (Whisper.cpp) is Windows-only:** never assume the Transcription tab or controls exist on macOS/Linux; check element presence first (`if (tabs.length >= 2)`) before interacting.
   - **Recording support may vary:** check `await ctx.client.invokeTauri<boolean>("is_recording_supported_cmd")` and return early (`if (!supported) return;`) in recording UI tests if sidecars are unavailable.
3. **Never select by translated text:**
   - Multistream supports 10 locales. Always target `data-testid` attributes (or structural roles like `[role="tab"]`). If a component lacks a `data-testid`, add one to the Vue component rather than matching `"Save"` or `"Salvar"`.
4. **Gallery fixture naming & folder rules:**
   - The Rust gallery scanner only indexes directories whose folder name is `Multistream` (case-insensitive).
   - Expected filename patterns:
     - Screenshots: `{channel}_{platform}_{YYYY-MM-DD_HH-MM-SS}.png`
     - Recordings: `{platform}_{channel}_{YYYY-MM-DD_HH-MM-SS}.mp4`
   - Reuse `createGalleryFixtures()` from [fixtures.ts](./fixtures.ts) whenever testing gallery flows.
5. **Respect the 5-second `execute_js` timeout:**
   - `tauri-plugin-mcp-bridge` enforces a 5s timeout per `execute_js` call. Keep individual JS evaluations fast; put slow network/scraping calls under `onlineOnly: true` or split multi-step flows into sequential `evalJs` calls.

---

## 9. Optional LLM Integration (Keeping the Runner 100% LLM-Free)

The QA runner itself **never calls any LLM** (0 tokens, deterministic). However, AI coding agents (Antigravity, Codex, Claude Code) can leverage it on demand via the local skill [.agents/skills/local-qa/SKILL.md](../../.agents/skills/local-qa/SKILL.md):

1. Agent runs `bun run desktop:qa:json` (0 tokens spent exploring).
2. If any test fails or triggers a benchmark regression, the agent reads `qa-failures/last-report.json` and inspects `qa-failures/<slug>.{png,json}` directly to pinpoint the root cause.
3. Live Tauri MCP screenshots are reserved strictly for subjective visual/UX review (contrast, spacing, aesthetics) that deterministic assertions cannot judge.
