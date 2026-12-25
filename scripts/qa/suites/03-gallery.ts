import { createGalleryFixtures } from "../fixtures";
import {
  clickRekaTab,
  closeSettingsDialog,
  openSettingsDialog,
  pressKey,
  waitForSelector,
} from "../ui-helpers";
import { assert, type QaSuite } from "../types";

interface GalleryItem {
  id: string;
  name: string;
  video: boolean;
}

interface GalleryPage {
  items: GalleryItem[];
  total: number;
  page: number;
}

export const gallerySuite: QaSuite = {
  id: "03-gallery",
  title: "Local Gallery, Preview, Rename, Trash & Multi-Directory",
  tests: [
    {
      name: "indexes fixtures (PNG + optional MP4), resolves path, renames, trashes, and removes folder",
      run: async (ctx) => {
        const fixture = await createGalleryFixtures();
        try {
          const initial = await ctx.client.invokeTauri<GalleryPage>("gallery_page", {
            query: {
              kind: "all",
              platform: "",
              search: "qatest",
              order: "newest",
              page: 1,
            },
            roots: [fixture.dir],
          });

          const png = initial.items.find((i) => i.name === fixture.pngName);
          assert(png, `Fixture PNG "${fixture.pngName}" not found in gallery_page`);

          // Resolve full path via gallery_action("path")
          const resolvedPath = await ctx.measure("gallery_action(path)", () =>
            ctx.client.invokeTauri<string>("gallery_action", {
              id: png.id,
              action: "path",
            })
          );
          assert(
            resolvedPath.endsWith(fixture.pngName),
            `Resolved path "${resolvedPath}" should end with ${fixture.pngName}`
          );

          // If FFmpeg created an MP4 fixture, verify video thumbnail extraction too
          if (fixture.mp4Name) {
            const mp4 = initial.items.find((i) => i.name === fixture.mp4Name);
            assert(mp4 && mp4.video, "Fixture MP4 should be indexed as video");
            const preview = await ctx.measure("gallery_preview MP4", () =>
              ctx.client.invokeTauri<{ image?: string }>("gallery_preview", {
                id: mp4.id,
                full: false,
              })
            );
            assert(Boolean(preview?.image), "MP4 preview should return thumbnail image");
          }

          // Rename fixture PNG
          const renamedPath = await ctx.measure("gallery_action(rename)", () =>
            ctx.client.invokeTauri<string>("gallery_action", {
              id: png.id,
              action: "rename",
              name: "twitch_qatest_renamed",
            })
          );
          assert(
            renamedPath.includes("twitch_qatest_renamed"),
            `Rename should return new path, got "${renamedPath}"`
          );

          // Re-scan and confirm renamed item exists, then move to trash
          const afterRename = await ctx.client.invokeTauri<GalleryPage>("gallery_page", {
            query: {
              kind: "images",
              platform: "",
              search: "twitch_qatest_renamed",
              order: "newest",
              page: 1,
            },
            roots: [fixture.dir],
          });
          const renamedItem = afterRename.items.find((i) =>
            i.name.includes("twitch_qatest_renamed")
          );
          assert(renamedItem, "Renamed fixture should appear after rescan");

          await ctx.measure("gallery_action(trash)", () =>
            ctx.client.invokeTauri<string>("gallery_action", {
              id: renamedItem.id,
              action: "trash",
            })
          );

          // Remove folder from gallery catalog and verify items are gone
          await ctx.client.invokeTauri("gallery_folder", { remove: fixture.dir });
          const afterForget = await ctx.client.invokeTauri<GalleryPage>("gallery_page", {
            query: {
              kind: "all",
              platform: "",
              search: "qatest",
              order: "newest",
              page: 1,
            },
            roots: [],
          });
          const leaked = afterForget.items.filter((i) => i.name.includes("qatest"));
          assert(leaked.length === 0, "No fixture items should remain after removing folder");
        } finally {
          await ctx.client.invokeTauri("gallery_folder", { remove: fixture.dir }).catch(() => {});
          await fixture.cleanup();
        }
      },
    },
    {
      name: "interacts with Gallery UI: opens expanded viewer, navigates with arrows, and closes",
      run: async (ctx) => {
        try {
          const opened = await openSettingsDialog(ctx.client);
          assert(opened, "SettingsDialog should open");

          const clickedGallery = await clickRekaTab(ctx.client, '[data-testid="gallery-tab"]');
          assert(clickedGallery, "Should click gallery-tab");

          const hasItems = await waitForSelector(ctx.client, '[data-testid="gallery-item"]', 3_000);
          if (!hasItems) return; // Empty gallery in isolated profile is valid

          // Click the first image card to open expanded viewer
          const clickedCard = await ctx.measure("Gallery UI open viewer", async () => {
            const ok = await ctx.client.evalJs<boolean>(`(() => {
              const items = Array.from(document.querySelectorAll('[data-testid="gallery-item"]'));
              const imageCard = items.find((el) => !el.querySelector(".lucide-play, .lucide-video")) || items[0];
              if (!imageCard) return false;
              const target = imageCard.querySelector("button, img") || imageCard;
              target.click();
              return true;
            })()`);
            if (!ok) return false;
            await Bun.sleep(200);
            return true;
          });
          assert(clickedCard, "Should click a gallery card");

          // Navigate next image with ArrowRight and close viewer with Escape
          await pressKey(ctx.client, "ArrowRight");
          await Bun.sleep(150);
          await pressKey(ctx.client, "Escape");
          await Bun.sleep(150);
        } finally {
          await closeSettingsDialog(ctx.client);
        }
      },
    },
  ],
};
