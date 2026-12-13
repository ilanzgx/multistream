import { test, expect } from "@playwright/test";

test.describe("Onboarding Tour E2E Test", () => {
  test.beforeEach(async ({ page }) => {
    // Arrange: clean persistent state and do NOT mark onboarding as completed
    await page.goto("/");
    await page.evaluate(() => {
      localStorage.clear();
      localStorage.setItem("locale", "en");
      // preferences.onboardingCompleted is omitted/false
    });
    await page.reload();
  });

  test("onboarding tour appears automatically when onboardingCompleted is false", async ({
    page,
  }) => {
    // Assert: onboarding dialog is visible automatically
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();

    // Act: click skip or next button to finish tour
    const skipBtn = page.getByRole("button", { name: /Skip/i });
    await expect(skipBtn).toBeVisible();
    await skipBtn.click();

    // Assert: onboarding dialog closes
    await expect(dialog).not.toBeVisible();
  });

  test("switches workspace previews without changing saved tabs", async ({ page }) => {
    // Arrange
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("navigation").getByRole("button").nth(1).click();
    const saved = await page.evaluate(() => localStorage.getItem("multistream.tabs"));
    await expect(dialog.getByText("gaules")).toBeVisible();

    // Act
    await dialog.getByRole("button", { name: "League of Legends" }).click();

    // Assert
    await expect(dialog.getByText("lolesports")).toBeVisible();
    await expect(dialog.getByText("gaules")).toBeHidden();
    expect(await page.evaluate(() => localStorage.getItem("multistream.tabs"))).toBe(saved);
  });

  test("keeps navigation usable on every step in a short window", async ({ page }) => {
    // Arrange
    await page.setViewportSize({ width: 800, height: 500 });
    const dialog = page.getByRole("dialog");
    const steps = dialog.getByRole("navigation").getByRole("button");
    await expect(steps.first()).toBeVisible();

    for (const step of await steps.all()) {
      // Act
      await step.click();

      // Assert
      await expect(step).toHaveAttribute("aria-current", "step");
      await expect(dialog.locator("footer button").last()).toBeInViewport({ ratio: 1 });
    }

    // Act
    await dialog.locator("footer button").last().click();

    // Assert
    await expect(dialog).not.toBeVisible();
  });
});
