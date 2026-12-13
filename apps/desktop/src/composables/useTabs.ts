import {
  computed,
  effectScope,
  onScopeDispose,
  getCurrentScope,
  reactive,
  watch,
  type EffectScope,
} from "vue";
import { useStorage } from "@vueuse/core";
import type { Platform, Stream } from "./useStreams";

export const MAX_TABS = 12;
export const MAX_GLOBAL_STREAMS = 12;

export interface StreamTab {
  id: string;
  name: string | null;
  streams: Stream[];
  focusedStreamId: string | null;
  selectedChat: string;
}

export const isMatchingStream = (
  stream: Stream,
  channel: string,
  platform: Platform,
  iframeUrl?: string
): boolean => {
  if (stream.platform !== platform) return false;
  if (platform === "custom" && (iframeUrl || stream.iframeUrl)) {
    return stream.iframeUrl?.toLowerCase() === (iframeUrl || "").toLowerCase();
  }
  return stream.channel.toLowerCase() === channel.toLowerCase();
};

const createEmptyTab = (overrides: Partial<StreamTab> = {}): StreamTab => ({
  id: crypto.randomUUID(),
  name: null,
  streams: [],
  focusedStreamId: null,
  selectedChat: "",
  ...overrides,
});

const readLegacyStreams = (): Stream[] => {
  if (typeof localStorage === "undefined") return [];
  const raw = localStorage.getItem("streams");
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is Stream =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof (item as Stream).id === "string" &&
        typeof (item as Stream).channel === "string" &&
        typeof (item as Stream).platform === "string"
    );
  } catch {
    return [];
  }
};

const readLegacyFocusedId = (streams: Stream[]): string | null => {
  if (typeof localStorage === "undefined") return null;
  const raw = localStorage.getItem("multistream-focused-id");
  if (!raw || raw === "null") return null;
  return streams.some((s) => s.id === raw) ? raw : null;
};

const readLegacySelectedChat = (): string => {
  if (typeof localStorage === "undefined") return "";
  return localStorage.getItem("preferences.selectedChat") || "";
};

const _useTabs = () => {
  const tabs = useStorage<StreamTab[]>("multistream.tabs", []);
  const activeTabId = useStorage<string>("multistream.activeTabId", "");
  const closedTabs: { tab: StreamTab; index: number }[] = [];

  const ensureValidState = () => {
    if (tabs.value.length === 0) {
      const legacyStreams = readLegacyStreams();
      const initialTab = createEmptyTab({
        streams: legacyStreams,
        focusedStreamId: readLegacyFocusedId(legacyStreams),
        selectedChat: readLegacySelectedChat(),
      });
      tabs.value = [initialTab];
      activeTabId.value = initialTab.id;
      return;
    }

    if (!tabs.value.some((tab) => tab.id === activeTabId.value)) {
      const first = tabs.value[0];
      if (first) activeTabId.value = first.id;
    }
  };

  ensureValidState();

  // In-memory set of tabs activated during this session so inactive persisted tabs
  // stay dormant on startup until first visited (then remain keep-alive).
  const mountedTabIds = reactive(new Set<string>());

  watch(
    activeTabId,
    (id) => {
      if (id) mountedTabIds.add(id);
    },
    { immediate: true, flush: "sync" }
  );

  const activeTab = computed<StreamTab>(() => {
    const found = tabs.value.find((tab) => tab.id === activeTabId.value);
    if (found) return found;
    ensureValidState();
    return tabs.value[0]!;
  });

  const allStreams = computed<Stream[]>(() => tabs.value.flatMap((tab) => tab.streams));

  const mountedStreams = computed<Stream[]>(() =>
    tabs.value.filter((tab) => mountedTabIds.has(tab.id)).flatMap((tab) => tab.streams)
  );

  const isTabMounted = (tabId: string): boolean => mountedTabIds.has(tabId);

  const hasMultipleTabs = computed(() => tabs.value.length > 1);

  const getTabById = (tabId: string): StreamTab | undefined =>
    tabs.value.find((tab) => tab.id === tabId);

  const findStreamOwner = (streamId: string): StreamTab | undefined =>
    tabs.value.find((tab) => tab.streams.some((stream) => stream.id === streamId));

  const getTabIdForStream = (streamId: string): string | null =>
    findStreamOwner(streamId)?.id ?? null;

  const isInActiveTab = (streamId: string): boolean =>
    activeTab.value.streams.some((s) => s.id === streamId);

  const findTabByStream = (
    channel: string,
    platform: Platform,
    iframeUrl?: string
  ): StreamTab | undefined =>
    tabs.value.find((tab) =>
      tab.streams.some((s) => isMatchingStream(s, channel, platform, iframeUrl))
    );

  const updateTab = (tabId: string, updater: (tab: StreamTab) => StreamTab) => {
    tabs.value = tabs.value.map((tab) => (tab.id === tabId ? updater(tab) : tab));
  };

  const setActiveTabStreams = (nextStreams: Stream[]) => {
    const currentId = activeTab.value.id;
    updateTab(currentId, (tab) => ({
      ...tab,
      streams: nextStreams,
      focusedStreamId:
        tab.focusedStreamId && nextStreams.some((s) => s.id === tab.focusedStreamId)
          ? tab.focusedStreamId
          : null,
    }));
  };

  const setActiveTabFocusedStreamId = (focusedId: string | null) => {
    const currentId = activeTab.value.id;
    updateTab(currentId, (tab) => ({ ...tab, focusedStreamId: focusedId }));
  };

  const setActiveTabSelectedChat = (chatId: string) => {
    const currentId = activeTab.value.id;
    updateTab(currentId, (tab) => ({ ...tab, selectedChat: chatId }));
  };

  const createTab = (
    options: { name?: string | null; switchTo?: boolean; initialStreams?: Stream[] } = {}
  ): StreamTab | null => {
    if (tabs.value.length >= MAX_TABS) return null;

    const newTab = createEmptyTab({
      name: options.name ?? null,
      streams: options.initialStreams ? [...options.initialStreams] : [],
    });

    tabs.value = [...tabs.value, newTab];

    if (options.switchTo !== false) {
      activeTabId.value = newTab.id;
    }

    return newTab;
  };

  const switchTab = (tabId: string): boolean => {
    if (activeTabId.value === tabId) return true;
    if (!tabs.value.some((tab) => tab.id === tabId)) return false;
    activeTabId.value = tabId;
    return true;
  };

  const cycleTab = (direction: 1 | -1) => {
    if (tabs.value.length <= 1) return;
    const currentIndex = tabs.value.findIndex((tab) => tab.id === activeTabId.value);
    const safeIndex = currentIndex === -1 ? 0 : currentIndex;
    const nextIndex = (safeIndex + direction + tabs.value.length) % tabs.value.length;
    const target = tabs.value[nextIndex];
    if (target) activeTabId.value = target.id;
  };

  const switchTabByIndex = (index: number): boolean => {
    if (index < 0 || index >= tabs.value.length) return false;
    const target = tabs.value[index];
    if (!target) return false;
    activeTabId.value = target.id;
    return true;
  };

  const closeTab = (tabId: string): Stream[] | null => {
    if (tabs.value.length <= 1) return null;
    const index = tabs.value.findIndex((tab) => tab.id === tabId);
    if (index === -1) return null;

    const removedTab = tabs.value[index];
    if (!removedTab) return null;
    closedTabs.push({
      index,
      tab: { ...removedTab, streams: removedTab.streams.map((stream) => ({ ...stream })) },
    });
    if (closedTabs.length > MAX_TABS) closedTabs.shift();
    const remaining = tabs.value.filter((tab) => tab.id !== tabId);

    if (activeTabId.value === tabId) {
      const nextActive = remaining[Math.min(index, remaining.length - 1)] || remaining[0];
      if (nextActive) activeTabId.value = nextActive.id;
    }

    tabs.value = remaining;
    mountedTabIds.delete(tabId);
    return removedTab.streams;
  };

  const restoreClosedTab = () => {
    const entry = closedTabs.at(-1);
    if (!entry) return "empty";
    if (tabs.value.length >= MAX_TABS) return "maxTabs";

    const { tab, index } = entry;
    if (allStreams.value.length + tab.streams.length > MAX_GLOBAL_STREAMS) return "maxStreams";
    if (tab.streams.some((s) => findTabByStream(s.channel, s.platform, s.iframeUrl))) {
      return "duplicate";
    }

    // Suspended graveyard players must never be reused by a restored stream.
    const streams = tab.streams.map((stream) => ({ ...stream, id: crypto.randomUUID() }));
    const focusIndex = tab.streams.findIndex((stream) => stream.id === tab.focusedStreamId);
    const restored = createEmptyTab({
      name: tab.name,
      streams,
      selectedChat: tab.selectedChat,
      focusedStreamId: streams[focusIndex]?.id ?? null,
    });
    const next = [...tabs.value];
    next.splice(index, 0, restored);
    tabs.value = next;
    activeTabId.value = restored.id;
    closedTabs.pop();
    return "restored";
  };

  const renameTab = (tabId: string, name: string | null) => {
    const trimmed = name ? name.trim() : "";
    updateTab(tabId, (tab) => ({
      ...tab,
      name: trimmed.length > 0 ? trimmed : null,
    }));
  };

  const reorderTabs = (fromIndex: number, toIndex: number) => {
    if (
      fromIndex === toIndex ||
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= tabs.value.length ||
      toIndex >= tabs.value.length
    ) {
      return;
    }

    const next = [...tabs.value];
    const [moved] = next.splice(fromIndex, 1);
    if (!moved) return;
    next.splice(toIndex, 0, moved);
    tabs.value = next;
  };

  const moveStreamToTab = (streamId: string, targetTabId: string): boolean => {
    const sourceTab = findStreamOwner(streamId);
    const targetTab = tabs.value.find((tab) => tab.id === targetTabId);
    if (!sourceTab || !targetTab || sourceTab.id === targetTab.id) return false;

    const stream = sourceTab.streams.find((s) => s.id === streamId);
    if (!stream) return false;

    // Mark destination mounted before mutating tabs so sync watchers never observe a transient drop
    mountedTabIds.add(targetTabId);

    tabs.value = tabs.value.map((tab) => {
      if (tab.id === sourceTab.id) {
        return {
          ...tab,
          streams: tab.streams.filter((s) => s.id !== streamId),
          focusedStreamId: tab.focusedStreamId === streamId ? null : tab.focusedStreamId,
        };
      }
      if (tab.id === targetTab.id) {
        return {
          ...tab,
          streams: [...tab.streams, stream],
        };
      }
      return tab;
    });

    return true;
  };

  const moveStreamToNewTab = (streamId: string): StreamTab | null => {
    if (tabs.value.length >= MAX_TABS) return null;
    const sourceTab = findStreamOwner(streamId);
    if (!sourceTab) return null;

    const stream = sourceTab.streams.find((s) => s.id === streamId);
    if (!stream) return null;

    const newTab = createEmptyTab({ streams: [stream] });
    mountedTabIds.add(newTab.id);

    tabs.value = [
      ...tabs.value.map((tab) =>
        tab.id === sourceTab.id
          ? {
              ...tab,
              streams: tab.streams.filter((s) => s.id !== streamId),
              focusedStreamId: tab.focusedStreamId === streamId ? null : tab.focusedStreamId,
            }
          : tab
      ),
      newTab,
    ];

    activeTabId.value = newTab.id;
    return newTab;
  };

  const removeStreamFromAnyTab = (streamId: string): Stream | null => {
    const owner = findStreamOwner(streamId);
    if (!owner) return null;
    const stream = owner.streams.find((s) => s.id === streamId) || null;
    if (!stream) return null;

    updateTab(owner.id, (tab) => ({
      ...tab,
      streams: tab.streams.filter((s) => s.id !== streamId),
      focusedStreamId: tab.focusedStreamId === streamId ? null : tab.focusedStreamId,
    }));

    return stream;
  };

  const resetTabs = () => {
    closedTabs.length = 0;
    const freshTab = createEmptyTab();
    mountedTabIds.clear();
    mountedTabIds.add(freshTab.id);
    tabs.value = [freshTab];
    activeTabId.value = freshTab.id;
  };

  return {
    tabs,
    activeTabId,
    activeTab,
    allStreams,
    mountedStreams,
    isTabMounted,
    hasMultipleTabs,
    getTabById,
    getTabIdForStream,
    isInActiveTab,
    findTabByStream,
    setActiveTabStreams,
    setActiveTabFocusedStreamId,
    setActiveTabSelectedChat,
    createTab,
    switchTab,
    cycleTab,
    switchTabByIndex,
    closeTab,
    restoreClosedTab,
    renameTab,
    reorderTabs,
    moveStreamToTab,
    moveStreamToNewTab,
    removeStreamFromAnyTab,
    resetTabs,
  };
};

type TabsComposable = ReturnType<typeof _useTabs>;

// VueUse skips sharing in Node, but tab consumers must share the same state in tests too.
let shared: { scope: EffectScope; state: TabsComposable; subscribers: number } | undefined;

const disposeSharedTabs = () => {
  if (!shared) return;
  shared.subscribers -= 1;
  if (shared.subscribers > 0) return;
  shared.scope.stop();
  shared = undefined;
};

export const useTabs = (): TabsComposable => {
  if (!shared) {
    const scope = effectScope(true);
    const state = scope.run(_useTabs);
    if (!state) throw new Error("Failed to initialize tab state");
    shared = { scope, state, subscribers: 0 };
  }

  shared.subscribers += 1;
  if (getCurrentScope()) onScopeDispose(disposeSharedTabs);
  return shared.state;
};
