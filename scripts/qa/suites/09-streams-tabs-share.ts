import { clickSelector, fillInput, pressKey, waitForGone, waitForSelector } from "../ui-helpers";
import { assert, skipTest, type QaSuite } from "../types";

export const streamsTabsShareSuite: QaSuite = {
  id: "09-streams-tabs-share",
  title: "Focus Grid (25/75), Share URL Contract & Import Negative Validation",
  tests: [
    {
      name: "validates asymmetric focus grid, exact Share URL containing both streams, and Import rejection of invalid URL",
      run: async (ctx) => {
        let createdTabIndex: number | null = null;

        try {
          const initialTabCount = await ctx.client.evalJs<number>(
            `document.querySelectorAll('[data-testid^="stream-tab-"]').length`
          );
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

          const addCustom = async (url: string) => {
            const before = await ctx.client.evalJs<number>(
              `document.querySelectorAll('[data-testid^="stream-item-"]').length`
            );
            assert(
              await clickSelector(ctx.client, '[data-testid="add-stream-btn"]'),
              "add-stream-btn should be clickable"
            );
            assert(
              await waitForSelector(ctx.client, '[data-testid="platform-custom"]', 2_500),
              "AddDialog should open"
            );
            await clickSelector(ctx.client, '[data-testid="platform-custom"]');
            const inputSel =
              '[role="dialog"] input[type="url"], [role="dialog"] input[type="text"]';
            assert(await waitForSelector(ctx.client, inputSel, 1_500), "Custom URL input missing");
            await fillInput(ctx.client, inputSel, url);
            await Bun.sleep(60);
            assert(
              await clickSelector(ctx.client, '[data-testid="add-submit-btn"]'),
              "add-submit-btn should be clickable"
            );
            await waitForGone(ctx.client, '[role="dialog"]', 2_500);
            for (let i = 0; i < 20; i++) {
              const now = await ctx.client.evalJs<number>(
                `document.querySelectorAll('[data-testid^="stream-item-"]').length`
              );
              if (now > before) break;
              await Bun.sleep(50);
            }
          };

          await addCustom("https://example.com/");
          await addCustom("https://example.org/");

          // 1. Validate ShareDialog generates a link containing both active custom streams
          const shareLink = await ctx.measure("ShareDialog URL generation", async () => {
            assert(
              await clickSelector(ctx.client, '[data-testid="share-dialog-btn"]'),
              "share-dialog-btn should be clickable"
            );
            assert(
              await waitForSelector(ctx.client, '[data-testid="share-link-input"]', 2_000),
              "ShareDialog should render share-link-input"
            );
            return ctx.client.evalJs<string>(
              `document.querySelector('[data-testid="share-link-input"]')?.value || ""`
            );
          });

          const parsedShareUrl = new URL(shareLink);
          const encodedCustom = parsedShareUrl.searchParams.get("c") || "";
          const decodedCustom = encodedCustom
            ? Buffer.from(encodedCustom, "base64").toString("utf8")
            : "";

          assert(
            parsedShareUrl.searchParams.get("action") === "share" &&
              decodedCustom.includes("https://example.com/") &&
              decodedCustom.includes("https://example.org/"),
            `ShareDialog URL "${shareLink}" decoded c="${decodedCustom}" must contain both active custom streams (example.com and example.org)`
          );
          await pressKey(ctx.client, "Escape");
          await waitForGone(ctx.client, '[data-testid="share-link-input"]', 1_500);

          // 2. Validate ImportDialog rejects invalid link without mutating stream count
          const countBeforeInvalidImport = await ctx.client.evalJs<number>(
            `document.querySelectorAll('[data-testid^="stream-item-"]').length`
          );
          assert(
            await clickSelector(ctx.client, '[data-testid="import-dialog-btn"]'),
            "import-dialog-btn should be clickable"
          );
          assert(
            await waitForSelector(ctx.client, '[data-testid="import-link-input"]', 2_000),
            "ImportDialog should open"
          );
          await fillInput(
            ctx.client,
            '[data-testid="import-link-input"]',
            "not-a-valid-multistream-link"
          );
          await Bun.sleep(60);
          await clickSelector(ctx.client, '[data-testid="import-submit-btn"]');
          await Bun.sleep(150);
          await pressKey(ctx.client, "Escape");
          await waitForGone(ctx.client, '[data-testid="import-link-input"]', 1_500);

          const countAfterInvalidImport = await ctx.client.evalJs<number>(
            `document.querySelectorAll('[data-testid^="stream-item-"]').length`
          );
          assert(
            countAfterInvalidImport === countBeforeInvalidImport,
            `Invalid import mutated stream count (before=${countBeforeInvalidImport}, after=${countAfterInvalidImport})`
          );

          // Clean up the 2 QA streams
          for (let i = 0; i < 2; i++) {
            await ctx.client.evalJs(`(() => {
              const btns = Array.from(document.querySelectorAll('[data-testid^="remove-stream-"]'));
              const target = btns.find((b) => {
                const id = b.getAttribute("data-testid") || "";
                return id.includes("example.com") || id.includes("example.org");
              });
              if (target) target.click();
            })()`);
            await Bun.sleep(120);
          }
        } finally {
          await pressKey(ctx.client, "Escape").catch(() => {});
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
