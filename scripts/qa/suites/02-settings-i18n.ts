import { closeSettingsDialog, openSettingsDialog } from "../ui-helpers";
import { assert, assertEqual, type QaSuite } from "../types";

export const settingsI18nSuite: QaSuite = {
  id: "02-settings-i18n",
  title: "Vertical SettingsDialog & Multi-Locale Layout",
  tests: [
    {
      name: "vertical sidebar renders all tabs with aligned header close button",
      run: async (ctx) => {
        try {
          const opened = await openSettingsDialog(ctx.client);
          assert(opened, "SettingsDialog should be open");

          const layout = await ctx.client.evalJs<{
            open: boolean;
            tabCount: number;
            orientation: string | null;
            diffPx: number;
            clippedTabs: string[];
          }>(`(() => {
            const dlg = document.querySelector('[data-testid="settings-dialog"]');
            if (!dlg) return { open: false, tabCount: 0, orientation: null, diffPx: 999, clippedTabs: [] };
            const tabs = Array.from(dlg.querySelectorAll('[role="tab"]'));
            const tabList = dlg.querySelector('[role="tablist"]');
            const header = dlg.querySelector("header");
            const closeBtn = dlg.querySelector('[data-slot="dialog-close"]');
            const hr = header?.getBoundingClientRect();
            const cr = closeBtn?.getBoundingClientRect();
            const diffPx = hr && cr
              ? Math.abs(Math.round(((cr.top + cr.bottom) / 2) - ((hr.top + hr.bottom) / 2)))
              : 999;
            const clippedTabs = tabs
              .filter((t) => {
                const span = t.querySelector("span");
                return span ? span.scrollWidth > span.clientWidth + 1 : false;
              })
              .map((t) => t.textContent?.trim() || "");
            return {
              open: true,
              tabCount: tabs.length,
              orientation: tabList?.getAttribute("aria-orientation") ?? null,
              diffPx,
              clippedTabs,
            };
          })()`);

          assert(layout.open, "SettingsDialog should be open");
          assertEqual(layout.orientation, "vertical", "TabsList should have vertical orientation");
          assert(layout.tabCount >= 5, `Expected >= 5 tabs on desktop, got ${layout.tabCount}`);
          assert(
            layout.diffPx <= 2,
            `Close button vertical misalignment in header (${layout.diffPx}px)`
          );
          assert(
            layout.clippedTabs.length === 0,
            `Clipped sidebar tabs: ${layout.clippedTabs.join(", ")}`
          );
        } finally {
          await closeSettingsDialog(ctx.client);
        }
      },
    },
    {
      name: "long locales (de, pt, id) render without overflow or clipped sidebar labels",
      run: async (ctx) => {
        const originalLocale = await ctx.client.evalJs<string | null>(
          `localStorage.getItem("locale")`
        );
        const localeToLabel: Record<string, string> = {
          en: "English",
          pt: "Português",
          es: "Español",
          de: "Deutsch",
          ru: "Русский",
          cn: "简体中文",
          fr: "Français",
          tr: "Türkçe",
          hi: "हिन्दी",
          id: "Bahasa Indonesia",
        };
        const knownLabels = Object.values(localeToLabel);
        let originalEffectiveLabel: string | null = originalLocale
          ? (localeToLabel[originalLocale] ?? null)
          : null;

        ctx.onCleanup(async () => {
          if (originalEffectiveLabel) {
            await ctx.client
              .evalJs(
                `(() => {
              const btns = Array.from(document.querySelectorAll('[data-testid="settings-dialog"] button'));
              const target = btns.find((b) => b.textContent?.trim().includes(${JSON.stringify(originalEffectiveLabel)}));
              if (target) target.click();
            })()`
              )
              .catch(() => {});
            await Bun.sleep(60);
          }
          if (originalLocale === null) {
            await ctx.client.evalJs(`localStorage.removeItem("locale")`).catch(() => {});
          }
          await closeSettingsDialog(ctx.client).catch(() => {});
        });

        const opened = await openSettingsDialog(ctx.client);
        assert(opened, "SettingsDialog should be open");

        if (!originalEffectiveLabel) {
          originalEffectiveLabel = await ctx.client.evalJs<string | null>(`(() => {
            const labels = ${JSON.stringify(knownLabels)};
            const btns = Array.from(document.querySelectorAll('[data-testid="settings-dialog"] button'));
            const active = btns.find((b) => {
              const text = b.textContent?.trim() || "";
              if (!labels.some((l) => text.includes(l))) return false;
              return (
                b.getAttribute("aria-pressed") === "true" ||
                b.getAttribute("data-state") === "active" ||
                b.className.includes("border-white") ||
                b.className.includes("bg-white")
              );
            });
            return active ? labels.find((l) => (active.textContent || "").includes(l)) || null : null;
          })()`);
        }

        const targetLabels = ["Deutsch", "Bahasa Indonesia", "Português"];
        for (const langLabel of targetLabels) {
          const switched = await ctx.client.evalJs<boolean>(`(() => {
            const btns = Array.from(document.querySelectorAll('[data-testid="settings-dialog"] button'));
            const target = btns.find((b) => b.textContent?.trim().includes(${JSON.stringify(langLabel)}));
            if (!target) return false;
            target.click();
            return true;
          })()`);
          assert(switched, `Could not click language button "${langLabel}"`);
          await Bun.sleep(80);

          const check = await ctx.client.evalJs<{
            clipped: string[];
            overflowX: boolean;
          }>(`(() => {
            const dlg = document.querySelector('[data-testid="settings-dialog"]');
            const tabs = Array.from(dlg.querySelectorAll('[role="tab"]'));
            const clipped = tabs
              .filter((t) => {
                const span = t.querySelector("span");
                return span ? span.scrollWidth > span.clientWidth + 1 : false;
              })
              .map((t) => t.textContent?.trim() || "");
            return {
              clipped,
              overflowX: dlg.scrollWidth > dlg.clientWidth + 2,
            };
          })()`);

          assert(
            check.clipped.length === 0,
            `Clipped tabs in ${langLabel}: ${check.clipped.join(", ")}`
          );
          assert(!check.overflowX, `Horizontal overflow in SettingsDialog for ${langLabel}`);
        }
      },
    },
  ],
};
