<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted, onUnmounted } from "vue";
import { useI18n } from "vue-i18n";
import { Plus, X, Layers } from "@lucide/vue";
import { useTabs, MAX_TABS, type StreamTab } from "@/composables/useTabs";
import { useStreams, type Platform } from "@/composables/useStreams";
import { usePreferences } from "@/composables/usePreferences";
import { useImmersiveMode } from "@/composables/useImmersiveMode";
import { useDragAndDrop, NEW_TAB_DROP_TARGET } from "@/composables/useDragAndDrop";
import { useRecording } from "@/composables/useRecording";
import { useLiveStatus } from "@/composables/useLiveStatus";
import { resolveAutoTabLabel } from "@/lib/tabLabel";
import { toast } from "@/composables/useToast";
import { KickIcon, TwitchIcon, YoutubeIcon, CustomIcon } from "@/components/icons";
import ConfirmDialog from "@/components/dialogs/ConfirmDialog.vue";

const platformMeta: Record<Platform, { icon: unknown; colorClass: string }> = {
  twitch: { icon: TwitchIcon, colorClass: "text-[#9146FF]" },
  kick: { icon: KickIcon, colorClass: "text-[#53FC18]" },
  youtube: { icon: YoutubeIcon, colorClass: "text-[#FF0000]" },
  custom: { icon: CustomIcon, colorClass: "text-[#6366F1]" },
};

const { t } = useI18n();
const {
  tabs,
  activeTabId,
  hasMultipleTabs,
  createTab,
  switchTab,
  closeTab,
  renameTab,
  reorderTabs,
} = useTabs();
const { cleanupRemovedStreams } = useStreams();
const { alwaysShowTabBar } = usePreferences();
const { immersiveModeEnabled, isTopBarRevealed, revealTopBar, scheduleHideTopBar } =
  useImmersiveMode();
const { isDragging, overTabId, onTabMouseEnter, onTabMouseLeave, onTabMouseUp } = useDragAndDrop();
const { isRecording } = useRecording();
const { getStatus } = useLiveStatus();

const editingTabId = ref<string | null>(null);
const editingName = ref("");
const renameInputRef = ref<HTMLInputElement[] | null>(null);
const draggedTabIndex = ref<number | null>(null);
const dragOverTabIndex = ref<number | null>(null);
const pendingCloseTabId = ref<string | null>(null);
const showCloseConfirm = ref(false);
const isPointerInsideBar = ref(false);
const scrollContainerRef = ref<HTMLElement | null>(null);

const shouldShowTabBar = computed(
  () => hasMultipleTabs.value || alwaysShowTabBar.value || isDragging.value
);

const canCreateTab = computed(() => tabs.value.length < MAX_TABS);

const getTabPlatforms = (tab: StreamTab): Platform[] => {
  const seen = new Set<Platform>();
  for (const stream of tab.streams) {
    seen.add(stream.platform);
    if (seen.size >= 3) break;
  }
  return Array.from(seen);
};

const getResolvedLabel = (tab: StreamTab) => resolveAutoTabLabel(tab, getStatus, t("tabs.newTab"));

const getTabTooltip = (tab: StreamTab): string => {
  if (tab.streams.length === 0) return t("tabs.newTab");
  const names = tab.streams.map((s) => s.displayName || s.handle || s.channel).join(", ");
  return tab.name ? `${tab.name} — ${names}` : names;
};

const isTabRecording = (tab: StreamTab): boolean => tab.streams.some((s) => isRecording(s.id));

const handleCreateTab = () => {
  const created = createTab({ switchTo: true });
  if (!created) {
    toast.warning(t("tabs.maxTabs", { max: MAX_TABS }));
  }
};

const executeCloseTab = (tabId: string) => {
  const removedStreams = closeTab(tabId);
  if (removedStreams && removedStreams.length > 0) {
    cleanupRemovedStreams(removedStreams);
  }
};

const requestCloseTab = (tabId: string) => {
  if (tabs.value.length <= 1) return;
  const target = tabs.value.find((tab) => tab.id === tabId);
  if (!target) return;

  if (isTabRecording(target)) {
    pendingCloseTabId.value = tabId;
    showCloseConfirm.value = true;
    return;
  }

  executeCloseTab(tabId);
};

const handleConfirmCloseTab = () => {
  if (!pendingCloseTabId.value) return;
  executeCloseTab(pendingCloseTabId.value);
  pendingCloseTabId.value = null;
};

const handleCancelCloseTab = () => {
  pendingCloseTabId.value = null;
};

const startRename = async (tab: StreamTab) => {
  editingTabId.value = tab.id;
  editingName.value = tab.name || "";
  await nextTick();
  const input = renameInputRef.value?.[0];
  if (input) {
    input.focus();
    input.select();
  }
};

const commitRename = () => {
  if (!editingTabId.value) return;
  renameTab(editingTabId.value, editingName.value);
  editingTabId.value = null;
  editingName.value = "";
};

const handleRenameEnter = (e: KeyboardEvent) => {
  if (e.isComposing) return;
  commitRename();
};

const cancelRename = () => {
  editingTabId.value = null;
  editingName.value = "";
};

const onTabDragStart = (index: number, e: DragEvent) => {
  if (isDragging.value || editingTabId.value) {
    e.preventDefault();
    return;
  }
  draggedTabIndex.value = index;
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", String(index));
  }
};

const onTabDragOver = (index: number, e: DragEvent) => {
  if (draggedTabIndex.value === null) return;
  e.preventDefault();
  dragOverTabIndex.value = index;
};

const onTabDrop = (targetIndex: number, e: DragEvent) => {
  e.preventDefault();
  if (draggedTabIndex.value !== null && draggedTabIndex.value !== targetIndex) {
    reorderTabs(draggedTabIndex.value, targetIndex);
  }
  draggedTabIndex.value = null;
  dragOverTabIndex.value = null;
};

const onTabDragEnd = () => {
  draggedTabIndex.value = null;
  dragOverTabIndex.value = null;
};

const onWheelScroll = (e: WheelEvent) => {
  if (!scrollContainerRef.value) return;
  const delta = e.deltaX !== 0 ? e.deltaX : e.deltaY;
  if (delta === 0) return;
  scrollContainerRef.value.scrollLeft += delta;
};

const onBarMouseEnter = () => {
  isPointerInsideBar.value = true;
  if (immersiveModeEnabled.value) {
    revealTopBar();
  }
};

const onBarMouseLeave = () => {
  isPointerInsideBar.value = false;
  if (immersiveModeEnabled.value && !editingTabId.value && !showCloseConfirm.value) {
    scheduleHideTopBar();
  }
};

watch([editingTabId, showCloseConfirm], ([editing, confirming]) => {
  if (!editing && !confirming && immersiveModeEnabled.value && !isPointerInsideBar.value) {
    scheduleHideTopBar();
  }
});

const handleCloseActiveTabEvent = () => {
  requestCloseTab(activeTabId.value);
};

onMounted(() => {
  window.addEventListener("multistream-close-active-tab", handleCloseActiveTabEvent);
});

onUnmounted(() => {
  window.removeEventListener("multistream-close-active-tab", handleCloseActiveTabEvent);
});
</script>

<template>
  <nav
    v-if="shouldShowTabBar"
    data-testid="stream-tabs-bar"
    role="tablist"
    :aria-label="$t('tabs.barLabel')"
    :inert="immersiveModeEnabled && !isTopBarRevealed && !isDragging"
    :class="[
      'h-8 bg-[#14161a] border-b border-[#2a2d33] flex items-center select-none shrink-0',
      immersiveModeEnabled
        ? [
            'fixed top-0 inset-x-0 z-50 shadow-2xl shadow-black/80 transition-transform duration-250 ease-out',
            isTopBarRevealed || isDragging
              ? 'translate-y-0'
              : '-translate-y-full pointer-events-none',
          ]
        : 'relative z-20',
    ]"
    @mouseenter="onBarMouseEnter"
    @mouseleave="onBarMouseLeave"
  >
    <div
      ref="scrollContainerRef"
      class="flex items-center h-full flex-1 min-w-0 overflow-x-auto no-scrollbar px-1 gap-0.5"
      @wheel.prevent="onWheelScroll"
    >
      <div
        v-for="(tab, index) in tabs"
        :key="tab.id"
        role="tab"
        tabindex="0"
        :data-testid="`stream-tab-${index}`"
        :aria-selected="tab.id === activeTabId"
        :title="getTabTooltip(tab)"
        :draggable="!isDragging && editingTabId !== tab.id"
        :class="[
          'group/tab relative flex items-center gap-1.5 h-6.5 px-2.5 rounded-md text-xs font-medium cursor-pointer transition-colors max-w-48 min-w-20 shrink-0 border focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/30',
          tab.id === activeTabId
            ? 'bg-[#1f2227] text-white border-[#2a2d33]'
            : 'bg-transparent text-gray-400 border-transparent hover:text-gray-200 hover:bg-[#1c1f24]',
          isDragging && overTabId === tab.id && tab.id !== activeTabId
            ? 'ring-1 ring-blue-500 bg-blue-500/10 text-white'
            : '',
          dragOverTabIndex === index && draggedTabIndex !== index
            ? 'border-l-2 border-l-white/60'
            : '',
        ]"
        @click="switchTab(tab.id)"
        @dblclick.stop="startRename(tab)"
        @auxclick.middle.prevent="requestCloseTab(tab.id)"
        @keydown.enter.self="switchTab(tab.id)"
        @keydown.space.self.prevent="switchTab(tab.id)"
        @dragstart="onTabDragStart(index, $event)"
        @dragover="onTabDragOver(index, $event)"
        @drop="onTabDrop(index, $event)"
        @dragend="onTabDragEnd"
        @mouseenter="onTabMouseEnter(tab.id)"
        @mouseleave="onTabMouseLeave"
        @mouseup="onTabMouseUp(tab.id)"
      >
        <!-- Recording indicator -->
        <span
          v-if="isTabRecording(tab)"
          class="size-1.5 rounded-full bg-red-500 shrink-0"
          :aria-label="$t('tabs.recordingIndicator')"
        />

        <!-- Platform icons -->
        <div
          v-if="getTabPlatforms(tab).length > 0"
          class="flex items-center gap-1 shrink-0"
          aria-hidden="true"
        >
          <component
            :is="platformMeta[platform].icon"
            v-for="platform in getTabPlatforms(tab)"
            :key="platform"
            class="size-3"
            :class="platformMeta[platform].colorClass"
          />
        </div>
        <Layers v-else class="size-3 text-gray-500 shrink-0" aria-hidden="true" />

        <!-- Inline rename input or label -->
        <input
          v-if="editingTabId === tab.id"
          ref="renameInputRef"
          v-model="editingName"
          type="text"
          maxlength="32"
          :placeholder="t('tabs.renamePlaceholder')"
          class="w-24 bg-[#0f1115] border border-[#3a3f4b] rounded px-1 py-0 text-xs text-white focus:outline-none focus:border-white/40"
          @click.stop
          @keydown.enter.stop="handleRenameEnter"
          @keydown.escape.stop="cancelRename"
          @blur="commitRename"
        />
        <span v-else class="truncate leading-tight py-0.5">
          {{ getResolvedLabel(tab).label }}
        </span>

        <!-- Stream count badge when custom-named or dynamically grouped with 2+ streams -->
        <span
          v-if="editingTabId !== tab.id && getResolvedLabel(tab).showCountBadge"
          class="text-[10px] font-mono tabular-nums text-gray-500 shrink-0"
        >
          {{ tab.streams.length }}
        </span>

        <!-- Close button -->
        <button
          v-if="hasMultipleTabs && editingTabId !== tab.id"
          type="button"
          :data-testid="`close-tab-${index}`"
          :aria-label="$t('tabs.closeTab')"
          :class="[
            'ml-auto -mr-1 size-4 rounded flex items-center justify-center transition-opacity cursor-pointer text-gray-400 hover:text-white hover:bg-white/10 shrink-0 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/30',
            tab.id === activeTabId
              ? 'opacity-60 hover:opacity-100'
              : 'opacity-0 group-hover/tab:opacity-70 hover:opacity-100',
          ]"
          @click.stop="requestCloseTab(tab.id)"
        >
          <X class="size-3" aria-hidden="true" />
        </button>
      </div>

      <!-- New tab button / stream drop target -->
      <button
        type="button"
        data-testid="new-tab-bar-btn"
        :disabled="!canCreateTab"
        :aria-label="$t('tabs.newTab')"
        :title="$t('tabs.newTabTooltip')"
        :class="[
          'h-6.5 px-1.5 rounded-md flex items-center justify-center gap-1 text-xs transition-colors cursor-pointer shrink-0 border focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/30',
          isDragging && overTabId === NEW_TAB_DROP_TARGET
            ? 'ring-1 ring-blue-500 bg-blue-500/15 border-blue-500/50 text-white'
            : isDragging
              ? 'border-dashed border-[#3a3f4b] text-gray-300 bg-[#181a1f]'
              : 'border-transparent text-gray-400 hover:text-white hover:bg-[#1c1f24]',
          !canCreateTab ? 'opacity-30 pointer-events-none' : '',
        ]"
        @click="handleCreateTab"
        @mouseenter="onTabMouseEnter(NEW_TAB_DROP_TARGET)"
        @mouseleave="onTabMouseLeave"
        @mouseup="onTabMouseUp(NEW_TAB_DROP_TARGET)"
      >
        <Plus class="size-3.5" aria-hidden="true" />
        <span v-if="isDragging" class="text-[11px] pr-1 whitespace-nowrap">
          {{ $t("tabs.dropToNewTab") }}
        </span>
      </button>
    </div>
  </nav>

  <ConfirmDialog
    v-model:open="showCloseConfirm"
    :title="$t('tabs.closeRecordingTitle')"
    :description="$t('tabs.closeRecordingDescription')"
    :confirm-text="$t('tabs.closeRecordingConfirm')"
    variant="destructive"
    @confirm="handleConfirmCloseTab"
    @cancel="handleCancelCloseTab"
  />
</template>

<style scoped>
.no-scrollbar {
  scrollbar-width: none;
}
.no-scrollbar::-webkit-scrollbar {
  display: none;
}
</style>
