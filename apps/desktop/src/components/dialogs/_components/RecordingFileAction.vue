<script setup lang="ts">
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "vue-i18n";
import { FolderOpen, Play } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import { useRecording } from "@/composables/useRecording";
import { toast } from "@/composables/useToast";

const props = defineProps<{ streamId: string; play?: boolean }>();
const { t } = useI18n();
const { openFolder } = useRecording();
async function open() {
  try {
    if (props.play) await invoke("open_recording_file", { id: props.streamId });
    else await openFolder(props.streamId);
  } catch {
    toast.error(t("recordings.openFailed"));
  }
}
</script>

<template>
  <Button
    variant="outline"
    size="sm"
    class="border-[#2a2d33] bg-[#1e2127] text-gray-400 hover:text-white hover:bg-[#2a2d33] p-0 size-8 shrink-0 select-none transition-all duration-150 active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-white/20"
    :title="t(play ? 'recordings.openVideo' : 'settings.recording.openFolder')"
    :aria-label="t(play ? 'recordings.openVideo' : 'settings.recording.openFolder')"
    type="button"
    :data-testid="play ? 'open-recording-video' : 'open-recording-folder'"
    @click="open"
  >
    <component :is="play ? Play : FolderOpen" class="size-3.5" aria-hidden="true" />
  </Button>
</template>
