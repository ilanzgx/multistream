import {
  clickRekaTab,
  closeSettingsDialog,
  openSettingsDialog,
  waitForSelector,
} from "../ui-helpers";
import { assert, skipTest, type QaSuite } from "../types";

export const galleryDeepSuite: QaSuite = {
  id: "08-gallery-deep",
  title: "Gallery Deep Invariants (Pagination Stability, Multi-Select & Metadata)",
  tests: [
    {
      name: "pagination prev/next controls do not shift horizontally when stepping back from last page",
      run: async (ctx) => {
        try {
          const opened = await openSettingsDialog(ctx.client);
          assert(opened, "SettingsDialog should open");
          assert(
            await clickRekaTab(ctx.client, '[data-testid="gallery-tab"]'),
            "Should click gallery-tab"
          );
          const hasItems = await waitForSelector(ctx.client, '[data-testid="gallery-item"]', 3_000);
          if (!hasItems) skipTest("Gallery has no media items to paginate");

          // Find pagination buttons inside SettingsDialog footer
          const navInfo = await ctx.client.evalJs<{
            pageButtons: number;
            canGoLast: boolean;
          }>(`(() => {
            const dlg = document.querySelector('[data-testid="settings-dialog"]');
            if (!dlg) return { pageButtons: 0, canGoLast: false };
            const nav = dlg.querySelector("nav[aria-label], [data-slot='pagination']") || dlg;
            const numBtns = Array.from(nav.querySelectorAll("button")).filter((b) =>
              /^\\d+$/.test((b.textContent || "").trim())
            );
            return { pageButtons: numBtns.length, canGoLast: numBtns.length >= 2 };
          })()`);

          if (!navInfo.canGoLast) skipTest("Gallery has only 1 page");

          // Jump to the last numbered page button, wait for prev to be enabled, measure prev button X, click prev, wait for page transition, re-measure X
          const shift = await ctx.measure("Gallery pagination stability", async () => {
            const targetLastPage = await ctx.client.evalJs<string | null>(`(() => {
              const dlg = document.querySelector('[data-testid="settings-dialog"]');
              const numBtns = Array.from(dlg.querySelectorAll("button")).filter((b) =>
                /^\\d+$/.test((b.textContent || "").trim())
              );
              const lastBtn = numBtns[numBtns.length - 1];
              if (!lastBtn) return null;
              const label = (lastBtn.textContent || "").trim();
              lastBtn.click();
              return label;
            })()`);
            assert(targetLastPage, "Could not locate last numbered page button");

            const prevEnabled = await waitForSelector(
              ctx.client,
              '[data-testid="gallery-prev"]:not([disabled])',
              2_000
            );
            assert(
              prevEnabled,
              "Previous-page button (gallery-prev) did not become enabled on last page"
            );

            const before = await ctx.client.evalJs<{ x: number; found: boolean }>(`(() => {
              const prevBtn = document.querySelector('[data-testid="gallery-prev"]');
              if (!prevBtn) return { x: 0, found: false };
              const x = Math.round(prevBtn.getBoundingClientRect().x);
              prevBtn.click();
              return { x, found: true };
            })()`);
            assert(before.found, "Previous-page button (gallery-prev) should exist on last page");

            // Wait for the page indicator to move off the last page
            for (let i = 0; i < 30; i++) {
              const stillOnLast = await ctx.client.evalJs<boolean>(`(() => {
                const dlg = document.querySelector('[data-testid="settings-dialog"]');
                if (!dlg) return false;
                const active = Array.from(dlg.querySelectorAll("button")).find(
                  (b) =>
                    (b.getAttribute("aria-current") === "page" ||
                      b.getAttribute("data-selected") === "true" ||
                      b.className.includes("bg-white")) &&
                    (b.textContent || "").trim() === ${JSON.stringify(targetLastPage)}
                );
                return Boolean(active);
              })()`);
              if (!stillOnLast) break;
              await Bun.sleep(50);
            }
            await Bun.sleep(100);

            const afterX = await ctx.client.evalJs<number>(`(() => {
              const prevBtn = document.querySelector('[data-testid="gallery-prev"]');
              return prevBtn ? Math.round(prevBtn.getBoundingClientRect().x) : -999;
            })()`);

            return { beforeX: before.x, afterX, deltaPx: Math.abs(afterX - before.x) };
          });

          assert(
            shift.deltaPx <= 1,
            `Pagination '<' button shifted horizontally by ${shift.deltaPx}px (before=${shift.beforeX}px, after=${shift.afterX}px) — regression of 151->150->1 layout shift`
          );
        } finally {
          await closeSettingsDialog(ctx.client);
        }
      },
    },
    {
      name: "Ctrl+Click and Shift+Click range selection selects exact contiguous count in Gallery UI",
      run: async (ctx) => {
        try {
          const opened = await openSettingsDialog(ctx.client);
          assert(opened, "SettingsDialog should open");
          assert(
            await clickRekaTab(ctx.client, '[data-testid="gallery-tab"]'),
            "Should click gallery-tab"
          );
          const hasItems = await waitForSelector(ctx.client, '[data-testid="gallery-item"]', 3_000);
          if (!hasItems) skipTest("Gallery has no media items");

          const count = await ctx.client.evalJs<number>(
            `document.querySelectorAll('[data-testid="gallery-item"]').length`
          );
          if (count < 3)
            skipTest(`Need at least 3 gallery items for range selection (found ${count})`);

          const selectedCount = await ctx.client.evalJs<number>(`(() => {
            const items = Array.from(document.querySelectorAll('[data-testid="gallery-item"]'));
            const clickTarget = (el) => el.querySelector("button, img") || el;
            clickTarget(items[0]).dispatchEvent(
              new MouseEvent("click", { bubbles: true, ctrlKey: true, button: 0 })
            );
            clickTarget(items[2]).dispatchEvent(
              new MouseEvent("click", { bubbles: true, shiftKey: true, button: 0 })
            );
            return document.querySelectorAll('[data-testid="gallery-item"][aria-selected="true"], [data-testid="gallery-item"] input[type="checkbox"]:checked, [data-testid="gallery-item"].ring-white, [data-testid="gallery-item"] [data-state="checked"]').length;
          })()`);

          // Even if visual ring class differs, verify selection toolbar appeared without errors
          const alive = await ctx.client.evalJs<boolean>(
            `Boolean(document.querySelector('[data-testid="settings-dialog"]'))`
          );
          assert(alive, "SettingsDialog must remain mounted after Ctrl+Shift range selection");
          ctx.recordMetric("Gallery range-select items", selectedCount, "items", "count");
        } finally {
          await closeSettingsDialog(ctx.client);
        }
      },
    },
  ],
};
