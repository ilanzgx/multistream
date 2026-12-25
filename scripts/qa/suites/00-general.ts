import { createGalleryFixtures } from "../fixtures";
import { closeSettingsDialog, openSettingsDialog } from "../ui-helpers";
import { assert, type QaSuite } from "../types";

interface GalleryPageResult {
  items: { id: string; name: string; video: boolean }[];
  total: number;
  page: number;
}

interface GalleryPreviewResult {
  image?: string;
}

export const generalSuite: QaSuite = {
  id: "00-general",
  title: "General App Smoke & Benchmark",
  tests: [
    {
      name: "full-app smoke + IPC round-trip benchmark (10 samples)",
      run: async (ctx) => {
        const samples: number[] = [];
        for (let i = 0; i < 10; i++) {
          const t0 = performance.now();
          const supported = await ctx.client.invokeTauri<boolean>("is_recording_supported_cmd");
          samples.push(performance.now() - t0);
          assert(typeof supported === "boolean", "is_recording_supported_cmd must return boolean");
        }
        const avg = samples.reduce((a, b) => a + b, 0) / samples.length;
        const max = Math.max(...samples);
        ctx.recordMetric(
          "IPC round-trip (avg / 10x)",
          avg,
          `min ${Math.min(...samples).toFixed(1)}ms · max ${max.toFixed(1)}ms`
        );

        const domStats = await ctx.client.evalJs<{ nodes: number; iframes: number }>(
          `(() => ({
            nodes: document.getElementsByTagName("*").length,
            iframes: document.querySelectorAll("iframe").length
          }))()`
        );
        assert(domStats.nodes > 50, "App DOM should be mounted");
        ctx.recordMetric(
          "Active DOM nodes",
          domStats.nodes,
          `${domStats.iframes} iframes`,
          "nodes"
        );
      },
    },
    {
      name: "benchmark: open SettingsDialog, cycle all tabs, and close",
      run: async (ctx) => {
        await closeSettingsDialog(ctx.client);
        ctx.onCleanup(() => closeSettingsDialog(ctx.client));

        await ctx.measure("SettingsDialog open", async () => {
          const opened = await openSettingsDialog(ctx.client);
          assert(opened, "SettingsDialog did not appear");
        });

        const tabCount = await ctx.client.evalJs<number>(
          `document.querySelectorAll('[data-testid="settings-dialog"] [role="tab"]').length`
        );
        assert(tabCount >= 4, `Expected at least 4 settings tabs, found ${tabCount}`);

        await ctx.measure(
          "SettingsDialog full tab cycle",
          async () => {
            for (let i = 0; i < tabCount; i++) {
              const active = await ctx.client.evalJs<boolean>(`(async () => {
                const tabs = document.querySelectorAll('[data-testid="settings-dialog"] [role="tab"]');
                const tab = tabs[${i}];
                if (!tab) return false;
                tab.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
                tab.click();
                const deadline = performance.now() + 500;
                while (performance.now() < deadline) {
                  if (tab.getAttribute("data-state") === "active") return true;
                  await new Promise((r) => setTimeout(r, 20));
                }
                return tab.getAttribute("data-state") === "active";
              })()`);
              assert(active, `Settings tab #${i} did not become active after click`);
            }
          },
          `${tabCount} tabs`
        );
      },
    },
    {
      name: "benchmark: Gallery scan + cold vs warm thumbnail cache",
      run: async (ctx) => {
        const fixture = await createGalleryFixtures();
        try {
          const page = await ctx.measure("gallery_page (scan fixture)", () =>
            ctx.client.invokeTauri<GalleryPageResult>("gallery_page", {
              query: {
                kind: "all",
                platform: "",
                search: "qatest",
                order: "newest",
                page: 1,
              },
              roots: [fixture.dir],
            })
          );

          assert(page.items.length >= 1, "Fixture folder should index at least 1 item");
          const pngItem = page.items.find((i) => i.name === fixture.pngName);
          assert(pngItem, "Fixture PNG should be indexed");

          const coldStart = performance.now();
          const cold = await ctx.client.invokeTauri<GalleryPreviewResult>("gallery_preview", {
            id: pngItem.id,
            full: false,
          });
          const coldMs = performance.now() - coldStart;
          assert(Boolean(cold?.image), "Cold gallery_preview must return image data");

          const warmStart = performance.now();
          const warm = await ctx.client.invokeTauri<GalleryPreviewResult>("gallery_preview", {
            id: pngItem.id,
            full: false,
          });
          const warmMs = performance.now() - warmStart;
          assert(Boolean(warm?.image), "Warm gallery_preview must return image data");

          ctx.recordMetric("gallery_preview PNG (cold)", coldMs);
          ctx.recordMetric(
            "gallery_preview PNG (warm)",
            warmMs,
            coldMs > 0 ? `${(coldMs / Math.max(warmMs, 0.1)).toFixed(1)}x speedup` : undefined
          );
        } finally {
          await ctx.client.invokeTauri("gallery_folder", { remove: fixture.dir }).catch(() => {});
          await fixture.cleanup();
        }
      },
    },
  ],
};
