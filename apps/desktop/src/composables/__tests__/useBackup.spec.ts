import { effectScope, EffectScope } from "vue";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { useBackup, validateBackupData } from "../useBackup";
import type { BackupData } from "../useBackup";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => vi.fn()),
}));

vi.mock("vue-i18n", () => ({
  useI18n: () => ({
    locale: { value: "en" },
    t: (key: string) => key,
  }),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  save: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-fs", () => ({
  writeTextFile: vi.fn(),
}));

vi.mock("@tauri-apps/api/path", () => ({
  downloadDir: vi.fn(),
  join: vi.fn(),
}));

describe("useBackup composable unit tests", () => {
  let scope: EffectScope;
  let backupComposable: ReturnType<typeof useBackup>;

  const validBackup: BackupData = {
    version: 1,
    app: "multistream",
    exportedAt: 1700000000000,
    streams: [
      { id: "1", channel: "twitch_streamer", platform: "twitch" },
      { id: "2", channel: "kick_streamer", platform: "kick" },
    ],
    favorites: [{ channel: "fav_streamer", platform: "youtube", addedAt: 1600000000000 }],
    recents: [{ channel: "recent_streamer", platform: "kick", addedAt: 1650000000000 }],
    preferences: {
      selectedChat: "twitch_streamer",
      sidebarOpen: false,
      notificationsEnabled: true,
      locale: "pt",
    },
    watchHistory: {
      "twitch:twitch_streamer": 120000,
    },
  };

  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    scope = effectScope();
    backupComposable = scope.run(() => useBackup())!;
  });

  afterEach(() => {
    scope?.stop();
    delete (globalThis as any).document;
  });

  describe("validateBackupData", () => {
    it("should validate a correct backup structure", () => {
      expect(validateBackupData(validBackup)).toBe(true);
    });

    it("should reject backup with missing fields or wrong app name", () => {
      const invalidApp = { ...validBackup, app: "other_app" as any };
      expect(validateBackupData(invalidApp)).toBe(false);

      const invalidVersion = { ...validBackup, version: "1" as any };
      expect(validateBackupData(invalidVersion)).toBe(false);
    });

    it("should reject backup with invalid streams structure", () => {
      const invalidStreams = {
        ...validBackup,
        streams: [{ id: "1", channel: "invalid", platform: "invalid_platform" as any }],
      };
      expect(validateBackupData(invalidStreams)).toBe(false);
    });

    it("should reject backup with invalid preferences structure", () => {
      const invalidPreferences = {
        ...validBackup,
        preferences: { sidebarOpen: "yes" } as any, // should be boolean
      };
      expect(validateBackupData(invalidPreferences)).toBe(false);
    });

    it("should reject backup with invalid locale", () => {
      // Arrange
      const invalidLocale = {
        ...validBackup,
        preferences: { ...validBackup.preferences, locale: 123 } as any,
      };

      // Act & Assert
      expect(validateBackupData(invalidLocale)).toBe(false);
    });

    it("should reject backup with invalid watchHistory structure", () => {
      // Arrange
      const invalidHistory = {
        ...validBackup,
        watchHistory: { "twitch:streamer": "100" } as any, // should be number
      };

      const invalidHistoryArray = {
        ...validBackup,
        watchHistory: [] as any, // should be object
      };

      const invalidImmersiveMode = {
        ...validBackup,
        preferences: { ...validBackup.preferences, immersiveModeEnabled: "not-a-bool" } as any,
      };

      // Act & Assert
      expect(validateBackupData(invalidHistory)).toBe(false);
      expect(validateBackupData(invalidHistoryArray)).toBe(false);
      expect(validateBackupData(invalidImmersiveMode)).toBe(false);
    });

    it("should reject backup with invalid favorite or recent structure", () => {
      // Arrange
      const invalidFavorite = {
        ...validBackup,
        favorites: [{ channel: "test", platform: "twitch" }] as any, // missing addedAt
      };

      const invalidRecentIframe = {
        ...validBackup,
        recents: [{ channel: "test", platform: "kick", addedAt: 123, iframeUrl: 123 }] as any, // invalid iframeUrl
      };

      const invalidStreamIframe = {
        ...validBackup,
        streams: [{ id: "1", channel: "test", platform: "kick", iframeUrl: 123 }] as any,
      };

      const invalidFavoritePlatform = {
        ...validBackup,
        favorites: [{ channel: "test", platform: "invalid", addedAt: 123 }] as any,
      };

      const invalidFavoriteIframe = {
        ...validBackup,
        favorites: [{ channel: "test", platform: "kick", addedAt: 123, iframeUrl: 123 }] as any,
      };

      const invalidRecentPlatform = {
        ...validBackup,
        recents: [{ channel: "test", platform: "invalid", addedAt: 123 }] as any,
      };

      // Act & Assert
      expect(validateBackupData(invalidFavorite)).toBe(false);
      expect(validateBackupData(invalidRecentIframe)).toBe(false);
      expect(validateBackupData(invalidStreamIframe)).toBe(false);
      expect(validateBackupData(invalidFavoritePlatform)).toBe(false);
      expect(validateBackupData(invalidFavoriteIframe)).toBe(false);
      expect(validateBackupData(invalidRecentPlatform)).toBe(false);
    });
  });

  describe("importConfig", () => {
    it("should perform an additive restore correctly (keeping grid, merging favorites/recents/history)", () => {
      // Arrange
      const {
        importConfig,
        streams,
        favorites,
        recents,
        selectedChat,
        sidebarOpen,
        notificationsEnabled,
        watchHistory,
      } = backupComposable;

      // Set some initial state before importing
      streams.value = [{ id: "current_1", channel: "current_streamer", platform: "twitch" }];
      favorites.value = [{ channel: "current_fav", platform: "kick", addedAt: 1000 }];
      recents.value = [{ channel: "current_recent", platform: "youtube", addedAt: 1000 }];
      watchHistory.value = { "twitch:current_streamer": 5000 };

      // Act
      importConfig(validBackup);

      // Assert - Grid (streams) should be INTACT (not merged with backup streams)
      expect(streams.value).toEqual([
        { id: "current_1", channel: "current_streamer", platform: "twitch" },
      ]);

      // Assert - Favorites should be merged
      expect(favorites.value).toEqual([
        { channel: "current_fav", platform: "kick", addedAt: 1000 },
        ...validBackup.favorites,
      ]);

      // Assert - Recents should have current streams injected at top, then backup recents, then old recents
      expect(recents.value).toEqual([
        {
          channel: "current_streamer",
          platform: "twitch",
          iframeUrl: undefined,
          addedAt: expect.any(Number),
        },
        ...validBackup.recents,
        { channel: "current_recent", platform: "youtube", addedAt: 1000 },
      ]);

      // Assert - Preferences should be overwritten
      expect(selectedChat.value).toBe("twitch_streamer");
      expect(sidebarOpen.value).toBe(false);
      expect(notificationsEnabled.value).toBe(true);
      expect(localStorage.getItem("locale")).toBe("pt");

      // Assert - Watch History should be merged
      expect(watchHistory.value).toEqual({
        "twitch:current_streamer": 5000,
        ...validBackup.watchHistory,
      });
    });

    it("should preserve custom streams with different iframeUrls during import deduplication", () => {
      // Arrange
      const { importConfig, favorites, recents } = backupComposable;
      favorites.value = [
        {
          channel: "Custom Stream",
          platform: "custom",
          iframeUrl: "https://site1.com",
          addedAt: 1000,
        },
      ];
      recents.value = [
        {
          channel: "Custom Stream",
          platform: "custom",
          iframeUrl: "https://site1.com",
          addedAt: 1000,
        },
      ];

      const backupWithCustom: BackupData = {
        version: 1,
        app: "multistream",
        exportedAt: 1234567890,
        streams: [],
        favorites: [
          {
            channel: "Custom Stream",
            platform: "custom",
            iframeUrl: "https://site2.com",
            addedAt: 2000,
          },
          {
            channel: "Custom Stream",
            platform: "custom",
            iframeUrl: "https://site1.com",
            addedAt: 2000,
          },
        ],
        recents: [
          {
            channel: "Custom Stream",
            platform: "custom",
            iframeUrl: "https://site2.com",
            addedAt: 2000,
          },
        ],
        preferences: {
          selectedChat: "none",
          sidebarOpen: false,
          notificationsEnabled: false,
        },
      };

      // Act
      importConfig(backupWithCustom);

      // Assert
      expect(favorites.value.length).toBe(2);
      expect(favorites.value.map((f) => f.iframeUrl)).toEqual([
        "https://site1.com",
        "https://site2.com",
      ]);
      expect(recents.value.filter((r) => r.platform === "custom").length).toBe(2);
    });

    it("should import legacy backup without iframeUrls seamlessly", () => {
      // Arrange
      const { importConfig, favorites, recents } = backupComposable;
      const legacyBackup: BackupData = {
        version: 1,
        app: "multistream",
        exportedAt: 1234567890,
        streams: [],
        favorites: [{ channel: "Legacy Stream", platform: "custom", addedAt: 1000 }],
        recents: [{ channel: "Legacy Recent", platform: "custom", addedAt: 1000 }],
        preferences: {
          selectedChat: "none",
          sidebarOpen: false,
          notificationsEnabled: false,
        },
      };

      // Act
      importConfig(legacyBackup);

      // Assert
      expect(favorites.value.length).toBe(1);
      expect(favorites.value[0]?.channel).toBe("Legacy Stream");
      expect(favorites.value[0]?.iframeUrl).toBeUndefined();
      expect(recents.value.filter((r) => r.platform === "custom").length).toBe(1);
    });

    it("should upgrade legacy favorite without iframeUrl when merged with backup containing iframeUrl", () => {
      // Arrange
      const { importConfig, favorites } = backupComposable;
      favorites.value = [{ channel: "Custom Stream", platform: "custom", addedAt: 1000 }];

      const modernBackup: BackupData = {
        version: 1,
        app: "multistream",
        exportedAt: 1234567890,
        streams: [],
        favorites: [
          {
            channel: "Custom Stream",
            platform: "custom",
            iframeUrl: "https://site.com",
            addedAt: 2000,
          },
        ],
        recents: [],
        preferences: {
          selectedChat: "none",
          sidebarOpen: false,
          notificationsEnabled: false,
        },
      };

      // Act
      importConfig(modernBackup);

      // Assert
      expect(favorites.value.length).toBe(1);
      expect(favorites.value[0]?.iframeUrl).toBe("https://site.com");
    });
  });

  describe("exportConfig", () => {
    describe("Tauri native save", () => {
      let tauriDialog: any;
      let tauriFs: any;
      let tauriPath: any;

      beforeEach(async () => {
        (globalThis as any).window = { __TAURI_INTERNALS__: {} };
        tauriDialog = await import("@tauri-apps/plugin-dialog");
        tauriFs = await import("@tauri-apps/plugin-fs");
        tauriPath = await import("@tauri-apps/api/path");
      });

      afterEach(() => {
        delete (globalThis as any).window;
        vi.clearAllMocks();
      });

      it("should use Tauri native save and writeTextFile successfully", async () => {
        // Arrange
        const { exportConfig } = backupComposable;
        tauriPath.downloadDir.mockResolvedValue("/downloads");
        tauriPath.join.mockResolvedValue("/downloads/file.json");
        tauriDialog.save.mockResolvedValue("/chosen/path.json");
        tauriFs.writeTextFile.mockResolvedValue(undefined);

        // Act
        const result = await exportConfig();

        // Assert
        expect(result).toBe(true);
        expect(tauriPath.downloadDir).toHaveBeenCalled();
        expect(tauriDialog.save).toHaveBeenCalled();
        expect(tauriFs.writeTextFile).toHaveBeenCalledWith("/chosen/path.json", expect.any(String));
      });

      it("should handle downloadDir failure but still open save dialog", async () => {
        // Arrange
        const consoleSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
        const { exportConfig } = backupComposable;
        tauriPath.downloadDir.mockRejectedValue(new Error("No download dir"));
        tauriDialog.save.mockResolvedValue("/chosen/path.json");
        tauriFs.writeTextFile.mockResolvedValue(undefined);

        // Act
        const result = await exportConfig();

        // Assert
        expect(result).toBe(true);
        expect(tauriDialog.save).toHaveBeenCalledWith(
          expect.objectContaining({
            defaultPath: expect.stringContaining("multistream-backup"),
          })
        );
        expect(tauriFs.writeTextFile).toHaveBeenCalled();
        consoleSpy.mockRestore();
      });

      it("should return false if user cancels native save dialog", async () => {
        // Arrange
        const { exportConfig } = backupComposable;
        tauriPath.downloadDir.mockResolvedValue("/downloads");
        tauriDialog.save.mockResolvedValue(null);

        // Act
        const result = await exportConfig();

        // Assert
        expect(result).toBe(false);
        expect(tauriFs.writeTextFile).not.toHaveBeenCalled();
      });

      it("should throw error if writeTextFile fails", async () => {
        // Arrange
        const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
        const { exportConfig } = backupComposable;
        tauriPath.downloadDir.mockResolvedValue("/downloads");
        tauriDialog.save.mockResolvedValue("/chosen/path.json");
        tauriFs.writeTextFile.mockRejectedValue(new Error("Permission denied"));

        // Act & Assert
        await expect(exportConfig()).rejects.toThrow(
          "Failed to save file: Error: Permission denied"
        );
        consoleSpy.mockRestore();
      });

      it("should fall back to legacy download if Tauri native save block throws an unexpected error", async () => {
        // Arrange
        const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
        const { exportConfig } = backupComposable;

        // Mock save to throw to simulate plugin failure, escaping the inner try/catch
        tauriDialog.save.mockRejectedValue(new Error("Simulated plugin error"));

        const clickMock = vi.fn();
        const mockLink = {
          setAttribute: vi.fn(),
          click: clickMock,
          remove: vi.fn(),
          href: "",
          download: "",
        };
        globalThis.document = {
          createElement: vi.fn().mockReturnValue(mockLink),
          body: { appendChild: vi.fn(), removeChild: vi.fn() },
        } as any;
        globalThis.URL.createObjectURL = vi.fn(() => "blob:url");
        globalThis.URL.revokeObjectURL = vi.fn();

        // Act
        const result = await exportConfig();

        // Assert
        expect(result).toBe(true);
        expect(clickMock).toHaveBeenCalled(); // Legacy download triggered
        consoleSpy.mockRestore();
      });
    });

    it("should package data and trigger a file download", async () => {
      const {
        exportConfig,
        streams,
        favorites,
        recents,
        selectedChat,
        sidebarOpen,
        notificationsEnabled,
        watchHistory,
      } = backupComposable;

      // Populate some test data
      // Arrange
      streams.value = validBackup.streams;
      favorites.value = validBackup.favorites;
      recents.value = validBackup.recents;
      selectedChat.value = validBackup.preferences.selectedChat;
      sidebarOpen.value = validBackup.preferences.sidebarOpen;
      notificationsEnabled.value = validBackup.preferences.notificationsEnabled;
      if (validBackup.watchHistory) {
        watchHistory.value = validBackup.watchHistory;
      }

      // Mock DOM methods used in download on globalThis.document
      const clickMock = vi.fn();
      const mockLink = {
        setAttribute: vi.fn(),
        click: clickMock,
        remove: vi.fn(),
        href: "",
        download: "",
      };

      globalThis.document = {
        createElement: vi.fn().mockImplementation((tag) => {
          if (tag === "a") return mockLink;
          return {};
        }),
        body: {
          appendChild: vi.fn().mockImplementation((el) => el),
          removeChild: vi.fn().mockImplementation((el) => el),
        },
      } as any;

      const createObjectURLMock = vi.fn(() => "blob:url");
      const revokeObjectURLMock = vi.fn();
      globalThis.URL.createObjectURL = createObjectURLMock;
      globalThis.URL.revokeObjectURL = revokeObjectURLMock;

      // Act
      await exportConfig();

      // Assert
      expect(document.createElement).toHaveBeenCalledWith("a");
      expect(document.body.appendChild).toHaveBeenCalledWith(mockLink);
      expect(clickMock).toHaveBeenCalled();
      expect(document.body.removeChild).toHaveBeenCalledWith(mockLink);
      expect(createObjectURLMock).toHaveBeenCalled();
      expect(revokeObjectURLMock).toHaveBeenCalledWith("blob:url");
    });

    it("should use showSaveFilePicker if available", async () => {
      // Arrange
      const { exportConfig } = backupComposable;

      const mockWritable = {
        write: vi.fn(),
        close: vi.fn(),
      };
      const mockHandle = {
        createWritable: vi.fn().mockResolvedValue(mockWritable),
      };

      (globalThis as any).window = {
        showSaveFilePicker: vi.fn().mockResolvedValue(mockHandle),
      };

      // Act
      const result = await exportConfig();

      // Assert
      expect(result).toBe(true);
      expect((globalThis as any).window.showSaveFilePicker).toHaveBeenCalled();
      expect(mockHandle.createWritable).toHaveBeenCalled();
      expect(mockWritable.write).toHaveBeenCalled();
      expect(mockWritable.close).toHaveBeenCalled();

      delete (globalThis as any).window;
    });

    it("should handle AbortError from showSaveFilePicker", async () => {
      // Arrange
      const { exportConfig } = backupComposable;

      const abortError = new Error("AbortError");
      abortError.name = "AbortError";

      (globalThis as any).window = {
        showSaveFilePicker: vi.fn().mockRejectedValue(abortError),
      };

      // Act
      const result = await exportConfig();

      // Assert - Should return false if user cancelled
      expect(result).toBe(false);

      delete (globalThis as any).window;
    });

    it("should accept valid backup data with optional displayName, handle, and lastVideoId", () => {
      // Arrange
      const backupWithOptionals = {
        ...validBackup,
        streams: [
          {
            id: "1",
            channel: "batzera1",
            platform: "youtube",
            displayName: "Batzera",
            handle: "batzera1",
          },
        ],
        favorites: [
          {
            channel: "batzera1",
            platform: "youtube",
            displayName: "Batzera",
            handle: "batzera1",
            lastVideoId: "5pzeFSTt18c",
            addedAt: 1600000000000,
          },
        ],
      };

      // Act
      const isValid = validateBackupData(backupWithOptionals);

      // Assert
      expect(isValid).toBe(true);
    });

    it("should reject backup data with non-string displayName or handle in channel shape", () => {
      // Arrange
      const backupWithInvalidDisplayName = {
        ...validBackup,
        streams: [
          {
            id: "1",
            channel: "batzera1",
            platform: "youtube",
            displayName: 12345,
          },
        ],
      };

      // Act
      const isValid = validateBackupData(backupWithInvalidDisplayName);

      // Assert
      expect(isValid).toBe(false);
    });
  });
});
