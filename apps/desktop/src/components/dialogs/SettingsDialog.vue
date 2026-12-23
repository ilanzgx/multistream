<script setup lang="ts">
import { ref, watch, onMounted, defineAsyncComponent } from "vue";
import { invoke } from "@tauri-apps/api/core";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogClose,
} from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { isTauri } from "@/composables/useUpdater";
import { useTranscription } from "@/composables/useTranscription";
import { Settings, Database, Link, Captions, Video, Images, Info } from "@lucide/vue";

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
  "min-w-0 flex-auto items-center justify-center gap-1.5 text-xs px-1.5 py-1.5 text-gray-400 hover:text-white dark:text-gray-400 dark:hover:text-white data-[state=active]:bg-[#2a2d33] data-[state=active]:text-white dark:data-[state=active]:text-white transition-colors duration-150";
const visitedTabs = ref(new Set<string | number>());
const isRunningInTauri = isTauri();
const { isSupported } = useTranscription();
const isRecordingSupported = ref<boolean | null>(isRunningInTauri ? null : false);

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
      class="transform-none! filter-none! bg-[#14161a] border-[#2a2d33] max-w-2xl md:max-w-3xl flex flex-col h-215 max-h-[92vh]"
    >
      <DialogHeader>
        <DialogTitle class="text-white">
          {{ $t("settings.title") }}
        </DialogTitle>
        <DialogDescription class="text-gray-400">
          {{ $t("settings.description") }}
        </DialogDescription>
      </DialogHeader>

      <Tabs
        v-model="tab"
        class="flex flex-col flex-1 overflow-hidden mt-2"
        @update:model-value="visitedTabs.add($event)"
        @vue:unmounted="visitedTabs.clear()"
      >
        <TabsList class="w-full flex items-center gap-1 bg-[#1e2127] p-1 px-1.5">
          <TabsTrigger value="geral" :title="$t('settings.tabs.general')" :class="tabClass">
            <Settings class="size-4 shrink-0" />
            <span class="truncate">{{ $t("settings.tabs.general") }}</span>
          </TabsTrigger>

          <TabsTrigger value="dados" :title="$t('settings.tabs.data')" :class="tabClass">
            <Database class="size-4 shrink-0" />
            <span class="truncate">{{ $t("settings.tabs.data") }}</span>
          </TabsTrigger>
          <TabsTrigger value="conexoes" :title="$t('settings.tabs.connections')" :class="tabClass">
            <Link class="size-4 shrink-0" />
            <span class="truncate">{{ $t("settings.tabs.connections") }}</span>
          </TabsTrigger>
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
          <TabsTrigger value="sobre" :title="$t('settings.tabs.about')" :class="tabClass">
            <Info class="size-4 shrink-0" />
            <span class="truncate">{{ $t("settings.tabs.about") }}</span>
          </TabsTrigger>
        </TabsList>

        <div
          :class="
            tab === 'gallery'
              ? 'flex-1 min-h-0 mt-4'
              : 'flex-1 overflow-y-auto mt-4 pr-5 [scrollbar-gutter:stable] scrollbar-thin'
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
      </Tabs>

      <DialogFooter class="pt-5 mt-2 border-t border-[#2a2d33]/50">
        <DialogClose as-child>
          <Button
            variant="outline"
            class="border-[#2a2d33] bg-transparent text-gray-400 hover:text-white hover:bg-white/5 hover:border-[#3a3f4b] transition-all duration-200"
          >
            {{ $t("common.close") }}
          </Button>
        </DialogClose>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
