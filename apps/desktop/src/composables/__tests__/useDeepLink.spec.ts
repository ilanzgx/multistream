import { describe, it, expect, vi, beforeEach } from "vitest";
import { ref } from "vue";
import { useDeepLink } from "../useDeepLink";
import { useStreams, type Stream } from "../useStreams";
import { useTabs } from "../useTabs";
import { toast } from "@/composables/useToast";
import { onOpenUrl, getCurrent } from "@tauri-apps/plugin-deep-link";
import { onMounted, onUnmounted } from "vue";
import { invoke, isTauri } from "@tauri-apps/api/core";

vi.mock("vue", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vue")>();
  return {
    ...actual,
    onMounted: vi.fn((fn) => fn()),
    onUnmounted: vi.fn(),
  };
});

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  isTauri: vi.fn(() => false),
}));

vi.mock("@tauri-apps/plugin-deep-link", () => ({
  onOpenUrl: vi.fn(),
  getCurrent: vi.fn(),
}));

vi.mock("../useStreams", () => ({
  useStreams: vi.fn(),
}));

vi.mock("../useTabs", () => ({
  MAX_TABS: 12,
  useTabs: vi.fn(),
}));

vi.mock("@/composables/useToast", () => ({
  toast: {
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  },
}));

vi.mock("../../i18n", () => ({
  i18n: {
    global: {
      t: (key: string) => key,
    },
  },
}));

describe("useDeepLink", () => {
  const mockStreams = ref<Stream[]>([]);
  const mockActiveTabId = ref("tab-1");
  const mockAddStream = vi.fn();
  const mockClearStreams = vi.fn();
  const mockCreateTab = vi.fn();
  const mockSwitchTab = vi.fn();
  const mockCloseTab = vi.fn();
  const mockGetTabById = vi.fn();
  const mockUnlisten = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    mockStreams.value = [];
    mockActiveTabId.value = "tab-1";
    mockSwitchTab.mockReturnValue(true);
    mockGetTabById.mockReturnValue({
      id: "tab-1",
      name: null,
      streams: [],
      focusedStreamId: null,
      selectedChat: "",
    });
    vi.mocked(useStreams).mockReturnValue({
      streams: mockStreams,
      addStream: mockAddStream,
      clearStreams: mockClearStreams,
    } as any);
    vi.mocked(useTabs).mockReturnValue({
      activeTabId: mockActiveTabId,
      createTab: mockCreateTab,
      switchTab: mockSwitchTab,
      closeTab: mockCloseTab,
      getTabById: mockGetTabById,
    } as any);
    vi.mocked(onOpenUrl).mockResolvedValue(mockUnlisten);
    vi.mocked(getCurrent).mockResolvedValue(null);
  });

  it("registers onOpenUrl and gets initial urls on mount", async () => {
    useDeepLink();

    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(onMounted).toHaveBeenCalled();
    expect(onOpenUrl).toHaveBeenCalled();
    expect(getCurrent).toHaveBeenCalled();
  });

  it("handles valid deep link from onOpenUrl and translates toast", async () => {
    let urlHandler: (urls: string[]) => void = () => {};
    vi.mocked(onOpenUrl).mockImplementation(async (handler) => {
      urlHandler = handler;
      return mockUnlisten;
    });

    useDeepLink();

    // Simulate deep link triggered
    await urlHandler(["multistream://share?streams=twitch:s0mcs"]);

    expect(mockClearStreams).toHaveBeenCalled();
    expect(mockAddStream).toHaveBeenCalledWith("s0mcs", "twitch", undefined, undefined, undefined);
    expect(toast.success).toHaveBeenCalledWith("import.deepLinkSuccess");
  });

  it("accumulates stream without calling clearStreams when host is add", async () => {
    // Arrange
    let urlHandler: (urls: string[]) => void = () => {};
    vi.mocked(onOpenUrl).mockImplementation(async (handler) => {
      urlHandler = handler;
      return mockUnlisten;
    });

    useDeepLink();

    // Act
    await urlHandler(["multistream://add?streams=twitch:tarik"]);

    // Assert
    expect(mockClearStreams).not.toHaveBeenCalled();
    expect(mockAddStream).toHaveBeenCalledWith("tarik", "twitch", undefined, undefined, undefined);
    expect(toast.success).toHaveBeenCalledWith("import.deepLinkSuccess");
  });

  it("handles initial urls from getCurrent and translates toast", async () => {
    vi.mocked(getCurrent).mockResolvedValue(["multistream://share?streams=youtube:qGYemvUYAac"]);

    useDeepLink();

    // Wait for async onMounted block to execute
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mockClearStreams).toHaveBeenCalled();
    expect(mockAddStream).toHaveBeenCalledWith(
      "qGYemvUYAac",
      "youtube",
      undefined,
      undefined,
      undefined
    );
    expect(toast.success).toHaveBeenCalledWith("import.deepLinkSuccess");
  });

  it("ignores invalid deep links", async () => {
    let urlHandler: (urls: string[]) => void = () => {};
    vi.mocked(onOpenUrl).mockImplementation(async (handler) => {
      urlHandler = handler;
      return mockUnlisten;
    });

    useDeepLink();

    await urlHandler(["invalid://share?streams=twitch:s0mcs"]);

    expect(mockClearStreams).not.toHaveBeenCalled();
    expect(mockAddStream).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("cleans up listener on unmount", async () => {
    useDeepLink();

    await new Promise((resolve) => setTimeout(resolve, 0));

    // Call the mock unmounted
    const unmountCb = vi.mocked(onUnmounted).mock.calls[0]![0] as () => void;
    unmountCb();

    expect(mockUnlisten).toHaveBeenCalled();
  });

  it("cleans up listener even if unmounted before promise resolves (zombie listener prevention)", async () => {
    let resolveOpenUrl: (val: any) => void;
    const pendingPromise = new Promise((resolve) => {
      resolveOpenUrl = resolve;
    });
    vi.mocked(onOpenUrl).mockReturnValueOnce(pendingPromise as any);

    useDeepLink();

    // Component unmounts while promise is pending
    const unmountCb = vi.mocked(onUnmounted).mock.calls[0]![0] as () => void;
    unmountCb();

    // Now the promise resolves from Tauri
    resolveOpenUrl!(mockUnlisten);
    await pendingPromise;
    await new Promise((resolve) => setTimeout(resolve, 0)); // flush microtasks

    // The cleanup function should have been called immediately upon resolution
    expect(mockUnlisten).toHaveBeenCalled();
  });

  it("resolves YouTube handles via Tauri IPC when deep link contains handles", async () => {
    // Arrange
    vi.mocked(isTauri).mockReturnValue(true);
    vi.mocked(invoke).mockResolvedValueOnce("5pzeFSTt18c");
    let urlHandler: (urls: string[]) => void = () => {};
    vi.mocked(onOpenUrl).mockImplementation(async (handler) => {
      urlHandler = handler;
      return mockUnlisten;
    });

    useDeepLink();

    // Act
    await urlHandler(["multistream://share?streams=youtube:@batzera1"]);

    // Assert
    expect(mockClearStreams).toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledWith("youtube_resolve_live_id", {
      channelOrHandle: "batzera1",
    });
    expect(mockAddStream).toHaveBeenCalledWith(
      "5pzeFSTt18c",
      "youtube",
      undefined,
      "batzera1",
      "batzera1"
    );
    expect(toast.success).toHaveBeenCalledWith("import.deepLinkSuccess");
  });

  it("shows offline toast when YouTube handle resolution returns null in deep link", async () => {
    // Arrange
    vi.mocked(isTauri).mockReturnValue(true);
    vi.mocked(invoke).mockResolvedValueOnce(null);
    let urlHandler: (urls: string[]) => void = () => {};
    vi.mocked(onOpenUrl).mockImplementation(async (handler) => {
      urlHandler = handler;
      return mockUnlisten;
    });

    useDeepLink();

    // Act
    await urlHandler(["multistream://share?streams=youtube:batzera1"]);

    // Assert
    expect(mockClearStreams).toHaveBeenCalled();
    expect(mockAddStream).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith("toasts.youtube.offline");
    expect(toast.success).not.toHaveBeenCalled();
  });

  describe("multi-tab deep link handling", () => {
    it("opens a new tab when active tab already has streams and preserves existing streams", async () => {
      // Arrange
      mockStreams.value = [{ id: "existing-1", channel: "alanzoka", platform: "twitch" }];
      mockCreateTab.mockReturnValue({
        id: "tab-2",
        name: null,
        streams: [],
        focusedStreamId: null,
        selectedChat: "",
      });
      mockGetTabById.mockReturnValue({
        id: "tab-2",
        name: null,
        streams: [{ id: "new-1", channel: "gaules", platform: "twitch" }],
        focusedStreamId: null,
        selectedChat: "",
      });

      let urlHandler: (urls: string[]) => Promise<void> = async () => {};
      vi.mocked(onOpenUrl).mockImplementation(async (handler) => {
        urlHandler = handler as (urls: string[]) => Promise<void>;
        return mockUnlisten;
      });
      useDeepLink();

      // Act
      await urlHandler(["multistream://share?streams=twitch:gaules"]);

      // Assert
      expect(mockClearStreams).not.toHaveBeenCalled();
      expect(mockCreateTab).toHaveBeenCalledWith({ switchTo: true });
      expect(mockSwitchTab).toHaveBeenCalledWith("tab-2");
      expect(mockAddStream).toHaveBeenCalledWith(
        "gaules",
        "twitch",
        undefined,
        undefined,
        undefined
      );
      expect(mockCloseTab).not.toHaveBeenCalled();
    });

    it("warns and preserves active tab when max tab limit is reached", async () => {
      // Arrange
      mockStreams.value = [{ id: "existing-1", channel: "alanzoka", platform: "twitch" }];
      mockCreateTab.mockReturnValue(null);

      let urlHandler: (urls: string[]) => Promise<void> = async () => {};
      vi.mocked(onOpenUrl).mockImplementation(async (handler) => {
        urlHandler = handler as (urls: string[]) => Promise<void>;
        return mockUnlisten;
      });
      useDeepLink();

      // Act
      await urlHandler(["multistream://share?streams=twitch:gaules"]);

      // Assert
      expect(toast.warning).toHaveBeenCalledWith("tabs.maxTabs");
      expect(mockClearStreams).not.toHaveBeenCalled();
      expect(mockAddStream).not.toHaveBeenCalled();
    });

    it("closes newly created tab if it ends up empty after processing", async () => {
      // Arrange
      mockStreams.value = [{ id: "existing-1", channel: "alanzoka", platform: "twitch" }];
      mockCreateTab.mockReturnValue({
        id: "tab-2",
        name: null,
        streams: [],
        focusedStreamId: null,
        selectedChat: "",
      });
      mockGetTabById.mockReturnValue({
        id: "tab-2",
        name: null,
        streams: [],
        focusedStreamId: null,
        selectedChat: "",
      });

      let urlHandler: (urls: string[]) => Promise<void> = async () => {};
      vi.mocked(onOpenUrl).mockImplementation(async (handler) => {
        urlHandler = handler as (urls: string[]) => Promise<void>;
        return mockUnlisten;
      });
      useDeepLink();

      // Act
      await urlHandler(["multistream://share?streams=twitch:alanzoka"]);

      // Assert
      expect(mockCloseTab).toHaveBeenCalledWith("tab-2");
    });

    it("keeps streams in reused empty active tab even if a duplicate switches tabs mid-loop", async () => {
      // Arrange
      mockStreams.value = [];
      mockActiveTabId.value = "tab-empty";
      mockGetTabById.mockReturnValue({
        id: "tab-empty",
        name: null,
        streams: [{ id: "new-2", channel: "coringa", platform: "twitch" }],
        focusedStreamId: null,
        selectedChat: "",
      });

      let urlHandler: (urls: string[]) => Promise<void> = async () => {};
      vi.mocked(onOpenUrl).mockImplementation(async (handler) => {
        urlHandler = handler as (urls: string[]) => Promise<void>;
        return mockUnlisten;
      });
      useDeepLink();

      // Act
      await urlHandler(["multistream://share?streams=twitch:gaules,twitch:coringa"]);

      // Assert
      expect(mockSwitchTab).toHaveBeenNthCalledWith(1, "tab-empty");
      expect(mockSwitchTab).toHaveBeenNthCalledWith(2, "tab-empty");
      expect(mockSwitchTab).toHaveBeenNthCalledWith(3, "tab-empty");
      expect(mockCloseTab).not.toHaveBeenCalled();
    });

    it("stops adding streams when target tab is closed during resolution", async () => {
      // Arrange
      mockStreams.value = [{ id: "existing-1", channel: "alanzoka", platform: "twitch" }];
      mockCreateTab.mockReturnValue({
        id: "tab-2",
        name: null,
        streams: [],
        focusedStreamId: null,
        selectedChat: "",
      });
      mockSwitchTab.mockReturnValue(false);
      mockGetTabById.mockReturnValue(undefined);

      let urlHandler: (urls: string[]) => Promise<void> = async () => {};
      vi.mocked(onOpenUrl).mockImplementation(async (handler) => {
        urlHandler = handler as (urls: string[]) => Promise<void>;
        return mockUnlisten;
      });
      useDeepLink();

      // Act
      await urlHandler(["multistream://share?streams=twitch:gaules,twitch:coringa"]);

      // Assert
      expect(mockSwitchTab).toHaveBeenCalledWith("tab-2");
      expect(mockAddStream).not.toHaveBeenCalled();
      expect(toast.success).not.toHaveBeenCalled();
    });

    it.each([
      ["duplicate first", "multistream://add?streams=twitch:alanzoka,twitch:coringa"],
      ["new stream first", "multistream://add?streams=twitch:coringa,twitch:alanzoka"],
    ])(
      "keeps append imports on original destination tab regardless of channel order (%s)",
      async (_label, deepLinkUrl) => {
        // Arrange
        mockStreams.value = [{ id: "existing-1", channel: "gaules", platform: "twitch" }];
        mockActiveTabId.value = "tab-append";
        mockGetTabById.mockReturnValue({
          id: "tab-append",
          name: null,
          streams: [{ id: "existing-1", channel: "gaules", platform: "twitch" }],
          focusedStreamId: null,
          selectedChat: "",
        });
        mockAddStream.mockImplementation((channel: string) => {
          if (channel === "alanzoka") {
            mockActiveTabId.value = "tab-other";
          }
        });

        let urlHandler: (urls: string[]) => Promise<void> = async () => {};
        vi.mocked(onOpenUrl).mockImplementation(async (handler) => {
          urlHandler = handler as (urls: string[]) => Promise<void>;
          return mockUnlisten;
        });
        useDeepLink();

        // Act
        await urlHandler([deepLinkUrl]);

        // Assert
        expect(mockClearStreams).not.toHaveBeenCalled();
        expect(mockCreateTab).not.toHaveBeenCalled();
        expect(mockSwitchTab).toHaveBeenNthCalledWith(1, "tab-append");
        expect(mockSwitchTab).toHaveBeenNthCalledWith(2, "tab-append");
        expect(mockSwitchTab).toHaveBeenNthCalledWith(3, "tab-append");
        expect(mockAddStream).toHaveBeenCalledTimes(2);
        expect(mockCloseTab).not.toHaveBeenCalled();
      }
    );
  });
});
