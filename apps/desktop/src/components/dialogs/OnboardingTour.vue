<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from "vue";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { ChevronLeft, ChevronRight, Check, Info } from "@lucide/vue";
import TourPreview from "./_components/TourPreview.vue";
import { useTranscription } from "@/composables/useTranscription";
import { isTauri } from "@/composables/useUpdater";

const props = withDefaults(
  defineProps<{
    open?: boolean;
    allowOutsideClose?: boolean;
  }>(),
  {
    open: false,
    allowOutsideClose: false,
  }
);

const emit = defineEmits<{
  (e: "update:open", value: boolean): void;
  (e: "complete"): void;
}>();

type TourStep = number | "Workspaces";
const currentStep = ref<TourStep>(1);
const desktop = isTauri();
const newTabShortcut = navigator.platform.startsWith("Mac") ? "⌘ + T" : "Ctrl + T";

const { isSupported } = useTranscription();

const visibleSteps = computed(() => {
  const steps: TourStep[] = [1, "Workspaces", 2, 3, 4];
  if (isSupported.value) steps.push(5);
  steps.push(6, 7);
  return steps;
});

const currentStepIndex = computed(() => {
  const idx = visibleSteps.value.indexOf(currentStep.value);
  return idx === -1 ? 0 : idx;
});

const isFirstStep = computed(() => currentStepIndex.value === 0);
const isLastStep = computed(() => currentStepIndex.value === visibleSteps.value.length - 1);

function handleOutsideClick(e: Event) {
  if (!props.allowOutsideClose) {
    e.preventDefault();
  }
}

function handleOpenChange(isOpen: boolean) {
  emit("update:open", isOpen);
  if (!isOpen) {
    emit("complete");
  }
}

function handleNext() {
  if (!isLastStep.value) {
    const next = visibleSteps.value[currentStepIndex.value + 1];
    if (next !== undefined) currentStep.value = next;
    return;
  }
  handleFinish();
}

function handleBack() {
  if (!isFirstStep.value) {
    const prev = visibleSteps.value[currentStepIndex.value - 1];
    if (prev !== undefined) currentStep.value = prev;
  }
}

function handleSkip() {
  emit("update:open", false);
  emit("complete");
}

function handleFinish() {
  emit("update:open", false);
  emit("complete");
}

function handleKeyDown(e: KeyboardEvent) {
  if (!props.open) return;
  if (e.key === "ArrowRight") {
    e.preventDefault();
    handleNext();
  } else if (e.key === "ArrowLeft" && !isFirstStep.value) {
    e.preventDefault();
    handleBack();
  }
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      currentStep.value = 1;
      window.addEventListener("keydown", handleKeyDown);
      return;
    }
    window.removeEventListener("keydown", handleKeyDown);
  },
  { immediate: true, flush: "sync" }
);

onUnmounted(() => {
  window.removeEventListener("keydown", handleKeyDown);
});
</script>

<template>
  <Dialog :open="open" @update:open="handleOpenChange">
    <DialogContent
      class="bg-[#14161a] border-[#2a2d33] w-[calc(100%-2rem)] sm:max-w-[744px] md:max-w-[744px] h-[610px] max-h-[calc(100dvh-2rem)] p-0 flex flex-col gap-0 overflow-hidden rounded-2xl outline-none"
      @pointer-down-outside="handleOutsideClick"
    >
      <nav class="flex items-center gap-4 pt-3.5 pl-5 sm:pl-8 pr-16 shrink-0">
        <span class="text-sm font-semibold text-white tabular-nums"
          >{{ currentStepIndex + 1 }}
          <span class="font-normal text-gray-400">/ {{ visibleSteps.length }}</span></span
        >
        <div class="flex flex-1 gap-1.5">
          <button
            v-for="(step, idx) in visibleSteps"
            :key="step"
            type="button"
            class="group flex flex-1 items-center h-9 cursor-pointer rounded focus-visible:outline-2 focus-visible:outline-white/50"
            :aria-label="$t('onboarding.goToStep', { step: idx + 1 })"
            :aria-current="step === currentStep ? 'step' : undefined"
            :title="$t('onboarding.step' + step + '.title')"
            @click="currentStep = step"
          >
            <span
              class="w-full h-1 rounded-full group-hover:bg-white transition-colors"
              :class="idx <= currentStepIndex ? 'bg-gray-100' : 'bg-[#363a43]'"
            />
          </button>
        </div>
      </nav>

      <div
        :key="currentStep"
        class="flex-1 min-h-0 overflow-y-auto scrollbar-thin px-5 sm:px-8 pt-3 pb-5 motion-safe:animate-in motion-safe:fade-in-0 duration-150"
        aria-live="polite"
      >
        <div class="flex flex-col min-h-full gap-5">
          <DialogHeader class="text-left gap-2">
            <DialogTitle
              class="text-white text-2xl sm:text-[26px] font-semibold tracking-tight leading-tight"
            >
              {{
                currentStep === 1
                  ? $t("onboarding.title")
                  : $t(`onboarding.step${currentStep}.title`)
              }}
            </DialogTitle>
            <DialogDescription class="text-gray-300 text-[15px] leading-relaxed">
              {{
                currentStep === 3 && desktop
                  ? $t("onboarding.step3.desktopDescription")
                  : $t(`onboarding.step${currentStep}.description`, { key: "D", keys: "1–9" })
              }}
            </DialogDescription>
          </DialogHeader>
          <div class="my-auto">
            <TourPreview :step="currentStep" :desktop="desktop" />
          </div>
          <div class="flex flex-col gap-1.5">
            <span class="flex items-center gap-2 text-sm font-semibold text-white"
              ><Info class="size-4 text-gray-400" aria-hidden="true" />{{
                $t("onboarding.hintLabel")
              }}</span
            >
            <p class="text-sm leading-relaxed text-gray-300">
              {{
                $t(`onboarding.step${currentStep}.hint`, {
                  key: "D",
                  keys: "1–9",
                  shortcut: newTabShortcut,
                  path: `${$t("settings.title")} → ${$t("settings.tabs.connections")}`,
                })
              }}
            </p>
          </div>
        </div>
      </div>

      <footer
        class="flex flex-wrap items-center justify-end gap-2 px-5 sm:px-8 py-4 border-t border-[#2a2d33] bg-[#121418] shrink-0"
      >
        <Button
          v-if="!isLastStep"
          variant="ghost"
          class="mr-auto text-gray-400 hover:text-white hover:bg-white/5 cursor-pointer"
          @click="handleSkip"
        >
          {{ $t("onboarding.skip") }}
        </Button>
        <Button
          v-if="!isFirstStep"
          variant="outline"
          class="border-[#333740] bg-transparent text-gray-200 hover:bg-white/5 hover:text-white cursor-pointer"
          @click="handleBack"
        >
          <ChevronLeft class="size-4" aria-hidden="true" />{{ $t("onboarding.back") }}
        </Button>
        <Button
          class="bg-white text-[#14161a] hover:bg-gray-200 font-semibold cursor-pointer"
          @click="handleNext"
        >
          <template v-if="isLastStep">
            <Check class="size-4" aria-hidden="true" />{{ $t("onboarding.finish") }}
          </template>
          <template v-else>
            {{ $t("onboarding.next") }}<ChevronRight class="size-4" aria-hidden="true" />
          </template>
        </Button>
      </footer>
    </DialogContent>
  </Dialog>
</template>
