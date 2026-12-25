<script setup lang="ts">
import { ref, computed, watch, onMounted, defineAsyncComponent } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "vue-i18n";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { isTauri } from "@/composables/useUpdater";
import { useTranscription } from "@/composables/useTranscription";
import { Settings, Database, Link, Captions, Video, Images, Info, X } from "@lucide/vue";

import SettingsGeneralTab from "./settings/SettingsGeneralTab.vue";
import SettingsConnectionsTab from "./settings/SettingsConnectionsTab.vue";
import SettingsDataTab from "./settings/SettingsDataTab.vue";
import SettingsResourcesTab from "./settings/SettingsResourcesTab.vue";
import SettingsRecordingTab from "./settings/SettingsRecordingTab.vue";
import SettingsAboutTab from "./settings/SettingsAboutTab.vue";

const SettingsGalleryTab = defineAsyncComponent(() => import("./settings/SettingsGalleryTab.vue"));
const props = defineProps<{
  open?: boolean;
  galleryTarget?: string;
}>();
const { t } = useI18n();
const tab = ref<string | number>("geral");
watch(
  () => [props.open, props.galleryTarget],
  () => {
    if (props.open) tab.value = props.galleryTarget !== undefined ? "gallery" : "geral";
  },
  { immediate: true }
);

const emit = defineEmits<{
  (e: "update:open", value: boolean): void;
}>();

const tabClass =
  "w-full h-8.5 flex-none justify-start gap-2.5 rounded-md px-2.5 py-1.5 text-xs font-medium text-gray-400 hover:text-white hover:bg-white/[0.04] dark:text-gray-400 dark:hover:text-white data-[state=active]:bg-[#1e2127] data-[state=active]:text-white dark:data-[state=active]:bg-[#1e2127] dark:data-[state=active]:text-white data-[state=active]:shadow-none transition-colors duration-150";
const visitedTabs = ref(new Set<string | number>());
const isRunningInTauri = isTauri();
const { isSupported } = useTranscription();
const isRecordingSupported = ref<boolean | null>(isRunningInTauri ? null : false);

const tabTitleKeys: Record<string, string> = {
  geral: "settings.tabs.general",
  dados: "settings.tabs.data",
  conexoes: "settings.tabs.connections",
  recursos: "settings.tabs.resources",
  gravacao: "settings.recording.tabLabel",
  gallery: "gallery.title",
  sobre: "settings.tabs.about",
};

const activeTabTitle = computed(() => t(tabTitleKeys[String(tab.value)] ?? "settings.title"));

onMounted(() => {
  if (isRunningInTauri) {
    invoke<boolean>("is_recording_supported_cmd")
      .then((supported) => {
        isRecordingSupported.value = supported;
      })
      .catch(() => {
        isRecordingSupported.value = false;
      });
  }
});
</script>

<template>
  <Dialog
    v-if="isRecordingSupported !== null"
    :open="open"
    :modal="false"
    @update:open="emit('update:open', $event)"
  >
    <DialogContent
      data-testid="settings-dialog"
      :show-close-button="false"
      class="transform-none! filter-none! p-0! gap-0! overflow-hidden bg-[#14161a] border-[#2a2d33] max-w-3xl md:max-w-[920px] flex flex-col h-210 max-h-[90vh]"
    >
      <Tabs
        v-model="tab"
        orientation="vertical"
        class="flex flex-row flex-1 min-h-0 gap-0 overflow-hidden"
        @update:model-value="visitedTabs.add($event)"
        @vue:unmounted="visitedTabs.clear()"
      >
        <aside
          class="w-[200px] shrink-0 flex flex-col bg-[#0f1115] border-r border-[#2a2d33]/60 select-none"
        >
          <DialogHeader
            class="h-13 shrink-0 flex flex-row items-center px-4 border-b border-[#2a2d33]/60 space-y-0"
          >
            <DialogTitle class="text-sm font-semibold text-white tracking-tight">
              {{ $t("settings.title") }}
            </DialogTitle>
            <DialogDescription class="sr-only">
              {{ $t("settings.description") }}
            </DialogDescription>
          </DialogHeader>

          <TabsList
            class="flex-1 w-full h-auto flex flex-col items-stretch justify-start bg-transparent rounded-none p-2.5 gap-0.5"
          >
            <TabsTrigger value="geral" :title="$t('settings.tabs.general')" :class="tabClass">
              <Settings class="size-4 shrink-0" />
              <span class="truncate">{{ $t("settings.tabs.general") }}</span>
            </TabsTrigger>

            <TabsTrigger value="dados" :title="$t('settings.tabs.data')" :class="tabClass">
              <Database class="size-4 shrink-0" />
              <span class="truncate">{{ $t("settings.tabs.data") }}</span>
            </TabsTrigger>

            <TabsTrigger
              value="conexoes"
              :title="$t('settings.tabs.connections')"
              :class="tabClass"
            >
              <Link class="size-4 shrink-0" />
              <span class="truncate">{{ $t("settings.tabs.connections") }}</span>
            </TabsTrigger>

            <div v-if="isRunningInTauri" class="my-2 border-t border-[#2a2d33]/60" />

            <TabsTrigger
              v-if="isRunningInTauri && isSupported"
              value="recursos"
              :title="$t('settings.tabs.resources')"
              :class="tabClass"
            >
              <Captions class="size-4 shrink-0" />
              <span class="truncate">{{ $t("settings.tabs.resources") }}</span>
            </TabsTrigger>

            <TabsTrigger
              v-if="isRunningInTauri && isRecordingSupported"
              value="gravacao"
              data-testid="recording-tab"
              :title="$t('settings.recording.tabLabel')"
              :class="tabClass"
            >
              <Video class="size-4 shrink-0" />
              <span class="truncate">{{ $t("settings.recording.tabLabel") }}</span>
            </TabsTrigger>

            <TabsTrigger
              v-if="isRunningInTauri"
              value="gallery"
              data-testid="gallery-tab"
              :title="$t('gallery.title')"
              :class="tabClass"
            >
              <Images class="size-4 shrink-0" />
              <span class="truncate">{{ $t("gallery.title") }}</span>
            </TabsTrigger>

            <div class="mt-auto pt-2 border-t border-[#2a2d33]/60">
              <TabsTrigger value="sobre" :title="$t('settings.tabs.about')" :class="tabClass">
                <Info class="size-4 shrink-0" />
                <span class="truncate">{{ $t("settings.tabs.about") }}</span>
              </TabsTrigger>
            </div>
          </TabsList>
        </aside>

        <div class="flex-1 min-w-0 flex flex-col bg-[#14161a]">
          <header
            class="h-13 shrink-0 flex items-center justify-between gap-4 px-6 border-b border-[#2a2d33]/60"
          >
            <h2 class="text-sm font-semibold text-white truncate">
              {{ activeTabTitle }}
            </h2>
            <DialogClose
              data-slot="dialog-close"
              class="-mr-1.5 rounded-lg p-1.5 text-white/60 transition-all duration-200 hover:text-white hover:bg-white/10 focus:outline-hidden"
            >
              <X class="size-4" aria-hidden="true" />
              <span class="sr-only">{{ $t("common.close") }}</span>
            </DialogClose>
          </header>

          <div
            :class="
              tab === 'gallery'
                ? 'flex-1 min-h-0 px-6 py-4 flex flex-col'
                : 'flex-1 min-h-0 overflow-y-auto px-6 py-5 [scrollbar-gutter:stable] scrollbar-thin'
            "
          >
            <SettingsGeneralTab @close="emit('update:open', false)" />
            <SettingsConnectionsTab
              v-if="visitedTabs.has('conexoes')"
              @close="emit('update:open', false)"
            />
            <SettingsDataTab v-if="visitedTabs.has('dados')" @close="emit('update:open', false)" />
            <SettingsResourcesTab
              v-if="visitedTabs.has('recursos') && isRunningInTauri && isSupported"
            />
            <SettingsRecordingTab
              v-if="isRunningInTauri && isRecordingSupported"
              :open="open"
              :is-recording-supported="isRecordingSupported"
              @close="emit('update:open', false)"
            />
            <SettingsGalleryTab
              v-if="tab === 'gallery' && isRunningInTauri"
              :target="galleryTarget ?? ''"
            />
            <SettingsAboutTab v-if="visitedTabs.has('sobre')" @close="emit('update:open', false)" />
          </div>
        </div>
      </Tabs>
    </DialogContent>
  </Dialog>
</template>
