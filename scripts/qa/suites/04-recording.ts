import {
  clickRekaTab,
  clickSelector,
  closeSettingsDialog,
  openSettingsDialog,
  pressKey,
  waitForGone,
  waitForSelector,
} from "../ui-helpers";
import { assert, skipTest, type QaSuite } from "../types";

export const recordingSuite: QaSuite = {
  id: "04-recording",
  title: "Local Recording, Directories & Manager UI",
  tests: [
    {
      name: "recording IPC (is_recording_supported_cmd and list_recordings) responds without errors",
      run: async (ctx) => {
        const supported = await ctx.measure("is_recording_supported_cmd", () =>
          ctx.client.invokeTauri<boolean>("is_recording_supported_cmd")
        );
        assert(typeof supported === "boolean", "is_recording_supported_cmd must return boolean");

        const recordings = await ctx.measure("list_recordings", () =>
          ctx.client.invokeTauri<unknown[]>("list_recordings")
        );
        assert(Array.isArray(recordings), "list_recordings must return an array");
      },
    },
    {
      name: "Recording tab displays directory list and default system path",
      run: async (ctx) => {
        const supported = await ctx.client.invokeTauri<boolean>("is_recording_supported_cmd");
        if (!supported) skipTest("Recording is not supported in this environment");

        try {
          const opened = await openSettingsDialog(ctx.client);
          assert(opened, "SettingsDialog should be open");

          const switched = await clickRekaTab(ctx.client, '[data-testid="recording-tab"]');
          assert(switched, "Could not switch to Recording tab");
          await Bun.sleep(180);

          const hasMultistreamDir = await ctx.client.evalJs<boolean>(`(() => {
            const dlg = document.querySelector('[data-testid="settings-dialog"]');
            return Boolean(dlg && dlg.textContent && dlg.textContent.includes("Multistream"));
          })()`);
          assert(
            hasMultistreamDir,
            "Recording tab should render the resolved Multistream default directory path"
          );
        } finally {
          await closeSettingsDialog(ctx.client);
        }
      },
    },
    {
      name: "opens RecordingManager from Recording tab and cycles all manager tabs",
      run: async (ctx) => {
        const supported = await ctx.client.invokeTauri<boolean>("is_recording_supported_cmd");
        if (!supported) skipTest("Recording is not supported in this environment");

        ctx.onCleanup(async () => {
          await pressKey(ctx.client, "Escape").catch(() => {});
          await waitForGone(ctx.client, '[data-testid="recording-manager"]', 1_500).catch(() => {});
          await closeSettingsDialog(ctx.client);
        });

        const openedSettings = await openSettingsDialog(ctx.client);
        assert(openedSettings, "SettingsDialog should open");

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

        const opened = await ctx.measure("RecordingManager open", async () => {
          const clicked = await clickSelector(ctx.client, '[data-testid="manage-recordings"]');
          if (!clicked) return false;
          return waitForSelector(ctx.client, '[data-testid="recording-manager"]', 2_000);
        });
        assert(opened, "RecordingManager dialog should open");

        // Cycle through all visible manager tabs (active / completed / automatic / etc.)
        const tabCount = await ctx.client.evalJs<number>(
          `document.querySelectorAll('[data-testid="recording-manager"] [role="tab"]').length`
        );
        assert(tabCount >= 2, `Expected >= 2 tabs in RecordingManager, got ${tabCount}`);

        for (let i = 0; i < tabCount; i++) {
          await ctx.client.evalJs(`(() => {
            const tabs = document.querySelectorAll('[data-testid="recording-manager"] [role="tab"]');
            const tab = tabs[${i}];
            if (tab) {
              tab.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
              tab.click();
            }
          })()`);
          await Bun.sleep(120);
        }
      },
    },
  ],
};
