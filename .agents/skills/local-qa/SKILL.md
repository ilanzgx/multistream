---
name: multistream-local-qa
description: Deterministic local E2E regression and benchmark workflow for Multistream (`bun run desktop:qa`). Use when asked to run QA, check for desktop regressions, benchmark app performance, or triage failures from `qa-failures/last-report.json`.
---

# Multistream Local QA Protocol (`scripts/qa`)

Multistream ships a **zero-token, deterministic local QA runner** (`scripts/qa/runner.ts`) that connects directly over WebSocket to `tauri-plugin-mcp-bridge` (`ws://127.0.0.1:9223`) inside the live Tauri debug app — exercising real Vue UI clicks, WebView2 rendering, Rust IPC, FFmpeg thumbnails, and local filesystem operations.

## Standard Agent Workflow

1. **Run deterministic QA first (do not explore manually with Tauri MCP before running this):**
   ```bash
   bun run desktop:qa:json
   ```
   - Use `--suite=<prefix>` (e.g. `bun run desktop:qa -- --suite=03 --json`) for targeted checks.
   - Use `bun run desktop:qa:online` when live network/platform scraping needs verification.
   - Use `bun run desktop:qa:isolated` for a clean temporary `APPDATA` profile.
   - Never start `bun run desktop:tauri:dev` yourself; if port `9223` is unreachable in `--attach` mode, ask the user to start the dev app.

2. **Triage failures & performance regressions surgically:**
   - Read `qa-failures/last-report.json` to inspect failed test names, error messages, and `regressions` against `scripts/qa/baseline.json`.
   - For any failed test with `diagnosticsPath`, read both `qa-failures/<slug>.json` (console errors + last 30 IPC events) and `qa-failures/<slug>.png` (via `read_file`) to see the exact visual state before touching any code.

3. **Reserve Tauri MCP for visual/aesthetic judgment:**
   - Only use Tauri MCP (`driver_session` + `webview_screenshot`) when evaluating subjective UI/UX quality (alignment, contrast, typography, spacing) that deterministic assertions cannot judge.

4. **Updating the benchmark baseline:**
   - After intentional performance improvements or major architecture changes, refresh the baseline with `bun run desktop:qa:baseline`.
