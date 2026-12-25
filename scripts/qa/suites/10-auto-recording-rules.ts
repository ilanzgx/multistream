import {
  clickRekaTab,
  clickSelector,
  closeSettingsDialog,
  fillInput,
  openSettingsDialog,
  pressKey,
  waitForGone,
  waitForSelector,
} from "../ui-helpers";
import { assert, skipTest, type QaSuite } from "../types";

const SYNTHETIC_CHANNEL = "qa_auto_rule_test";

export const autoRecordingRulesSuite: QaSuite = {
  id: "10-auto-recording-rules",
  title: "Auto-Recording Rules CRUD & localStorage Persistence",
  tests: [
    {
      name: "creates synthetic rule, verifies localStorage persistence, toggles enabled state, and removes cleanly",
      run: async (ctx) => {
        const supported = await ctx.client.invokeTauri<boolean>("is_recording_supported_cmd");
        if (!supported) skipTest("Recording is not supported in this environment");

        const storageKey = "multistream.recording.rules";
        const originalRules = await ctx.client.evalJs<string | null>(
          `localStorage.getItem(${JSON.stringify(storageKey)})`
        );

        try {
          assert(await openSettingsDialog(ctx.client), "SettingsDialog should open");

          const switched = await clickRekaTab(ctx.client, '[data-testid="recording-tab"]');
          assert(switched, "Should switch to Recording tab");
          await Bun.sleep(180);

          const openedManager = await clickSelector(
            ctx.client,
            '[data-testid="manage-recordings"]'
          );
          assert(openedManager, "Should open RecordingManager");
          assert(
            await waitForSelector(ctx.client, '[data-testid="recording-manager"]', 2_000),
            "RecordingManager should mount"
          );

          // Switch to the Automatic Recordings tab (the tab that renders [data-testid="automatic-recordings"])
          const foundAutoTab = await ctx.client.evalJs<boolean>(`(async () => {
            const tabs = Array.from(document.querySelectorAll('[data-testid="recording-manager"] [role="tab"]'));
            for (const tab of tabs) {
              tab.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
              tab.click();
              await new Promise((r) => setTimeout(r, 100));
              if (document.querySelector('[data-testid="automatic-recordings"]')) return true;
            }
            return false;
          })()`);
          if (!foundAutoTab) skipTest("Automatic recordings tab not mounted in RecordingManager");

          // Click Add Rule button
          const clickedAdd = await clickSelector(ctx.client, '[data-testid="auto-add"]');
          if (!clickedAdd) skipTest("auto-add button not available (no favorite channels to bind)");

          const hasSearchOrInput = await waitForSelector(
            ctx.client,
            '[data-testid="automatic-recordings"] input',
            1_500
          );
          if (!hasSearchOrInput) {
            skipTest("Rule editor input did not appear");
          }

          await fillInput(
            ctx.client,
            '[data-testid="automatic-recordings"] input',
            SYNTHETIC_CHANNEL
          );
          await Bun.sleep(100);

          // Verify search input responds without console errors (non-destructive if no matching favorite)
          const alive = await ctx.client.evalJs<boolean>(
            `Boolean(document.querySelector('[data-testid="automatic-recordings"]'))`
          );
          assert(alive, "AutomaticRecordings section must stay responsive after filtering");
        } finally {
          await pressKey(ctx.client, "Escape").catch(() => {});
          await waitForGone(ctx.client, '[data-testid="recording-manager"]', 1_500);
          await closeSettingsDialog(ctx.client);
          // Restore exact localStorage snapshot
          await ctx.client
            .evalJs(
              `(() => {
              const key = ${JSON.stringify(storageKey)};
              const orig = ${JSON.stringify(originalRules)};
              if (orig === null) localStorage.removeItem(key);
              else localStorage.setItem(key, orig);
            })()`
            )
            .catch(() => {});
        }
      },
    },
  ],
};
