<script setup lang="ts">
import RecordingFields from "./_components/RecordingFields.vue";
import { ref, shallowRef, watch } from "vue";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogHeader,
  DialogFooter,
} from "@/components/ui/dialog";
import Button from "@/components/ui/button/Button.vue";
import { useRecording } from "@/composables/useRecording";
import { usePreferences } from "@/composables/usePreferences";
import { recordingDuration } from "@/lib/recordingDuration";

const {
  optionsStream,
  pendingClose,
  decideClose,
  recordingFor,
  startRecording,
  stopRecording,
  isRecording,
} = useRecording();
const { recordingQuality, recordingPath } = usePreferences();
const remember = ref(false);
const quality = ref("");
const folder = ref("");
const mode = ref("unlimited");
const minutes = ref(60);
const time = ref("");
// Keep the selected action and channel stable through the dialog exit animation.
const capture = shallowRef<ReturnType<typeof recordingFor>>();
const channelName = ref("");
watch(pendingClose, () => (remember.value = false));
watch(
  optionsStream,
  (stream) => {
    if (!stream) return;
    capture.value = recordingFor(stream);
    channelName.value = stream.displayName || stream.channel;
    quality.value = recordingQuality.value;
    folder.value = recordingPath.value;
    mode.value = "unlimited";
    minutes.value = 60;
    const next = new Date(Date.now() + 3600000);
    time.value = [next.getHours(), next.getMinutes()]
      .map((n) => String(n).padStart(2, "0"))
      .join(":");
  },
  { immediate: true }
);

function submit() {
  const stream = optionsStream.value;
  if (!stream) return;
  if (capture.value) {
    if (recordingFor(stream) === capture.value && isRecording(capture.value.streamId)) {
      void stopRecording(capture.value.streamId);
    }
  } else {
    let durationSeconds: number | undefined;
    if (mode.value === "minutes") durationSeconds = minutes.value * 60;
    if (mode.value === "until") {
      const now = new Date();
      const end = new Date(now);
      end.setHours(Number(time.value.slice(0, 2)), Number(time.value.slice(3)), 0, 0);
      if (end <= now) end.setDate(end.getDate() + 1);
      durationSeconds = Math.ceil((end.getTime() - now.getTime()) / 1000);
    }
    void startRecording(stream, quality.value, { outputDir: folder.value, durationSeconds });
  }
  optionsStream.value = null;
}
</script>
<template>
  <Dialog :open="!!pendingClose" @update:open="!$event && decideClose('cancel')">
    <DialogContent class="bg-[#14161a] border-[#2a2d33] sm:max-w-lg text-white">
      <DialogHeader>
        <DialogTitle>{{ $t("recordings.onClose") }}</DialogTitle>
        <DialogDescription class="text-gray-400 break-words">{{
          pendingClose?.names.join(", ")
        }}</DialogDescription>
      </DialogHeader>
      <label class="flex items-center gap-2 text-sm text-gray-300"
        ><input v-model="remember" type="checkbox" class="accent-white" />
        {{ $t("recordings.remember") }}</label
      >
      <DialogFooter class="flex-wrap gap-2">
        <Button variant="ghost" @click="decideClose('cancel')">{{ $t("common.cancel") }}</Button>
        <Button
          variant="outline"
          class="border-[#3a3f4b] bg-[#1e2127] text-gray-200 hover:bg-[#2a2d33] hover:text-white"
          data-testid="recording-stop-save"
          @click="decideClose('stop', remember)"
          >{{ $t("recordings.stop") }}</Button
        >
        <Button
          variant="outline"
          class="border-[#2a2d33] bg-[#1e2127] text-gray-200 hover:text-white hover:bg-[#2a2d33]"
          data-testid="recording-background"
          @click="decideClose('background', remember)"
          >{{ $t("recordings.background") }}</Button
        >
      </DialogFooter>
    </DialogContent>
  </Dialog>
  <Dialog :open="!!optionsStream" @update:open="!$event && (optionsStream = null)">
    <DialogContent
      data-testid="recording-controls"
      class="bg-[#14161a] border-[#2a2d33] sm:max-w-md md:max-w-md text-white"
    >
      <DialogHeader>
        <DialogTitle>{{
          $t(capture ? "stream.actions.stopRecord" : "stream.actions.record")
        }}</DialogTitle>
        <DialogDescription class="flex items-center gap-2 text-gray-400 min-w-0">
          <span v-if="capture" aria-hidden="true" class="size-2 shrink-0 rounded-full bg-red-500" />
          <span class="truncate">{{ channelName }}</span>
          <span v-if="capture" class="ml-auto font-mono text-xs tabular-nums">{{
            recordingDuration(capture.elapsed)
          }}</span>
        </DialogDescription>
      </DialogHeader>
      <form class="space-y-4 min-w-0" @submit.prevent="submit">
        <template v-if="!capture">
          <RecordingFields
            v-model:quality="quality"
            v-model:folder="folder"
            v-model:mode="mode"
            v-model:minutes="minutes"
            v-model:time="time"
          />
        </template>
        <DialogFooter class="pt-4 border-t border-[#2a2d33]/50 gap-2">
          <Button
            type="button"
            variant="outline"
            class="border-[#2a2d33] bg-transparent text-gray-400 hover:text-white hover:bg-white/5 hover:border-[#3a3f4b] transition-all duration-200"
            @click="optionsStream = null"
            >{{ $t("common.cancel") }}</Button
          >
          <Button
            type="submit"
            data-testid="capture-submit"
            variant="outline"
            class="border-[#2a2d33] bg-[#1e2127] text-gray-200 hover:text-white hover:bg-[#2a2d33] transition-colors duration-150 active:scale-[0.98]"
            :disabled="!!capture && !isRecording(capture.streamId)"
            >{{ $t(capture ? "recordings.stop" : "stream.actions.record") }}</Button
          >
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
</template>
