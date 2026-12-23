<script lang="ts" setup>
import { ref, onMounted, onUnmounted, computed, defineAsyncComponent, watch } from "vue";
import { usePreferences } from "@/composables/usePreferences";
import { useStreams, type Stream } from "@/composables/useStreams";
import { useTabs, MAX_TABS } from "@/composables/useTabs";
import { useLiveStatus } from "@/composables/useLiveStatus";
import { useTranscription } from "@/composables/useTranscription";
import { useUnifiedChatState } from "@/composables/useUnifiedChatState";
import { useImmersiveMode } from "@/composables/useImmersiveMode";
import { isTauri } from "@/composables/useUpdater";
import { toast } from "@/composables/useToast";
import { useI18n } from "vue-i18n";
import { Button } from "@/components/ui/button";
import { defineAsyncChat } from "@/lib/defineAsyncChat";

const KickChat = defineAsyncChat(() => import("@/components/chat/KickChat.vue"));
const TwitchChat = defineAsyncChat(() => import("@/components/chat/TwitchChat.vue"));
const YoutubeChat = defineAsyncChat(() => import("@/components/chat/YoutubeChat.vue"));
const UnifiedChat = defineAsyncChat(() => import("@/components/chat/UnifiedChat.vue"));
const TranscriptView = defineAsyncComponent(() => import("@/components/chat/TranscriptView.vue"));

const AddDialog = defineAsyncComponent(() => import("@/components/dialogs/AddDialog.vue"));
const ShareDialog = defineAsyncComponent(() => import("@/components/dialogs/ShareDialog.vue"));
const ImportDialog = defineAsyncComponent(() => import("@/components/dialogs/ImportDialog.vue"));
import RecordingManager from "./_components/RecordingManager.vue";
import { useRecording } from "@/composables/useRecording";
const { isDependenciesInstalled, activeCaptureCount } = useRecording();
const SettingsDialog = defineAsyncComponent(
  () => import("@/components/dialogs/SettingsDialog.vue")
);

import { UNIFIED_CHAT_ID } from "@/composables/useUnifiedChat";
import { KickIcon, TwitchIcon, YoutubeIcon, CustomIcon } from "@/components/icons";

const platformIcons: Record<string, any> = {
  twitch: TwitchIcon,
  kick: KickIcon,
  youtube: YoutubeIcon,
  custom: CustomIcon,
};
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  UserPlus2,
  SquarePlus,
  Settings,
  Share2,
  ImportIcon as Import,
  PanelRightClose,
  Loader2,
  Maximize2,
  Minimize2,
} from "@lucide/vue";
import { TooltipProvider, Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

const addDialogOpen = ref(false);
const shareDialogOpen = ref(false);
const importDialogOpen = ref(false);
const settingsDialogOpen = ref(false);
const galleryTarget = ref<string>();
function openGallery(event: Event) {
  galleryTarget.value = (event as CustomEvent<string>).detail;
  settingsDialogOpen.value = true;
}

const hasOpenedAdd = ref(false);
const hasOpenedShare = ref(false);
const hasOpenedImport = ref(false);
const hasOpenedSettings = ref(false);

watch(
  addDialogOpen,
  (v) => {
    if (v) hasOpenedAdd.value = true;
  },
  { immediate: true }
);
watch(
  shareDialogOpen,
  (v) => {
    if (v) hasOpenedShare.value = true;
  },
  { immediate: true }
);
watch(
  importDialogOpen,
  (v) => {
    if (v) hasOpenedImport.value = true;
  },
  { immediate: true }
);
watch(
  settingsDialogOpen,
  (v) => {
    if (v) hasOpenedSettings.value = true;
    else galleryTarget.value = undefined;
  },
  { immediate: true }
);

const appVersion = import.meta.env.VITE_APP_VERSION;
const sidebarMode = ref<"chat" | "transcript">("chat");

const hasLoadedUnifiedChat = ref(false);
const hasLoadedTranscript = ref(false);

const { t } = useI18n();
const { streams, mountedStreams } = useStreams();
const { activeTab, activeTabId, isInActiveTab, createTab, setActiveTabSelectedChat } = useTabs();
const chatableStreams = computed(() => streams.value.filter((s) => s.platform !== "custom"));
const allKickStreams = computed(() => mountedStreams.value.filter((s) => s.platform === "kick"));
const allTwitchStreams = computed(() =>
  mountedStreams.value.filter((s) => s.platform === "twitch")
);
const allYoutubeStreams = computed(() =>
  mountedStreams.value.filter((s) => s.platform === "youtube")
);
const { unifiedChatState } = useUnifiedChatState();
const { selectedChat, sidebarOpen } = usePreferences();

const handleCreateTab = () => {
  const created = createTab({ switchTo: true });
  if (!created) {
    toast.warning(t("tabs.maxTabs", { max: MAX_TABS }));
  }
};

const {
  immersiveModeEnabled,
  isRightPanelRevealed,
  revealRightPanel,
  scheduleHideRightPanel,
  toggleImmersiveMode,
} = useImmersiveMode();

const isSelectOpen = ref(false);

const onPanelMouseEnter = () => {
  if (immersiveModeEnabled.value) {
    revealRightPanel();
  }
};

const onPanelMouseLeave = () => {
  if (immersiveModeEnabled.value && !isSelectOpen.value) {
    scheduleHideRightPanel();
  }
};

watch(
  activeTabId,
  () => {
    const saved = activeTab.value.selectedChat;
    if (saved) {
      selectedChat.value = saved;
    } else if (selectedChat.value === UNIFIED_CHAT_ID) {
      selectedChat.value = "";
    }
  },
  { flush: "sync" }
);

watch(
  selectedChat,
  (v) => {
    if (v === UNIFIED_CHAT_ID) hasLoadedUnifiedChat.value = true;
    setActiveTabSelectedChat(v);
  },
  { immediate: true }
);
watch(
  sidebarMode,
  (v) => {
    if (v === "transcript") hasLoadedTranscript.value = true;
  },
  { immediate: true }
);
const handleOpenChangelog = () => {
  window.dispatchEvent(
    new CustomEvent("multistream-show-dialog", {
      detail: "changelog",
    })
  );
};

watch(
  chatableStreams,
  (available) => {
    if (available.length === 0) {
      if (selectedChat.value !== UNIFIED_CHAT_ID) selectedChat.value = "";
      return;
    }

    const current = selectedChat.value;
    const firstAvailable = available[0];
    if (available.length === 1 && current === UNIFIED_CHAT_ID && firstAvailable) {
      selectedChat.value = `${firstAvailable.platform}:${firstAvailable.channel}`;
      return;
    }

    const isValidStream = available.some(
      (s) => `${s.platform}:${s.channel}`.toLowerCase() === current.toLowerCase()
    );
    const isUnified = current === UNIFIED_CHAT_ID;

    if (!isUnified && !isValidStream) {
      if (firstAvailable) {
        selectedChat.value = `${firstAvailable.platform}:${firstAvailable.channel}`;
      } else {
        selectedChat.value = "";
      }
    }
  },
  { immediate: true }
);

function isChatSelected(stream: Stream): boolean {
  if (!selectedChat.value) return false;
  return `${stream.platform}:${stream.channel}`.toLowerCase() === selectedChat.value.toLowerCase();
}

const {
  isActive: transcriptionActive,
  isSupported,
  status: transcriptionStatus,
} = useTranscription();

const selectedStreamObj = computed(() =>
  streams.value.find(
    (s) => `${s.platform}:${s.channel}`.toLowerCase() === selectedChat.value.toLowerCase()
  )
);

const { getStatus } = useLiveStatus();

const getStreamDisplayName = (stream: Stream) => {
  if (stream.platform === "youtube") {
    const status = getStatus(stream.displayName || stream.channel, "youtube");
    const isVideoId = (str?: string) =>
      !!str && !str.startsWith("@") && /^[a-zA-Z0-9_-]{11}$/.test(str);
    const resolvedName =
      (!isVideoId(stream.displayName) ? stream.displayName : undefined) ||
      status?.displayName ||
      (!isVideoId(stream.handle) ? stream.handle : undefined) ||
      status?.handle;

    if (resolvedName) {
      return resolvedName.replace(/^@/, "");
    }
  }
  return stream.displayName || stream.channel;
};

function openAddDialog() {
  addDialogOpen.value = true;
}

defineExpose({ openAddDialog });

function handleShortcutEvent(e: Event) {
  const evt = e as CustomEvent;
  if (evt.detail === "add-stream") {
    openAddDialog();
  }
}

onMounted(() => {
  window.addEventListener("multistream-show-dialog", handleShortcutEvent);
  window.addEventListener("multistream-gallery", openGallery);
});

onUnmounted(() => {
  window.removeEventListener("multistream-show-dialog", handleShortcutEvent);
  window.removeEventListener("multistream-gallery", openGallery);
});
</script>

<template>
  <aside
    :inert="immersiveModeEnabled && !isRightPanelRevealed"
    :class="[
      immersiveModeEnabled
        ? [
            'fixed inset-y-0 right-0 z-50 w-80 bg-[#14161a] border-l border-[#2a2d33] shadow-2xl shadow-black/80 transition-transform duration-250 ease-out',
            isRightPanelRevealed ? 'translate-x-0' : 'translate-x-full pointer-events-none',
          ]
        : [
            'shadow-lg transition-all duration-200 flex flex-col overflow-hidden border-l border-[#2a2d33] bg-[#14161a]',
            sidebarOpen ? 'w-80' : 'w-0',
          ],
    ]"
    @mouseenter="onPanelMouseEnter"
    @mouseleave="onPanelMouseLeave"
  >
    <div
      class="flex flex-col h-full w-80 min-w-80"
      :style="{
        opacity: immersiveModeEnabled || sidebarOpen ? 1 : 0,
        transition: immersiveModeEnabled || sidebarOpen ? 'opacity 150ms' : 'opacity 50ms',
      }"
    >
      <!-- stream selector -->
      <div class="px-4 pt-3.5 pb-3.5 border-b border-[#1f2227]">
        <Tabs v-if="isTauri() && isSupported" v-model="sidebarMode" class="w-full">
          <TabsList class="relative isolate grid w-full grid-cols-2 bg-[#1f2227]">
            <span
              aria-hidden="true"
              class="pointer-events-none absolute inset-0.75 -z-10 motion-reduce:hidden"
            >
              <span
                class="block h-full w-1/2 rounded-md bg-[#2a2d33] shadow-sm motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-out"
                :class="{ 'translate-x-full': sidebarMode === 'transcript' }"
              />
            </span>
            <TabsTrigger
              value="chat"
              class="data-[state=active]:bg-transparent data-[state=active]:shadow-none data-[state=active]:text-white text-gray-400 motion-reduce:transition-colors motion-reduce:duration-150 motion-reduce:data-[state=active]:bg-[#2a2d33]"
            >
              {{ $t("chat.tabs.chat") }}
            </TabsTrigger>
            <TabsTrigger
              v-if="isSupported"
              value="transcript"
              class="data-[state=active]:bg-transparent data-[state=active]:shadow-none data-[state=active]:text-white text-gray-400 motion-reduce:transition-colors motion-reduce:duration-150 motion-reduce:data-[state=active]:bg-[#2a2d33] flex items-center justify-center gap-1.5"
            >
              <span>{{ $t("chat.tabs.transcript") }}</span>
              <span
                v-if="transcriptionActive"
                class="w-3 h-3 flex items-center justify-center shrink-0"
              >
                <Loader2
                  v-if="transcriptionStatus === 'processing'"
                  class="h-3 w-3 animate-spin text-green-500"
                />
                <span
                  v-else
                  class="h-1.5 w-1.5 rounded-full"
                  :class="{
                    'bg-green-500': transcriptionStatus === 'active',
                    'bg-red-400': transcriptionStatus === 'error',
                  }"
                />
              </span>
            </TabsTrigger>
          </TabsList>
        </Tabs>

        <div
          class="grid motion-safe:transition-[grid-template-rows,opacity] motion-safe:duration-200 motion-safe:ease-out"
          :class="sidebarMode === 'chat' ? 'grid-rows-[1fr]' : 'grid-rows-[0fr] opacity-0'"
          :inert="sidebarMode !== 'chat'"
        >
          <div
            class="min-h-0 min-w-0 overflow-clip"
            :class="{ '[overflow-clip-margin:3px]': sidebarMode === 'chat' }"
          >
            <div class="flex items-center gap-2" :class="isTauri() && isSupported ? 'mt-2.5' : ''">
              <div class="flex-1 min-w-0">
                <Select
                  v-model="selectedChat"
                  @update:open="
                    (val: boolean) => {
                      isSelectOpen = val;
                      if (!val && immersiveModeEnabled) {
                        scheduleHideRightPanel();
                      }
                    }
                  "
                >
                  <SelectTrigger
                    class="w-full min-w-0 overflow-hidden *:data-[slot=select-value]:min-w-0 bg-[#14161a] text-white border-[#2a2d33] hover:border-[#3a3f4b]"
                  >
                    <SelectValue :placeholder="$t('chat.selectPlaceholder')">
                      <div
                        v-if="selectedChat === UNIFIED_CHAT_ID"
                        class="flex items-center gap-2 min-w-0"
                      >
                        <div class="flex items-center -space-x-1 shrink-0">
                          <component
                            :is="platformIcons[platform]"
                            v-for="platform in unifiedChatState.activePlatforms"
                            :key="platform"
                            class="w-4 h-4"
                            :class="{
                              'text-[#bf94ff]': platform === 'twitch',
                              'text-[#53fc18]': platform === 'kick',
                              'text-[#FF0000]': platform === 'youtube',
                            }"
                          />
                        </div>
                        <span class="truncate">{{ $t("chat.unified.selectorLabel") }}</span>
                      </div>
                      <div v-else-if="selectedStreamObj" class="flex items-center gap-2 min-w-0">
                        <component
                          :is="platformIcons[selectedStreamObj.platform]"
                          class="w-4 h-4 shrink-0"
                        />
                        <span class="truncate">{{ getStreamDisplayName(selectedStreamObj) }}</span>
                      </div>
                      <span v-else class="truncate">{{ $t("chat.selectPlaceholder") }}</span>
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent class="bg-[#14161a] border-[#2a2d33]">
                    <SelectGroup>
                      <SelectItem
                        v-for="stream in chatableStreams"
                        :key="stream.id"
                        :value="`${stream.platform}:${stream.channel}`"
                        class="text-white focus:bg-[#2a2d33] focus:text-white cursor-pointer"
                      >
                        <div class="flex items-center gap-2">
                          <component
                            :is="platformIcons[stream.platform]"
                            class="w-4 h-4 shrink-0"
                          />
                          <span class="truncate">{{ getStreamDisplayName(stream) }}</span>
                        </div>
                      </SelectItem>
                      <SelectItem
                        v-if="unifiedChatState.showUnifiedChat"
                        :value="UNIFIED_CHAT_ID"
                        class="text-white focus:bg-[#2a2d33] focus:text-white cursor-pointer border-t border-[#2a2d33] mt-1 pt-1"
                      >
                        <div class="flex items-center gap-2">
                          <div class="flex items-center -space-x-1 shrink-0">
                            <component
                              :is="platformIcons[platform]"
                              v-for="platform in unifiedChatState.activePlatforms"
                              :key="platform"
                              class="w-4 h-4"
                              :class="{
                                'text-[#bf94ff]': platform === 'twitch',
                                'text-[#53fc18]': platform === 'kick',
                                'text-[#FF0000]': platform === 'youtube',
                              }"
                            />
                          </div>
                          <span class="truncate">{{ $t("chat.unified.selectorLabel") }}</span>
                        </div>
                      </SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </div>

              <TooltipProvider>
                <Tooltip :disable-hoverable-content="true">
                  <TooltipTrigger as-child>
                    <Button
                      data-testid="new-tab-btn"
                      :aria-label="$t('tabs.newTab')"
                      class="group h-9 w-9 p-0 shrink-0 flex items-center justify-center rounded-md border-[#2a2d33] bg-[#14161a] hover:bg-[#1c1f24] hover:border-[#3a3f4b] transition-all duration-200"
                      variant="outline"
                      @click="handleCreateTab"
                    >
                      <SquarePlus
                        class="size-4 text-gray-300 group-hover:text-white transition-colors duration-200"
                      />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">
                    <p>{{ $t("tabs.newTabTooltip") }}</p>
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>
            </div>
          </div>
        </div>
      </div>

      <!-- chat / transcript area -->
      <div id="chat-sidebar-bounds" class="relative flex-1 overflow-hidden flex flex-col">
        <div
          v-show="sidebarMode === 'chat'"
          class="absolute inset-0 animate-in fade-in-0 motion-reduce:duration-150 motion-safe:slide-in-from-left-2 duration-200 ease-out"
        >
          <div
            v-for="stream in allKickStreams"
            v-show="isChatSelected(stream) && isInActiveTab(stream.id)"
            :key="`chat-${stream.id}`"
            class="absolute inset-0"
          >
            <KickChat :channel="stream.channel" />
          </div>
          <div
            v-for="stream in allTwitchStreams"
            v-show="isChatSelected(stream) && isInActiveTab(stream.id)"
            :key="`chat-${stream.id}`"
            class="absolute inset-0"
          >
            <TwitchChat :channel="stream.channel" />
          </div>
          <div
            v-for="stream in allYoutubeStreams"
            v-show="isChatSelected(stream) && isInActiveTab(stream.id)"
            :key="`chat-${stream.id}`"
            class="absolute inset-0"
          >
            <YoutubeChat :channel="stream.channel" />
          </div>
          <div v-show="selectedChat === UNIFIED_CHAT_ID" class="absolute inset-0">
            <UnifiedChat v-if="hasLoadedUnifiedChat" />
          </div>
          <div
            v-if="streams.length === 0"
            class="absolute inset-0 flex items-center justify-center text-muted-foreground bg-[#0f1115]"
          >
            <p class="text-center px-4 text-sm text-gray-400">
              {{ $t("chat.noStreams") }}<br />
              <span class="text-xs text-gray-400 mt-1 inline-block">{{
                $t("chat.noStreamsHint")
              }}</span>
            </p>
          </div>
          <div
            v-else-if="!selectedChat"
            class="absolute inset-0 flex items-center justify-center text-muted-foreground bg-[#0f1115]"
          >
            <p class="text-center px-4 text-sm text-gray-400">
              {{ $t("chat.selectPrompt") }}
            </p>
          </div>
        </div>

        <div
          v-show="sidebarMode === 'transcript' && isSupported"
          class="absolute inset-0 animate-in fade-in-0 motion-reduce:duration-150 motion-safe:slide-in-from-right-2 duration-200 ease-out"
        >
          <TranscriptView v-if="hasLoadedTranscript" />
        </div>
      </div>

      <!-- action buttons -->
      <div class="px-4 py-3.5 border-t border-[#1f2227]">
        <TooltipProvider>
          <div class="grid grid-cols-6 gap-1.5">
            <Tooltip :disable-hoverable-content="true">
              <TooltipTrigger as-child>
                <Button
                  data-testid="add-stream-btn"
                  :aria-label="$t('add.tooltip')"
                  class="group aspect-square h-auto w-full p-0 flex items-center justify-center rounded-xl border-[#2a2d33] bg-[#14161a] hover:bg-[#1c1f24] hover:border-[#3a3f4b] transition-all duration-200"
                  variant="outline"
                  @click="addDialogOpen = true"
                >
                  <UserPlus2
                    class="size-4.5 text-white transition-transform duration-300 group-hover:scale-110"
                  />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                <p>{{ $t("add.tooltip") }}</p>
              </TooltipContent>
            </Tooltip>

            <Tooltip :disable-hoverable-content="true">
              <TooltipTrigger as-child>
                <Button
                  class="group aspect-square h-auto w-full p-0 flex items-center justify-center rounded-xl border-[#2a2d33] bg-[#14161a] hover:bg-[#1c1f24] hover:border-[#3a3f4b] transition-all duration-200"
                  variant="outline"
                  data-testid="settings-btn"
                  :aria-label="$t('settings.title')"
                  @click="settingsDialogOpen = true"
                >
                  <Settings
                    class="size-4.5 text-white transition-transform duration-300 group-hover:rotate-90"
                  />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                <p>{{ $t("settings.title") }}</p>
              </TooltipContent>
            </Tooltip>

            <Tooltip :disable-hoverable-content="true">
              <TooltipTrigger as-child>
                <Button
                  data-testid="share-dialog-btn"
                  :aria-label="$t('share.tooltip')"
                  class="group aspect-square h-auto w-full p-0 flex items-center justify-center rounded-xl border-[#2a2d33] bg-[#14161a] hover:bg-[#1c1f24] hover:border-[#3a3f4b] transition-all duration-200"
                  variant="outline"
                  @click="shareDialogOpen = true"
                >
                  <Share2
                    class="size-4.5 text-white transition-transform duration-300 group-hover:-translate-y-0.5 group-hover:scale-110"
                  />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                <p>{{ $t("share.tooltip") }}</p>
              </TooltipContent>
            </Tooltip>

            <Tooltip :disable-hoverable-content="true">
              <TooltipTrigger as-child>
                <Button
                  data-testid="import-dialog-btn"
                  :aria-label="$t('import.tooltip')"
                  class="group aspect-square h-auto w-full p-0 flex items-center justify-center rounded-xl border-[#2a2d33] bg-[#14161a] hover:bg-[#1c1f24] hover:border-[#3a3f4b] transition-all duration-200"
                  variant="outline"
                  @click="importDialogOpen = true"
                >
                  <Import
                    class="size-4.5 text-white transition-transform duration-300 group-hover:-translate-y-0.5 group-hover:scale-110"
                  />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                <p>{{ $t("import.tooltip") }}</p>
              </TooltipContent>
            </Tooltip>

            <Tooltip :disable-hoverable-content="true">
              <TooltipTrigger as-child>
                <Button
                  data-testid="immersive-mode-btn"
                  :aria-label="
                    immersiveModeEnabled ? $t('immersive.exitTooltip') : $t('immersive.tooltip')
                  "
                  class="group aspect-square h-auto w-full p-0 flex items-center justify-center rounded-xl border-[#2a2d33] bg-[#14161a] hover:bg-[#1c1f24] hover:border-[#3a3f4b] transition-all duration-200"
                  variant="outline"
                  @click="toggleImmersiveMode"
                >
                  <component
                    :is="immersiveModeEnabled ? Minimize2 : Maximize2"
                    class="size-4.5 text-white transition-transform duration-300 group-hover:scale-110"
                  />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                <p>
                  {{ immersiveModeEnabled ? $t("immersive.exitTooltip") : $t("immersive.tooltip") }}
                </p>
              </TooltipContent>
            </Tooltip>

            <Tooltip :disable-hoverable-content="true">
              <TooltipTrigger as-child>
                <Button
                  class="group aspect-square h-auto w-full p-0 flex items-center justify-center rounded-xl border-[#2a2d33] bg-[#14161a] hover:bg-[#1c1f24] hover:border-[#3a3f4b] transition-all duration-200"
                  variant="outline"
                  :aria-label="$t('hide.tooltip')"
                  @click="sidebarOpen = !sidebarOpen"
                >
                  <PanelRightClose
                    class="size-4.5 text-white transition-transform duration-300 group-hover:translate-x-0.5 group-hover:scale-110"
                  />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                <p>{{ $t("hide.tooltip") }}</p>
              </TooltipContent>
            </Tooltip>
          </div>
        </TooltipProvider>

        <!-- version / active recording -->
        <div
          v-show="appVersion || activeCaptureCount"
          class="mt-3.5 flex h-[15px] items-center justify-center gap-3"
        >
          <div class="h-px flex-1 bg-linear-to-r from-transparent to-[#2a2d33]" />
          <RecordingManager v-if="isDependenciesInstalled" />
          <button
            v-if="appVersion && !activeCaptureCount"
            type="button"
            class="text-[10px] font-semibold tracking-widest uppercase text-gray-400 hover:text-gray-200 transition-colors duration-200 select-none cursor-default"
            @click="handleOpenChangelog"
          >
            v{{ appVersion }}
          </button>
          <div class="h-px flex-1 bg-linear-to-l from-transparent to-[#2a2d33]" />
        </div>
      </div>
    </div>
  </aside>

  <!-- dialogs -->
  <AddDialog v-if="hasOpenedAdd" v-model:open="addDialogOpen" />
  <ShareDialog v-if="hasOpenedShare" v-model:open="shareDialogOpen" />
  <ImportDialog v-if="hasOpenedImport" v-model:open="importDialogOpen" />
  <SettingsDialog
    v-if="hasOpenedSettings"
    v-model:open="settingsDialogOpen"
    :gallery-target="galleryTarget"
  />
</template>
