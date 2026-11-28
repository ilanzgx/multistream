import { test, expect } from "@playwright/test";

test("removes the previous YouTube broadcast after ten distinct offline observations", async ({
  page,
}) => {
  // Arrange
  let observationId = 1;
  const channel = "@sports";
  const videoId = "OldStream01";
  await page.exposeFunction("readYouTubeObservation", () =>
    observationId === 1
      ? [
          {
            channel,
            observationId,
            isLive: true,
            videoId,
            displayName: "Sports",
            avatarUrl: "/128x128.png",
            viewerCount: 500,
          },
        ]
      : [{ channel, observationId, isLive: false }]
  );
  await page.addInitScript(
    (favorite) => {
      localStorage.clear();
      localStorage.setItem("preferences.onboardingCompleted", "true");
      localStorage.setItem("preferences.followedSidebarOpen", "true");
      localStorage.setItem(
        "favorites",
        JSON.stringify([{ channel: favorite.channel, platform: "youtube", addedAt: 1 }])
      );
      localStorage.setItem(
        "recents",
        JSON.stringify([{ channel: favorite.videoId, platform: "youtube", addedAt: 1 }])
      );
      Object.defineProperty(window, "__TAURI_INTERNALS__", {
        value: {
          metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
          transformCallback: () => 1,
          invoke: async (cmd: string) => {
            if (cmd === "youtube_check_channels_status") {
              return (
                window as Window & { readYouTubeObservation(): Promise<unknown> }
              ).readYouTubeObservation();
            }
            if (cmd === "check_network_connectivity") return true;
            return null;
          },
        },
      });
    },
    { channel, videoId }
  );
  await page.goto("/");
  const card = page.getByTestId("followed-youtube-" + videoId);
  const refresh = page.getByTestId("refresh-followed-channels");
  await expect(card).toContainText("500");

  // Act
  for (observationId = 2; observationId <= 10; observationId++) {
    await refresh.click();
    await expect(refresh).toBeEnabled();
    await expect(card).toContainText("500");
  }

  // Assert
  observationId = 10;
  await refresh.click();
  await expect(refresh).toBeEnabled();
  await expect(card).toBeVisible();
  observationId = 11;
  await refresh.click();
  await expect(card).toHaveCount(0);
});
