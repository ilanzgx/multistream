import { clickSelector, fillInput, pressKey, waitForGone, waitForSelector } from "../ui-helpers";
import { assert, skipTest, type QaSuite } from "../types";

export const streamsSuite: QaSuite = {
  id: "05-streams",
  title: "Streams, Temp Tab, Immersive Mode & Teardown Lifecycle",
  tests: [
    {
      name: "creates temp tab, adds 2 custom streams, toggles immersive mode, removes both, and cleans up tab",
      run: async (ctx) => {
        let createdTabIndex: number | null = null;
        let toggledImmersive = false;

        try {
          const initialTabCount = await ctx.client.evalJs<number>(
            `document.querySelectorAll('[data-testid^="stream-tab-"]').length`
          );

          // Create an isolated temporary tab so existing user streams are never touched
          const createdTab =
            (await clickSelector(ctx.client, '[data-testid="new-tab-bar-btn"]')) ||
            (await clickSelector(ctx.client, '[data-testid="new-tab-btn"]'));
          if (createdTab) {
            await Bun.sleep(150);
            const afterTabCount = await ctx.client.evalJs<number>(
              `document.querySelectorAll('[data-testid^="stream-tab-"]').length`
            );
            if (afterTabCount > initialTabCount) {
              createdTabIndex = afterTabCount - 1;
            }
          }
          if (createdTabIndex === null) {
            skipTest("Could not create temporary tab (MAX_TABS reached)");
          }

          // Helper to add a custom stream via real AddDialog clicks
          const addCustomStream = async (url: string) => {
            const beforeCount = await ctx.client.evalJs<number>(
              `document.querySelectorAll('[data-testid^="stream-item-"]').length`
            );
            const clickedAdd = await clickSelector(ctx.client, '[data-testid="add-stream-btn"]');
            assert(clickedAdd, "add-stream-btn should be clickable");
            const dialogVisible = await waitForSelector(
              ctx.client,
              '[data-testid="platform-custom"]',
              2_500
            );
            assert(dialogVisible, "AddDialog should open with platform-custom");

            const channelInputRect = await ctx.client.evalJs<{
              height: number;
              insideDialog: boolean;
            }>(`(() => {
              const dlg = document.querySelector('[role="dialog"]');
              const input = document.querySelector('[data-testid="channel-input"]');
              if (!dlg || !input) return { height: 0, insideDialog: false };
              const dr = dlg.getBoundingClientRect();
              const ir = input.getBoundingClientRect();
              return {
                height: ir.height,
                insideDialog: ir.top >= dr.top - 1 && ir.bottom <= dr.bottom + 1,
              };
            })()`);
            assert(
              channelInputRect.height > 20 && channelInputRect.insideDialog,
              `AddDialog channel input must be visible with non-zero height (got ${JSON.stringify(channelInputRect)})`
            );

            await clickSelector(ctx.client, '[data-testid="platform-custom"]');
            const inputSel =
              '[role="dialog"] input[type="url"], [role="dialog"] input[type="text"]';
            const inputVisible = await waitForSelector(ctx.client, inputSel, 1_500);
            assert(inputVisible, "Custom stream URL input should be visible");
            const customInputHeight = await ctx.client.evalJs<number>(
              `document.querySelector(${JSON.stringify(inputSel)})?.getBoundingClientRect().height ?? 0`
            );
            assert(
              customInputHeight > 20,
              `Custom stream URL input must have non-zero height (got ${customInputHeight}px)`
            );
            await fillInput(ctx.client, inputSel, url);
            await Bun.sleep(80);
            const submitted = await clickSelector(ctx.client, '[data-testid="add-submit-btn"]');
            assert(submitted, "add-submit-btn should be clickable");
            await waitForGone(ctx.client, '[role="dialog"]', 2_500);

            for (let i = 0; i < 25; i++) {
              const count = await ctx.client.evalJs<number>(
                `document.querySelectorAll('[data-testid^="stream-item-"]').length`
              );
              if (count > beforeCount) break;
              await Bun.sleep(50);
            }
          };

          await ctx.measure("Add 2 custom streams (UI)", async () => {
            await addCustomStream("https://example.com/");
            await addCustomStream("https://example.org/");
          });

          let mountedTiles = 0;
          for (let i = 0; i < 20; i++) {
            mountedTiles = await ctx.client.evalJs<number>(
              `document.querySelectorAll('[data-testid^="stream-item-"]').length`
            );
            if (mountedTiles >= 2) break;
            await Bun.sleep(50);
          }
          assert(mountedTiles >= 2, `Expected >= 2 mounted stream tiles, got ${mountedTiles}`);

          // Toggle immersive mode on and back off
          if (await clickSelector(ctx.client, '[data-testid="immersive-mode-btn"]')) {
            toggledImmersive = true;
            await Bun.sleep(120);
            await clickSelector(ctx.client, '[data-testid="immersive-mode-btn"]');
            toggledImmersive = false;
            await Bun.sleep(120);
          }

          // Remove the 2 QA streams one by one to verify teardown without WebView crash
          await ctx.measure("Remove 2 custom streams (teardown)", async () => {
            for (let i = 0; i < 2; i++) {
              const removed = await ctx.client.evalJs<boolean>(`(() => {
                const btns = Array.from(document.querySelectorAll('[data-testid^="remove-stream-"]'));
                const target =
                  btns.find((b) => {
                    const id = b.getAttribute("data-testid") || "";
                    return id.includes("example.com") || id.includes("example.org");
                  }) || btns[btns.length - 1];
                if (!target) return false;
                target.click();
                return true;
              })()`);
              assert(removed, `Should remove QA stream #${i + 1}`);
              await Bun.sleep(150);
            }
          });

          const alive = await ctx.client.evalJs<boolean>(`Boolean(document.getElementById("app"))`);
          assert(alive, "App root must remain responsive after stream teardown");
        } finally {
          await pressKey(ctx.client, "Escape").catch(() => {});
          if (toggledImmersive) {
            await clickSelector(ctx.client, '[data-testid="immersive-mode-btn"]').catch(() => {});
          }
          if (createdTabIndex !== null) {
            await clickSelector(ctx.client, `[data-testid="close-tab-${createdTabIndex}"]`).catch(
              () => {}
            );
            await Bun.sleep(100);
          }
        }
      },
    },
  ],
};
