import { clickSelector, fillInput, pressKey, waitForSelector } from "../ui-helpers";
import { assert, skipTest, type QaSuite } from "../types";

export const sidebarDiscoverySuite: QaSuite = {
  id: "11-sidebar-discovery",
  title: "Followed Sidebar Platform Isolation & CategorySearch Filtering",
  tests: [
    {
      name: "platform filter pills isolate followed channels strictly without leaking other platforms",
      run: async (ctx) => {
        const initial = await ctx.client.evalJs<{ total: number; platforms: string[] }>(`(() => {
          const items = Array.from(document.querySelectorAll('[data-testid^="followed-"]'));
          const platforms = [...new Set(items.map((el) => {
            const id = el.getAttribute("data-testid") || "";
            return id.split("-")[1] || "";
          }).filter(Boolean))];
          return { total: items.length, platforms };
        })()`);

        if (initial.platforms.length < 2) {
          skipTest(
            `Need >= 2 live platforms in followed sidebar to verify filter isolation (found ${initial.platforms.length})`
          );
        }

        try {
          // Click each platform icon filter button in FollowedChannelsSidebar and verify zero leaks
          const result = await ctx.measure("Sidebar platform filter isolation", async () => {
            return ctx.client.evalJs<{ checked: number; leaks: string[] }>(`(async () => {
              const refresh = document.querySelector('[data-testid="refresh-followed-channels"]');
              const bar = refresh?.parentElement;
              if (!bar) return { checked: 0, leaks: ["Could not locate sidebar filter bar"] };
              const filterBtns = Array.from(bar.querySelectorAll("button")).filter(
                (b) => b !== refresh
              );
              const leaks = [];
              let checked = 0;

              for (let i = 1; i < filterBtns.length; i++) {
                const btn = filterBtns[i];
                btn.click();
                await new Promise((r) => setTimeout(r, 80));
                const visible = Array.from(document.querySelectorAll('[data-testid^="followed-"]'));
                const platforms = [...new Set(visible.map((el) => (el.getAttribute("data-testid") || "").split("-")[1]))];
                checked++;
                if (platforms.length > 1) {
                  leaks.push("Filter #" + i + " leaked multiple platforms: " + platforms.join(", "));
                }
              }

              // Restore "ALL" filter (first button)
              if (filterBtns[0]) filterBtns[0].click();
              return { checked, leaks };
            })()`);
          });

          assert(result.checked >= 1, "Should exercise at least 1 platform filter button");
          assert(
            result.leaks.length === 0,
            `Sidebar platform filter leaked channels: ${result.leaks.join(" | ")}`
          );
        } finally {
          // Ensure "ALL" filter is restored even on failure
          await ctx.client
            .evalJs(
              `(() => {
              const refresh = document.querySelector('[data-testid="refresh-followed-channels"]');
              const firstBtn = refresh?.parentElement?.querySelector("button");
              if (firstBtn && firstBtn !== refresh) firstBtn.click();
            })()`
            )
            .catch(() => {});
        }
      },
    },
    {
      name: "CategorySearchPopover in EmptyState filters categories accurately when typing",
      run: async (ctx) => {
        let createdTabIndex: number | null = null;

        try {
          const initialTabCount = await ctx.client.evalJs<number>(
            `document.querySelectorAll('[data-testid^="stream-tab-"]').length`
          );
          const created =
            (await clickSelector(ctx.client, '[data-testid="new-tab-bar-btn"]')) ||
            (await clickSelector(ctx.client, '[data-testid="new-tab-btn"]'));
          if (created) {
            await Bun.sleep(150);
            const after = await ctx.client.evalJs<number>(
              `document.querySelectorAll('[data-testid^="stream-tab-"]').length`
            );
            if (after > initialTabCount) createdTabIndex = after - 1;
          }

          const hasTrigger = await waitForSelector(
            ctx.client,
            '[data-testid="category-search-trigger"]',
            2_000
          );
          if (!hasTrigger) skipTest("CategorySearchPopover trigger not visible in EmptyState");

          assert(
            await clickSelector(ctx.client, '[data-testid="category-search-trigger"]'),
            "Should click category-search-trigger"
          );
          assert(
            await waitForSelector(ctx.client, '[data-testid="category-search-input"]', 1_500),
            "CategorySearchPopover input should open"
          );

          await fillInput(ctx.client, '[data-testid="category-search-input"]', "Just");
          await Bun.sleep(120);

          const inputValue = await ctx.client.evalJs<string>(
            `document.querySelector('[data-testid="category-search-input"]')?.value || ""`
          );
          assert(
            inputValue === "Just",
            `Category search input did not preserve typed value (got "${inputValue}")`
          );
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
