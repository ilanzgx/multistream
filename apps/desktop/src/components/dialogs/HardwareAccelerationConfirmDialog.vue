<script setup lang="ts">
import { ref, onMounted, onUnmounted } from "vue";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Cpu, RotateCcw } from "@lucide/vue";
import { useLinuxGraphics } from "@/composables/useLinuxGraphics";

const COUNTDOWN_SECONDS = 15;

const { confirmHardwareAcceleration, revertAndRestart, isUpdating, isRestarting } =
  useLinuxGraphics();

const secondsLeft = ref(COUNTDOWN_SECONDS);
let countdownTimer: ReturnType<typeof setInterval> | null = null;
let actionTaken = false;

const stopTimer = () => {
  if (countdownTimer) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }
};

const startTimer = () => {
  stopTimer();
  countdownTimer = setInterval(() => {
    if (secondsLeft.value <= 1) {
      secondsLeft.value = 0;
      void handleRevert(true);
      return;
    }
    secondsLeft.value -= 1;
  }, 1000);
};

const handleKeep = async () => {
  if (actionTaken) return;
  actionTaken = true;
  stopTimer();
  const ok = await confirmHardwareAcceleration();
  if (!ok) {
    actionTaken = false;
    if (secondsLeft.value > 0) startTimer();
  }
};

const handleRevert = async (autoReverted = false) => {
  if (actionTaken) return;
  actionTaken = true;
  stopTimer();
  const ok = await revertAndRestart(autoReverted);
  if (!ok) {
    actionTaken = false;
    if (secondsLeft.value > 0) startTimer();
  }
};

onMounted(() => {
  startTimer();
});

onUnmounted(() => {
  stopTimer();
});
</script>

<template>
  <Dialog :open="true" :modal="true">
    <DialogContent
      :show-close-button="false"
      class="bg-[#14161a] border-[#2a2d33] max-w-md text-white"
      @escape-key-down.prevent
      @pointer-down-outside.prevent
      @interact-outside.prevent
    >
      <DialogHeader>
        <div class="flex items-center gap-2.5">
          <div
            class="flex items-center justify-center size-8 rounded-lg bg-[#1f2227] border border-[#2a2d33] shrink-0"
          >
            <Cpu class="size-4 text-gray-300" aria-hidden="true" />
          </div>
          <DialogTitle class="text-white text-base">
            {{ $t("settings.hardwareAcceleration.confirmTitle") }}
          </DialogTitle>
        </div>
        <DialogDescription class="text-gray-400 text-xs leading-relaxed pt-2">
          {{ $t("settings.hardwareAcceleration.confirmDescription", { seconds: secondsLeft }) }}
        </DialogDescription>
      </DialogHeader>

      <DialogFooter class="flex items-center justify-end gap-2 pt-3 border-t border-[#2a2d33]/50">
        <Button
          type="button"
          variant="outline"
          size="sm"
          class="border-[#2a2d33] bg-[#1e2127] text-gray-300 hover:text-white hover:bg-[#2a2d33]"
          :disabled="isUpdating || isRestarting"
          @click="handleRevert(false)"
        >
          <RotateCcw class="size-3.5 mr-1.5" aria-hidden="true" />
          {{ $t("settings.hardwareAcceleration.revertButton") }}
        </Button>
        <Button
          type="button"
          size="sm"
          class="bg-white text-[#14161a] hover:bg-gray-200 font-medium"
          :disabled="isUpdating || isRestarting"
          @click="handleKeep"
        >
          {{ $t("settings.hardwareAcceleration.keepButton") }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
