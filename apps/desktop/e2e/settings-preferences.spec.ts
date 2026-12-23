import { test, expect } from "@playwright/test";

test.describe("Settings & i18n Preferences E2E Test", () => {
  test.beforeEach(async ({ page }) => {
    // Arrange: clean persistent state and mark onboarding as complete
    await page.goto("/");
    await page.evaluate(() => {
      localStorage.clear();
      localStorage.setItem("locale", "en");
      localStorage.setItem("preferences.onboardingCompleted", "true");
      localStorage.setItem("preferences.sidebarOpen", "true");
    });
    await page.reload();
  });

  test("settings stays centered through the opening transition", async ({ page }) => {
    // Arrange
    const dialog = page.getByTestId("settings-dialog");

    // Act
    await page.getByTestId("settings-btn").click();
    const measurements = await dialog.evaluate(async (element) => {
      const flags = element.querySelectorAll('[data-testid="settings-languages"] button svg');
      const measure = () => {
        const { x, y } = element.getBoundingClientRect();
        const positions = Array.from(flags, (flag) => {
          const { x, y } = flag.getBoundingClientRect();
          return [x, y];
        });
        return { x, y, positions, transform: getComputedStyle(element).transform };
      };
      const initial = measure();
      await Promise.all(element.getAnimations().map((animation) => animation.finished));
      return [initial, measure()];
    });

    // Assert
    expect(measurements[0]?.positions).toHaveLength(10);
    expect(measurements[0]).toEqual(measurements[1]);
    expect(measurements[0]?.transform).toBe("none");
  });

  test("settings tabs leave space between labels without clipping", async ({ page }) => {
    // Arrange
    const tabs = page.getByTestId("settings-dialog").getByRole("tab");
    // Act
    await page.getByTestId("settings-btn").click();
    await tabs.first().waitFor();
    const layout = await tabs.evaluateAll((buttons) =>
      buttons.map((button, index) => {
        const label = button.querySelector("span")!;
        const previous = buttons[index - 1];
        return {
          clipped: label.scrollWidth > label.clientWidth,
          touches: previous
            ? previous.getBoundingClientRect().right >= button.getBoundingClientRect().left
            : false,
        };
      })
    );
    // Assert
    expect(layout.every(({ clipped, touches }) => !clipped && !touches)).toBe(true);
  });

  test("settings dialog opens and allows switching language to Portuguese", async ({ page }) => {
    // Act: open settings dialog
    await page.getByTestId("settings-btn").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();

    // Assert: English title is present
    await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();

    // Act: click Portuguese language option (button with label "Português")
    const ptButton = dialog.getByRole("button", { name: "Português", exact: true });
    await expect(ptButton).toBeVisible();
    await ptButton.click();

    // Assert: UI title dynamically updates to Portuguese "Configurações"
    await expect(page.getByRole("heading", { name: "Configurações" })).toBeVisible();

    // Assert: localStorage now retains 'pt'
    const storedLocale = await page.evaluate(() => localStorage.getItem("locale"));
    expect(storedLocale).toMatch(/^pt/);
  });

  test("settings dialog renders tabs and switches between them correctly", async ({ page }) => {
    // Act: open settings dialog
    await page.getByTestId("settings-btn").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();

    // Assert: default tab (General) shows Language section
    await expect(dialog.getByText("Language", { exact: false }).first()).toBeVisible();

    // Act: click Data tab
    await dialog.getByRole("tab", { name: "Data" }).click();

    // Assert: Data tab content is visible (Export Data button)
    await expect(dialog.getByRole("button", { name: "Export Data" })).toBeVisible();

    // Act: click Connections tab
    await dialog.getByRole("tab", { name: "Connections" }).click();

    // Assert: Connections tab content is visible (Accounts heading)
    await expect(dialog.getByText("Accounts").first()).toBeVisible();

    // Act: click About tab
    await dialog.getByRole("tab", { name: "About" }).click();

    // Assert: About tab content is visible (Multistream heading and license)
    await expect(dialog.getByRole("heading", { name: "Multistream" })).toBeVisible();
    await expect(dialog.getByText("License").first()).toBeVisible();

    // Act: close dialog via close button
    await dialog.getByRole("button", { name: "Close" }).first().click();

    // Assert: dialog is closed
    await expect(dialog).not.toBeVisible();
  });
});
