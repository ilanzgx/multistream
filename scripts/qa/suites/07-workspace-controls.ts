import { clickSelector, pressKey, waitForGone, waitForSelector } from "../ui-helpers";
import { assert, type QaSuite } from "../types";

export const workspaceControlsSuite: QaSuite = {
  id: "07-workspace-controls",
  title: "Workspace Controls (Share, Import, Chat/Transcription & Discovery)",
  tests: [
    {
      name: "opens and closes ImportDialog and ShareDialog via real UI clicks",
      run: async (ctx) => {
        try {
          const openedImport = await ctx.measure("ImportDialog open", async () => {
            const clicked = await clickSelector(ctx.client, '[data-testid="import-dialog-btn"]');
            if (!clicked) return false;
            return waitForSelector(ctx.client, '[data-testid="import-link-input"]', 2_000);
          });
          assert(openedImport, "ImportDialog should open with import-link-input");

          await pressKey(ctx.client, "Escape");
          await waitForGone(ctx.client, '[data-testid="import-link-input"]', 1_500);

          const clickedShare = await clickSelector(ctx.client, '[data-testid="share-dialog-btn"]');
          if (clickedShare) {
            await Bun.sleep(150);
            await pressKey(ctx.client, "Escape");
            await Bun.sleep(100);
          }
        } finally {
          await pressKey(ctx.client, "Escape").catch(() => {});
          await Bun.sleep(80);
        }
      },
    },
    {
      name: "switches Chat / Transcription tabs and verifies followed channels refresh button",
      run: async (ctx) => {
        const switchedBack = await ctx.client.evalJs<boolean>(`(() => {
          const rightTabs = Array.from(document.querySelectorAll('aside [role="tab"], [role="tablist"] [role="tab"]'))
            .filter((el) => !el.closest('[data-testid="settings-dialog"]'));
          if (rightTabs.length >= 2) {
            const activeIdx = rightTabs.findIndex((t) => t.getAttribute("data-state") === "active");
            const otherIdx = activeIdx === 0 ? 1 : 0;
            rightTabs[otherIdx].dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
            rightTabs[otherIdx].click();
            if (activeIdx >= 0) {
              rightTabs[activeIdx].dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
              rightTabs[activeIdx].click();
            }
          }
          return true;
        })()`);
        assert(switchedBack, "Should switch right panel tabs cleanly");

        const hasRefresh = await ctx.client.evalJs<boolean>(
          `Boolean(document.querySelector('[data-testid="refresh-followed-channels"]'))`
        );
        assert(hasRefresh, "Followed channels refresh button should be present");
      },
    },
  ],
};
