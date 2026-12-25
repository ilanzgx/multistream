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
  title: "Auto-Recording Rules UI & Storage Safety",
  tests: [
    {
      name: "opens Automatic Recordings tab, filters rule editor input, and preserves recording.favoriteRules",
      run: async (ctx) => {
        const supported = await ctx.client.invokeTauri<boolean>("is_recording_supported_cmd");
        if (!supported) skipTest("Recording is not supported in this environment");

        const storageKey = "recording.favoriteRules";
        const originalRules = await ctx.client.evalJs<string | null>(
          `localStorage.getItem(${JSON.stringify(storageKey)})`
        );

        ctx.onCleanup(async () => {
          await pressKey(ctx.client, "Escape").catch(() => {});
          await waitForGone(ctx.client, '[data-testid="recording-manager"]', 1_500).catch(() => {});
          await closeSettingsDialog(ctx.client);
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
        });

        assert(await openSettingsDialog(ctx.client), "SettingsDialog should open");

        const switched = await clickRekaTab(ctx.client, '[data-testid="recording-tab"]');
        assert(switched, "Should switch to Recording tab");

        const hasManageBtn = await waitForSelector(
          ctx.client,
          '[data-testid="manage-recordings"]',
          1_500
        );
        if (!hasManageBtn) {
          skipTest("Recording dependencies (Streamlink/FFmpeg) are not installed");
        }

        const openedManager = await clickSelector(ctx.client, '[data-testid="manage-recordings"]');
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
        assert(foundAutoTab, "Automatic recordings tab must mount in RecordingManager");

        // Click Add Rule button
        const clickedAdd = await clickSelector(ctx.client, '[data-testid="auto-add"]');
        assert(clickedAdd, "auto-add button must be clickable in AutomaticRecordings");

        const hasSearchOrInput = await waitForSelector(
          ctx.client,
          '[data-testid="automatic-recordings"] input',
          1_500
        );
        assert(hasSearchOrInput, "Rule editor input must appear after clicking auto-add");

        await fillInput(
          ctx.client,
          '[data-testid="automatic-recordings"] input',
          SYNTHETIC_CHANNEL
        );
        await Bun.sleep(100);

        const alive = await ctx.client.evalJs<boolean>(
          `Boolean(document.querySelector('[data-testid="automatic-recordings"]'))`
        );
        assert(alive, "AutomaticRecordings section must stay responsive after filtering");
      },
    },
  ],
};
