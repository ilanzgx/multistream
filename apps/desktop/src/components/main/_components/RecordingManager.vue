<script setup lang="ts">
import { invoke } from "@tauri-apps/api/core";
import { openGallery } from "@/lib/gallery";
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { PopoverContent, PopoverPortal, PopoverRoot, PopoverTrigger } from "reka-ui";
import { Video, ChevronRight, Trash2 } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import ConfirmDialog from "@/components/dialogs/ConfirmDialog.vue";
import { useRecording, remuxProgressMap, type OrphanRecording } from "@/composables/useRecording";
import { toast } from "@/composables/useToast";
import { recordingDuration as duration } from "@/lib/recordingDuration";
import RecordingFileAction from "@/components/dialogs/_components/RecordingFileAction.vue";
import { createReusableTemplate, until } from "@vueuse/core";

import { KickIcon, TwitchIcon, YoutubeIcon } from "@/components/icons";
import RecordingThumbnail from "./RecordingThumbnail.vue";
import ChannelIdentity from "./ChannelIdentity.vue";
import { newestRecordingsFirst, type recordingFileInfo } from "@/lib/recordingFileInfo";
import AutomaticRecordings from "./AutomaticRecordings.vue";
import { useRecordingRules } from "@/composables/useRecordingRules";
import { useLiveStatus } from "@/composables/useLiveStatus";

const { getStatus } = useLiveStatus();
const platforms = {
  twitch: { icon: TwitchIcon, color: "text-[#9146FF]" },
  kick: { icon: KickIcon, color: "text-[#53FC18]" },
  youtube: { icon: YoutubeIcon, color: "text-[#FF0000]" },
};
function identity(channel: string, platform?: string) {
  if (platform !== "twitch" && platform !== "kick" && platform !== "youtube") return;
  return { ...platforms[platform], avatar: getStatus(channel, platform)?.avatarUrl };
}
const { t, locale } = useI18n();
const {
  recordings,
  activeCaptureCount,
  managerTab,
  recent,
  orphans,
  checkDependencies,
  stopRecording,
  recoverOrphan,
  dismissOrphan,
} = useRecording();
const [DefineRows, RecordingRows] = createReusableTemplate();
const quick = ref(false);
watch(activeCaptureCount, (count) => {
  if (!count) quick.value = false;
});
const selected = ref<string[]>([]);
const pending = ref<OrphanRecording[]>([]);
const deleting = ref(false);
const deletingCompleted = ref<(typeof recent.value)[number] | null>(null);
const working = ref(false);
const active = computed(() => [
  ...Array.from(recordings.values(), (entry) => ({
    id: entry.streamId,
    channel: entry.channel,
    platform: entry.platform,
    identity: identity(entry.channel, entry.platform),
    status: entry.status === "starting" ? "recording" : entry.status,
    elapsed: entry.elapsed,
    bytes: remuxProgressMap.get(entry.streamId)?.bytes ?? entry.bytes,
  })),
  ...orphans.value
    .filter((o) => o.isRecovering)
    .map((o) => ({
      id: o.id,
      channel: o.channel,
      platform: o.filename.split("_")[0],
      identity: identity(o.channel, o.filename.split("_")[0]),
      status: "remuxing",
      elapsed: 0,
      bytes: remuxProgressMap.get(o.id)?.bytes,
    })),
]);
const longestCapture = computed(() =>
  Math.max(
    0,
    ...active.value
      .filter((row) => row.status === "recording" || row.status === "reconnecting")
      .map((row) => row.elapsed)
  )
);
const available = computed(() => orphans.value.filter((o) => !o.isRecovering));
const chosen = computed(() => available.value.filter((o) => selected.value.includes(o.id)));
const { rules } = useRecordingRules();
const tabs = computed(() => ({
  active: active.value.length,
  automaticRules: Object.keys(rules.value).length,
  recent: recent.value.length,
  incomplete: available.value.length,
}));
const size = (bytes: number) =>
  new Intl.NumberFormat(locale.value, {
    style: "unit",
    unit: bytes >= 1e9 ? "gigabyte" : "megabyte",
    maximumFractionDigits: 2,
  }).format(bytes / (bytes >= 1e9 ? 1e9 : 1e6));
const completedRows = computed(() => newestRecordingsFirst(recent.value));
const incompleteRows = computed(() => newestRecordingsFirst(available.value));
function fileRow(
  item: { filename: string; channel?: string },
  info: ReturnType<typeof recordingFileInfo>
) {
  const { platform, name, timestamp } = info;
  const channel = item.channel || name;
  return {
    platform,
    name: channel,
    avatar: platform ? getStatus(channel, platform)?.avatarUrl : undefined,

    description: timestamp?.toLocaleString(locale.value) ?? item.filename,
  };
}
function manage() {
  quick.value = false;
  managerTab.value = active.value.length
    ? "active"
    : available.value.length
      ? "incomplete"
      : recent.value.length
        ? "recent"
        : "active";
}
// Keep the last tab mounted while the dialog animates out.
const displayedTab = ref<NonNullable<typeof managerTab.value>>(managerTab.value ?? "active");
watch(managerTab, (tab, previous) => {
  if (!tab) return;
  displayedTab.value = tab;
  selected.value = [];
  if (!previous) void checkDependencies();
});
function requestDelete() {
  pending.value = [...chosen.value];
  deleting.value = true;
}
async function batch(remove: boolean) {
  if (working.value) return;
  working.value = true;
  const items = remove ? pending.value : [...chosen.value];
  try {
    if (!remove) managerTab.value = "active";
    for (const item of items) {
      if (!available.value.some((o) => o.id === item.id)) continue;
      if (remove) await dismissOrphan(item.id);
      else {
        await recoverOrphan(item.id);
        if (items.length > 1)
          await until(orphans).toMatch(
            (list) => !list.some((o) => o.id === item.id && o.isRecovering),
            { deep: true }
          );
      }
    }
  } finally {
    working.value = false;
    selected.value = [];
    pending.value = [];
  }
}
async function deleteCompleted() {
  const item = deletingCompleted.value;
  if (!item || working.value) return;
  working.value = true;
  try {
    await invoke("delete_recording_file", { id: item.resultId });
    recent.value = recent.value.filter((entry) => entry.resultId !== item.resultId);
  } catch {
    toast.error(t("gallery.failed"));
  } finally {
    working.value = false;
    deletingCompleted.value = null;
  }
}
function switchTab(key: string | number) {
  if (key === "active" || key === "automaticRules" || key === "recent" || key === "incomplete")
    managerTab.value = key;
}
</script>
<template>
  <DefineRows>
    <div class="divide-y divide-[#2a2d33]">
      <p v-if="!active.length" class="my-8 text-center text-xs text-gray-400">
        {{ t("recordings.empty") }}
      </p>
      <div v-for="row in active" :key="row.id" class="flex gap-2 items-center py-3">
        <div class="relative shrink-0 size-8">
          <span
            class="grid place-items-center rounded-full size-8 text-gray-300 text-sm bg-[#2a2d33]"
            >{{ row.channel.slice(0, 1).toUpperCase() }}</span
          >
          <img
            v-if="row.identity?.avatar"
            :key="row.identity.avatar"
            :src="row.identity.avatar"
            alt=""
            class="absolute inset-0 size-8 rounded-full object-cover"
            @error="($event.target as HTMLImageElement).hidden = true"
          />
          <span
            class="absolute -bottom-0.5 -right-0.5 size-3 rounded-full border-2 border-[#14161a]"
            :class="row.status === 'recording' ? 'bg-red-500' : 'bg-gray-400'"
          />
        </div>
        <div class="flex-1 min-w-0">
          <div class="flex items-center gap-1.5 text-sm">
            <span class="truncate">{{ row.channel }}</span>
            <component
              :is="row.identity.icon"
              v-if="row.identity"
              class="size-3.5 shrink-0"
              :class="row.identity.color"
              role="img"
              :aria-label="row.platform"
            />
          </div>
          <div class="text-xs text-gray-400 tabular-nums">
            {{
              row.status === "recording"
                ? duration(row.elapsed)
                : t("settings.recording." + row.status)
            }}<span v-if="row.bytes" class="ml-2">{{ size(row.bytes) }}</span>
          </div>
        </div>
        <Button
          v-if="row.status === 'recording' || row.status === 'reconnecting'"
          size="sm"
          variant="outline"
          class="text-xs border-[#2a2d33] bg-[#1e2127] text-white hover:bg-[#2a2d33] hover:text-white"
          @click="stopRecording(row.id)"
          >{{ t("stream.actions.stopRecord") }}</Button
        >
      </div>
    </div>
  </DefineRows>
  <PopoverRoot v-model:open="quick">
    <Transition
      enter-active-class="motion-safe:transition-opacity duration-200"
      leave-active-class="motion-safe:transition-opacity duration-150"
      enter-from-class="opacity-0"
      leave-to-class="opacity-0"
    >
      <PopoverTrigger v-if="activeCaptureCount" as-child>
        <button
          type="button"
          data-testid="recordings-btn"
          :title="t('recordings.open')"
          class="flex h-6 min-w-0 max-w-full items-center gap-1.5 text-[11px] leading-none font-medium text-gray-400 hover:text-gray-200 focus-visible:text-gray-200 transition-colors cursor-pointer"
        >
          <span class="size-1.5 shrink-0 rounded-full bg-red-500/90" aria-hidden="true" />
          <span class="truncate">{{ t("recordings.title") }} ({{ activeCaptureCount }})</span>
          <span class="shrink-0 font-mono tabular-nums">{{ duration(longestCapture) }}</span>
        </button>
      </PopoverTrigger>
    </Transition>
    <PopoverPortal>
      <PopoverContent
        side="top"
        align="center"
        :side-offset="10"
        :collision-padding="16"
        class="z-50 w-72 max-w-[90vw] rounded-xl bg-[#14161a] border border-[#2a2d33] text-white p-3 shadow-lg"
        @close-auto-focus="if (managerTab) $event.preventDefault();"
      >
        <div class="flex items-center gap-2 px-1 text-sm font-medium">
          <Video class="size-4 text-gray-400" />{{ t("recordings.title")
          }}<span class="ml-auto text-gray-400">{{ active.length }}</span>
        </div>
        <div class="max-h-[45vh] overflow-y-auto"><RecordingRows /></div>
        <Button
          data-testid="open-recordings"
          variant="ghost"
          class="w-full justify-between text-xs bg-[#1f2227] text-gray-200 hover:bg-[#2a2d33] hover:text-white"
          @click="manage"
          >{{ t("recordings.open") }}<ChevronRight class="size-4"
        /></Button>
      </PopoverContent>
    </PopoverPortal>
  </PopoverRoot>
  <Dialog
    :open="!!managerTab"
    :modal="false"
    @update:open="if (!$event && !deleting && !deletingCompleted) managerTab = null;"
  >
    <DialogContent
      data-testid="recording-manager"
      class="flex flex-col bg-[#14161a] border-[#2a2d33] text-white md:max-w-2xl h-[28rem] max-h-[88vh] gap-4"
      @focus-outside.prevent
      @interact-outside="if (deleting || deletingCompleted) $event.preventDefault();"
    >
      <DialogTitle class="flex items-center gap-2"
        ><Video class="size-5 text-gray-400" />{{ t("recordings.title") }}</DialogTitle
      >
      <Button
        v-if="displayedTab === 'recent'"
        size="sm"
        variant="ghost"
        class="absolute right-14 top-4 text-xs text-gray-400 hover:text-white hover:bg-white/5"
        @click="
          managerTab = null;
          openGallery();
        "
        >{{ t("gallery.openGallery") }}</Button
      >
      <DialogDescription class="sr-only">{{ t("recordings.open") }}</DialogDescription>
      <Tabs :model-value="displayedTab" @update:model-value="switchTab">
        <TabsList class="grid grid-cols-4 w-full bg-[#1f2227]">
          <TabsTrigger
            v-for="(count, key) in tabs"
            :key="key"
            :value="key"
            :title="t('recordings.' + key)"
            :data-testid="'recordings-' + key"
            class="min-w-0 text-xs gap-1.5 text-gray-400 hover:text-white data-[state=active]:bg-[#2a2d33] data-[state=active]:text-white"
            ><span class="truncate">{{ t("recordings." + key) }}</span
            ><span class="tabular-nums text-gray-400">{{ count }}</span></TabsTrigger
          >
        </TabsList>
      </Tabs>
      <div
        v-if="displayedTab === 'incomplete' && available.length"
        class="flex h-8 shrink-0 items-center gap-2 text-xs text-gray-300"
      >
        <label class="flex min-w-0 gap-2 items-center mr-auto cursor-pointer pl-2.5"
          ><input
            type="checkbox"
            class="size-4 shrink-0 accent-white [color-scheme:dark]"
            :disabled="working"
            :checked="chosen.length === available.length"
            :indeterminate="chosen.length > 0 && chosen.length < available.length"
            @change="
              selected = chosen.length === available.length ? [] : available.map((o) => o.id)
            "
          /><span class="truncate">{{ t("recordings.all") }}</span></label
        >
        <span
          class="tabular-nums whitespace-nowrap"
          aria-live="polite"
          :class="{ invisible: !chosen.length }"
          >{{ chosen.length }} ({{ size(chosen.reduce((n, o) => n + o.sizeBytes, 0)) }})</span
        >
        <Button
          variant="outline"
          class="border-[#2a2d33] bg-[#1e2127] text-gray-300 hover:text-white hover:bg-[#2a2d33] text-xs"
          size="sm"
          :disabled="working || !chosen.length"
          @click="batch(false)"
          >{{ t("settings.recording.orphanConvert") }}</Button
        >
        <Button
          variant="ghost"
          size="sm"
          class="hover:bg-[#2a2d33] hover:text-red-400 text-xs"
          :disabled="working || !chosen.length"
          @click="requestDelete"
          >{{ t("settings.recording.orphanDismiss") }}</Button
        >
      </div>
      <AutomaticRecordings v-if="displayedTab === 'automaticRules'" />
      <div v-else class="min-h-0 flex-1 overflow-y-auto scrollbar-thin divide-y divide-[#2a2d33]">
        <RecordingRows v-if="displayedTab === 'active'" />
        <template v-else-if="displayedTab === 'recent'">
          <p v-if="!recent.length" class="my-16 text-center text-sm text-gray-400">
            {{ t("recordings.emptyRecent") }}
          </p>
          <div
            v-for="{ item, info } in completedRows"
            :key="item.resultId"
            class="flex gap-2.5 px-2.5 py-2.5 items-center hover:bg-[#1c1f24]"
            :title="item.filename"
          >
            <ChannelIdentity v-bind="fileRow(item, info)">
              <template #image="{ avatar }">
                <RecordingThumbnail :id="item.resultId" :avatar="avatar" />
              </template>
            </ChannelIdentity>
            <span class="min-w-0 max-w-[35%] truncate text-xs text-gray-400">{{
              t(item.partial ? "settings.recording.partial" : "settings.recording.saved")
            }}</span>
            <span class="text-xs tabular-nums text-gray-300">{{ size(item.sizeBytes) }}</span>
            <div class="flex items-center gap-1.5">
              <RecordingFileAction :stream-id="item.resultId" play :disabled="working" />
              <RecordingFileAction :stream-id="item.resultId" :disabled="working" />
              <Button
                variant="outline"
                size="sm"
                class="border-[#2a2d33] bg-[#1e2127] text-gray-400 hover:text-red-400 hover:bg-[#2a2d33] p-0 size-8 shrink-0 select-none transition-all duration-150 active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-white/20"
                :title="t('gallery.trash')"
                :aria-label="t('gallery.trash')"
                type="button"
                data-testid="delete-recording-file"
                :disabled="working"
                @click="deletingCompleted = item"
              >
                <Trash2 class="size-3.5" aria-hidden="true" />
              </Button>
            </div>
          </div>
        </template>
        <template v-else>
          <p v-if="!available.length" class="my-16 text-center text-sm text-gray-400">
            {{ t("recordings.emptyIncomplete") }}
          </p>
          <div
            v-for="{ item, info } in incompleteRows"
            :key="item.id"
            class="flex items-center gap-2.5 px-2.5 hover:bg-[#1c1f24]"
            :title="item.filename"
          >
            <label class="flex min-w-0 flex-1 items-center gap-2.5 py-2.5 cursor-pointer">
              <input
                v-model="selected"
                :value="item.id"
                type="checkbox"
                class="size-4 accent-white [color-scheme:dark]"
                :disabled="working"
              />
              <ChannelIdentity v-bind="fileRow(item, info)">
                <template #image="{ avatar }">
                  <RecordingThumbnail :id="item.id" :avatar="avatar" />
                </template>
              </ChannelIdentity>
              <span class="text-xs tabular-nums text-gray-300">{{ size(item.sizeBytes) }}</span>
            </label>
            <div class="flex items-center gap-1.5">
              <RecordingFileAction :stream-id="item.id" play :disabled="working" />
              <RecordingFileAction :stream-id="item.id" :disabled="working" />
            </div>
          </div>
        </template>
      </div>
    </DialogContent>
  </Dialog>
  <ConfirmDialog
    v-model:open="deleting"
    :title="t('confirm.deleteOrphan.title') + ' (' + pending.length + ')'"
    :description="t('recordings.remove') + ' ' + size(pending.reduce((n, o) => n + o.sizeBytes, 0))"
    :confirm-text="t('confirm.deleteOrphan.confirm')"
    :cancel-text="t('common.close')"
    variant="destructive"
    @confirm="batch(true)"
  />
  <ConfirmDialog
    :open="!!deletingCompleted"
    :title="t('gallery.trash')"
    :description="
      deletingCompleted
        ? t('gallery.confirm', { count: 1, size: size(deletingCompleted.sizeBytes) })
        : ''
    "
    :confirm-text="t('gallery.trash')"
    :cancel-text="t('common.cancel')"
    variant="destructive"
    @confirm="deleteCompleted"
    @update:open="if (!$event) deletingCompleted = null;"
  />
</template>
