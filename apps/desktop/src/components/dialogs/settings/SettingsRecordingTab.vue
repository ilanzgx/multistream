<script setup lang="ts">
import { ref, watch } from "vue";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import { TabsContent } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import ConfirmDialog from "@/components/dialogs/ConfirmDialog.vue";
import { usePreferences } from "@/composables/usePreferences";
import RecordingFileAction from "../_components/RecordingFileAction.vue";
import { selectRecordingFolder } from "@/lib/recordingFolder";
import { useRecording } from "@/composables/useRecording";
import { isTauri } from "@/composables/useUpdater";
import {
  Video,
  CalendarClock,
  Clock,
  CheckCircle2,
  ChevronRight,
  Info,
  Trash2,
  Download,
  Settings2,
  ChevronsUp,
  Monitor,
  ChevronsDown,
  FolderOpen,
  RotateCcw,
} from "@lucide/vue";

const props = defineProps<{
  open?: boolean;
  isRecordingSupported?: boolean;
}>();

const isRunningInTauri = isTauri();
const { recordingQuality, recordingPath } = usePreferences();

const {
  orphans,
  closeChoice,
  recordingBusy,
  managerTab,
  activeCaptureCount,
  isDependenciesInstalled,
  isDownloadingDependencies,
  downloadDependenciesProgress,
  downloadDependenciesStep,
  checkDependencies,
  installDependencies,
  uninstallDependencies,
  getEnvSize,
} = useRecording();

const envSize = ref<number>(0);
const showUninstallConfirm = ref(false);

const requestUninstall = () => {
  showUninstallConfirm.value = true;
};

const confirmUninstall = () => {
  uninstallDependencies();
};

const fetchEnvSize = async () => {
  if (isDependenciesInstalled.value) {
    envSize.value = await getEnvSize();
  }
};

watch(isDependenciesInstalled, (installed) => {
  if (installed) {
    fetchEnvSize();
  } else {
    envSize.value = 0;
  }
});

watch(recordingPath, () => {
  if (isDependenciesInstalled.value) void checkDependencies();
});
const emit = defineEmits<{ close: [] }>();
function manage(tab: NonNullable<typeof managerTab.value>) {
  emit("close");
  managerTab.value = tab;
}

const handleSelectRecordingPath = async () => {
  const selected = await selectRecordingFolder();
  if (selected) recordingPath.value = selected;
};

watch(
  [() => props.open, () => props.isRecordingSupported],
  ([isOpen, supported]) => {
    if (isOpen && isRunningInTauri && supported) {
      checkDependencies().then((installed) => {
        if (installed) fetchEnvSize();
      });
    }
  },
  { immediate: true }
);
</script>

<template>
  <TabsContent
    v-if="isRunningInTauri && isRecordingSupported"
    value="gravacao"
    class="space-y-6 mt-0 outline-none"
  >
    <!-- Section Header (Title & Description) -->
    <div class="space-y-2">
      <div class="flex items-center gap-2.5 px-0.5">
        <Video class="size-4 text-gray-400 shrink-0" aria-hidden="true" />
        <div class="min-w-0 flex-1">
          <h3 class="text-white text-sm font-medium">
            {{ $t("settings.recording.enableTitle") }}
          </h3>
          <p class="text-gray-400 text-xs mt-0.5">
            {{ $t("settings.recording.enableDescription") }}
          </p>
          <p v-if="!isRecordingSupported" class="text-xs text-amber-400/90 mt-1">
            {{ $t("settings.recording.unavailableOS") }}
          </p>
        </div>
        <div v-if="isDependenciesInstalled" class="flex items-center justify-end gap-1 flex-wrap">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            data-testid="manage-automatic"
            class="h-8 gap-1.5 text-xs text-gray-400 hover:bg-[#1e2127] hover:text-white"
            :title="$t('recordings.rulesHint')"
            @click="manage('automaticRules')"
          >
            <CalendarClock class="size-3.5" aria-hidden="true" />
            {{ $t("recordings.automaticRules") }}
          </Button>
          <Button
            size="sm"
            variant="outline"
            data-testid="manage-recordings"
            class="h-8 shrink-0 gap-1.5 border-[#2a2d33] bg-[#1e2127] text-gray-200 hover:bg-[#2a2d33] hover:text-white text-xs"
            @click="manage(activeCaptureCount ? 'active' : 'automaticRules')"
            >{{ $t("recordings.open") }}<ChevronRight class="size-3.5"
          /></Button>
        </div>
      </div>

      <!-- Container Card -->
      <div class="border border-[#2a2d33]/60 bg-[#14161a] p-4 rounded-xl space-y-6">
        <!-- 1. Enable Recording / Dependencies Section -->
        <div class="flex items-center justify-between gap-4 pb-5 border-b border-[#2a2d33]/50">
          <div class="flex items-center gap-2.5 px-0.5 min-w-0 flex-1">
            <component
              :is="isDependenciesInstalled ? CheckCircle2 : Download"
              class="size-4 text-gray-400 shrink-0"
              aria-hidden="true"
            />
            <div class="min-w-0 flex-1">
              <h3 class="text-white text-sm font-medium">
                {{
                  $t(
                    isDependenciesInstalled
                      ? "recordings.ready"
                      : "settings.recording.enableFeatureToggle"
                  )
                }}
              </h3>
              <p class="text-gray-400 text-xs mt-0.5">
                {{
                  isDependenciesInstalled
                    ? $t("settings.recording.installSuccess")
                    : $t("settings.recording.downloadDependencies")
                }}
              </p>
            </div>
          </div>
          <div class="shrink-0 flex items-center justify-end">
            <template v-if="isDependenciesInstalled">
              <div class="flex items-center gap-3">
                <span class="text-xs text-gray-400 tabular-nums">
                  {{ (envSize / 1024 / 1024).toFixed(1) }} MB
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  class="size-8 p-0 border-[#2a2d33] bg-[#1e2127] text-gray-300 hover:text-red-400 hover:border-red-500/30 hover:bg-[#2a2d33] text-xs h-8 transition-all duration-150 active:scale-[0.98] select-none focus-visible:ring-2 focus-visible:ring-white/20"
                  :disabled="!isRecordingSupported || recordingBusy"
                  :aria-label="$t('settings.recording.uninstallDependencies')"
                  :title="
                    recordingBusy
                      ? $t('settings.recording.recordingBusy')
                      : $t('settings.recording.uninstallDependencies')
                  "
                  @click="requestUninstall"
                >
                  <Trash2 class="size-3.5" aria-hidden="true" />
                </Button>
              </div>
            </template>
            <Button
              v-else-if="!isDownloadingDependencies"
              size="sm"
              variant="outline"
              class="border-[#2a2d33] bg-[#1e2127] text-gray-300 hover:text-white hover:bg-[#2a2d33] text-xs h-8 transition-all duration-150 active:scale-[0.98] select-none focus-visible:ring-2 focus-visible:ring-white/20"
              :disabled="!isRecordingSupported"
              @click="installDependencies"
            >
              <Download class="size-3.5 mr-1.5" aria-hidden="true" />
              {{ $t("settings.recording.downloadDependencies") }}
            </Button>
            <div v-else class="flex flex-col items-end gap-1.5 w-44">
              <div class="flex justify-between w-full text-xs text-gray-400">
                <span class="truncate max-w-32">{{ downloadDependenciesStep }}</span>
                <span class="tabular-nums font-mono text-xs"
                  >{{ downloadDependenciesProgress }}%</span
                >
              </div>
              <div class="h-1.5 w-full bg-[#2a2d33] rounded-full overflow-hidden">
                <div
                  class="h-full bg-blue-500 transition-all duration-300 rounded-full"
                  :style="{ width: `${downloadDependenciesProgress}%` }"
                ></div>
              </div>
            </div>
          </div>
        </div>

        <!-- 2. Stream Quality Section -->
        <div
          class="space-y-3 pb-5 border-b border-[#2a2d33]/50 transition-opacity duration-200"
          :class="{
            'opacity-50 pointer-events-none': !isDependenciesInstalled,
          }"
        >
          <div class="flex items-center gap-2.5 px-0.5">
            <Settings2 class="size-4 text-gray-400 shrink-0" aria-hidden="true" />
            <div class="min-w-0 flex-1">
              <h3 class="text-white text-sm font-medium">
                {{ $t("settings.recording.qualityTitle") }}
              </h3>
              <p class="text-gray-400 text-xs mt-0.5">
                {{ $t("settings.recording.qualityDescription") }}
              </p>
            </div>
          </div>
          <div
            role="radiogroup"
            :aria-label="$t('settings.recording.qualityTitle')"
            class="bg-[#1e2127] border border-[#2a2d33]/50 p-1 rounded-xl grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-1.5 w-full"
          >
            <button
              v-for="quality in [
                { id: 'best', label: $t('settings.recording.qualityBest'), icon: ChevronsUp },
                { id: '1080p', label: $t('settings.recording.quality1080p'), icon: Monitor },
                { id: '720p', label: $t('settings.recording.quality720p'), icon: Monitor },
                { id: '480p', label: $t('settings.recording.quality480p'), icon: Monitor },
                {
                  id: 'worst',
                  label: $t('settings.recording.qualityWorst'),
                  icon: ChevronsDown,
                },
              ]"
              :key="quality.id"
              type="button"
              role="radio"
              :aria-checked="recordingQuality === quality.id"
              :disabled="!isDependenciesInstalled"
              class="flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg transition-all duration-150 cursor-pointer min-w-0 select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/20 active:scale-[0.98] disabled:cursor-not-allowed"
              :class="
                recordingQuality === quality.id
                  ? 'bg-[#2a2d33] text-white border border-white/10 shadow-xs'
                  : 'text-gray-400 hover:text-white hover:bg-white/5 border border-transparent'
              "
              @click="recordingQuality = quality.id"
            >
              <component
                :is="quality.icon"
                class="size-3.5 shrink-0"
                :class="recordingQuality === quality.id ? 'text-white' : 'text-gray-500'"
                aria-hidden="true"
              />
              <span class="truncate text-xs font-medium">{{ quality.label }}</span>
            </button>
          </div>
        </div>

        <div
          class="space-y-3 pb-5 border-b border-[#2a2d33]/50"
          :class="{ 'opacity-50': !isDependenciesInstalled }"
        >
          <div class="flex items-center gap-2.5 px-0.5">
            <Clock class="size-4 text-gray-400 shrink-0" aria-hidden="true" />
            <div>
              <h3 class="text-white text-sm font-medium">{{ $t("recordings.onClose") }}</h3>
              <p class="text-gray-400 text-xs mt-0.5">{{ $t("recordings.closeHelp") }}</p>
            </div>
          </div>
          <Select v-model="closeChoice" :disabled="!isDependenciesInstalled">
            <SelectTrigger
              data-testid="recording-close-choice"
              :aria-label="$t('recordings.onClose')"
              class="w-full rounded-lg bg-[#1e2127] border-[#2a2d33] text-xs text-gray-200 hover:bg-[#2a2d33]"
              ><SelectValue
            /></SelectTrigger>
            <SelectContent class="bg-[#1e2127] border-[#2a2d33] text-gray-200">
              <SelectItem
                v-for="choice in ['ask', 'stop', 'background']"
                :key="choice"
                class="text-xs focus:bg-[#2a2d33] focus:text-white"
                :value="choice"
                >{{ $t("recordings." + choice) }}</SelectItem
              >
            </SelectContent>
          </Select>
        </div>
        <!-- 3. Save Location Section -->
        <div
          class="space-y-3 transition-opacity duration-200"
          :class="{
            'opacity-50 pointer-events-none': !isDependenciesInstalled,
          }"
        >
          <div class="flex items-center gap-2.5 px-0.5">
            <FolderOpen class="size-4 text-gray-400 shrink-0" aria-hidden="true" />
            <div class="min-w-0 flex-1">
              <h3 class="text-white text-sm font-medium">
                {{ $t("settings.recording.pathTitle") }}
              </h3>
              <p class="text-gray-400 text-xs mt-0.5">
                {{ $t("settings.recording.pathDescription") }}
              </p>
            </div>
          </div>
          <div class="flex items-center gap-2 w-full">
            <div
              class="flex items-center gap-2 text-xs text-gray-300 truncate bg-[#1e2127] border border-[#2a2d33] px-3 py-1.5 rounded-lg flex-1 min-w-0 shadow-2xs"
            >
              <FolderOpen class="size-3.5 text-gray-400 shrink-0" aria-hidden="true" />
              <span class="truncate font-mono text-xs select-all">{{
                recordingPath || $t("settings.recording.defaultPath")
              }}</span>
            </div>
            <div class="flex shrink-0 gap-1.5 items-center">
              <Button
                variant="outline"
                size="sm"
                class="border-[#2a2d33] bg-[#1e2127] text-gray-300 hover:text-white hover:bg-[#2a2d33] text-xs h-8 select-none transition-all duration-150 active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-white/20"
                :disabled="!isDependenciesInstalled"
                @click="handleSelectRecordingPath"
              >
                {{ $t("settings.recording.selectFolder") }}
              </Button>
              <RecordingFileAction stream-id="" :disabled="!isDependenciesInstalled" />
              <Button
                v-if="recordingPath"
                variant="outline"
                size="sm"
                class="border-[#2a2d33] bg-[#1e2127] text-gray-400 hover:text-white hover:bg-[#2a2d33] p-0 size-8 shrink-0 select-none transition-all duration-150 active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-white/20"
                :title="$t('settings.recording.resetFolder')"
                :aria-label="$t('settings.recording.resetFolder')"
                :disabled="!isDependenciesInstalled"
                @click="recordingPath = ''"
              >
                <RotateCcw class="size-3.5" aria-hidden="true" />
              </Button>
            </div>
          </div>
        </div>
      </div>
      <Button
        v-if="isDependenciesInstalled && orphans.length"
        type="button"
        variant="ghost"
        data-testid="review-incomplete"
        class="w-full h-9 gap-2.5 px-4 text-sm font-medium text-gray-200 hover:bg-[#1e2127] hover:text-white"
        @click="manage('incomplete')"
      >
        <Info class="size-4 text-gray-400" aria-hidden="true" />
        <span class="truncate"
          >{{ $t("settings.recording.orphanTitle") }} ({{ orphans.length }})</span
        >
        <span class="ml-auto flex items-center gap-1.5 text-xs text-gray-400"
          >{{ $t("recordings.review") }}<ChevronRight class="size-3.5" aria-hidden="true"
        /></span>
      </Button>
    </div>
  </TabsContent>

  <ConfirmDialog
    :open="showUninstallConfirm"
    :title="$t('settings.recording.uninstallConfirmTitle')"
    :description="$t('settings.recording.uninstallConfirmDescription')"
    :confirm-text="$t('settings.recording.uninstallConfirmButton')"
    :cancel-text="$t('common.close')"
    variant="destructive"
    @update:open="showUninstallConfirm = $event"
    @confirm="confirmUninstall"
  />
</template>
