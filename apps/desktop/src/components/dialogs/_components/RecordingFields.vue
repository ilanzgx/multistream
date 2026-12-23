<script setup lang="ts">
import { computed } from "vue";
import { FolderOpen, RotateCcw } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import { usePreferences } from "@/composables/usePreferences";
import { selectRecordingFolder } from "@/lib/recordingFolder";

defineProps<{ automatic?: boolean; youtube?: boolean }>();
const quality = defineModel<string>("quality", { required: true });
const folder = defineModel<string>("folder", { required: true });
const mode = defineModel<string>("mode", { required: true });
const minutes = defineModel<number>("minutes", { required: true });
const time = defineModel<string>("time");
const newOnly = defineModel<boolean>("newOnly");
const limit = defineModel<number>("limit");
const { recordingPath, recordingPaths } = usePreferences();
const folderOptions = computed(() => {
  const list = [...recordingPaths.value];
  if (folder.value && !list.includes(folder.value)) list.push(folder.value);
  return list;
});
async function chooseFolder() {
  const path = await selectRecordingFolder();
  if (path) folder.value = path;
}
</script>
<template>
  <label v-if="automatic" class="block text-sm text-gray-300">
    {{ $t("recordings.startWhen") }}
    <select v-model="newOnly" data-testid="auto-start-when">
      <option :value="false">{{ $t("recordings.alwaysLive") }}</option>
      <option :value="true">{{ $t("recordings.newOnly") }}</option>
    </select>
  </label>
  <label class="block text-sm text-gray-300"
    >{{ $t("recordings.quality") }}
    <select v-model="quality" data-testid="capture-quality">
      <option v-if="automatic" value="">{{ $t("recordings.useDefault") }}</option>
      <option
        v-for="q in ['best', '1080p', '720p', '480p', '360p', 'worst', 'audio_only']"
        :key="q"
        :value="q"
      >
        {{ $t("settings.recording.quality" + q.charAt(0).toUpperCase() + q.slice(1)) }}
      </option>
    </select></label
  >
  <div class="space-y-1.5 text-sm text-gray-300" :class="{ 'sm:col-span-2': automatic }">
    <p>{{ $t("settings.recording.pathTitle") }}</p>
    <div class="flex items-center gap-2">
      <select
        v-if="folderOptions.length"
        v-model="folder"
        class="!mt-0 flex-1 min-w-0 !py-1.5 !text-xs font-mono"
        :aria-label="$t('settings.recording.pathTitle')"
      >
        <option value="">
          {{
            automatic && recordingPath
              ? `${$t("recordings.useDefault")} (${recordingPath})`
              : $t("settings.recording.defaultPath")
          }}
        </option>
        <option v-for="dir in folderOptions" :key="dir" :value="dir">
          {{ dir }}
        </option>
      </select>
      <div
        v-else
        class="flex min-w-0 flex-1 items-center gap-2 rounded-lg bg-[#1e2127] border border-[#2a2d33] px-3 py-1.5 text-xs"
        :title="folder"
      >
        <FolderOpen class="size-3.5 shrink-0 text-gray-400" aria-hidden="true" />
        <span class="truncate font-mono select-all">{{
          folder || (automatic ? recordingPath : "") || $t("settings.recording.defaultPath")
        }}</span>
      </div>
      <Button
        v-if="automatic && folder"
        type="button"
        size="sm"
        variant="ghost"
        :title="$t('recordings.useDefault')"
        :aria-label="$t('recordings.useDefault')"
        @click="folder = ''"
        ><RotateCcw class="size-3.5" aria-hidden="true"
      /></Button>
      <Button
        type="button"
        size="sm"
        variant="outline"
        class="border-[#2a2d33] bg-[#1e2127] text-gray-300 hover:text-white hover:bg-[#2a2d33] text-xs"
        @click="chooseFolder"
      >
        {{ $t("settings.recording.selectFolder") }}
      </Button>
    </div>
  </div>
  <label v-if="automatic && youtube" class="block text-sm text-gray-300">
    {{ $t("recordings.simultaneous") }}
    <input
      v-model="limit"
      data-testid="auto-record-limit"
      type="number"
      min="1"
      max="25"
      required
    />
  </label>
  <label class="block text-sm text-gray-300"
    >{{ $t("recordings.duration") }}
    <select v-model="mode" data-testid="capture-duration">
      <option
        v-for="item in automatic ? ['unlimited', 'minutes'] : ['unlimited', 'minutes', 'until']"
        :key="item"
        :value="item"
      >
        {{ $t("recordings." + item) }}
      </option>
    </select></label
  >
  <input
    v-if="mode === 'minutes'"
    v-model="minutes"
    :class="{ 'self-end': automatic }"
    :aria-label="$t('recordings.minutes')"
    type="number"
    min="1"
    max="1440"
    list="recording-presets"
    required
  />
  <datalist v-if="mode === 'minutes'" id="recording-presets">
    <option v-for="value in [15, 30, 60, 120]" :key="value" :value="value" />
  </datalist>
  <input
    v-if="mode === 'until'"
    v-model="time"
    :aria-label="$t('recordings.until')"
    type="time"
    required
  />
</template>
<style scoped>
select,
input {
  color-scheme: dark;
  display: flex;
  width: 100%;
  margin-top: 0.375rem;
  background: #1e2127;
  color: white;
  border: 1px solid #2a2d33;
  border-radius: 0.5rem;
  padding: 0.5rem 0.75rem;
  font-size: 0.875rem;
}
select {
  cursor: pointer;
}
select:hover {
  border-color: #3a3f4b;
}
</style>
