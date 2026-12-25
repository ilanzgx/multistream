<script setup lang="ts">
import { ref, computed, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { isTauri } from "@/composables/useUpdater";
import { APP_LINKS } from "@/config/links";
import { loadChangelog } from "@/lib/loadChangelog";
import { ExternalLink, RefreshCw, AlertCircle, ChevronDown } from "@lucide/vue";
import ChangelogSections from "./_components/ChangelogSections.vue";

type ChangelogState =
  | { status: "idle" | "loading" | "error" }
  | { status: "success"; release: Awaited<ReturnType<typeof loadChangelog>> };

const props = withDefaults(
  defineProps<{
    open?: boolean;
  }>(),
  {
    open: false,
  }
);

const emit = defineEmits<{
  (e: "update:open", value: boolean): void;
}>();

const { locale } = useI18n();
const isRunningInTauri = isTauri();
const displayVersion = `v${import.meta.env.VITE_APP_VERSION.replace(/^v/, "")}`;
const releaseUrl = APP_LINKS.github.releases + "/tag/" + displayVersion;
const state = ref<ChangelogState>({ status: "idle" });
const expanded = ref(false);

const formattedDate = computed(() => {
  if (state.value.status !== "success" || !state.value.release.publishedAt) {
    return null;
  }
  try {
    return new Date(state.value.release.publishedAt).toLocaleDateString(locale.value, {
      year: "numeric",
      month: "short",
      day: "2-digit",
    });
  } catch {
    return null;
  }
});

async function openExternalLink(url: string) {
  if (isRunningInTauri) {
    try {
      const { open: openUrl } = await import("@tauri-apps/plugin-shell");
      await openUrl(url);
      return;
    } catch (e) {
      console.error("Failed to open URL via Tauri plugin-shell:", e);
    }
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

async function fetchChangelog() {
  state.value = { status: "loading" };
  try {
    state.value = { status: "success", release: await loadChangelog(displayVersion) };
  } catch {
    state.value = { status: "error" };
  }
}

function handleClose() {
  emit("update:open", false);
}

watch(
  () => props.open,
  (isOpen) => {
    if (!isOpen) expanded.value = false;
    if (isOpen && state.value.status !== "success" && state.value.status !== "loading") {
      fetchChangelog();
    }
  },
  { immediate: true }
);
</script>

<template>
  <Dialog :open="open" @update:open="emit('update:open', $event)">
    <DialogContent
      data-testid="changelog-dialog"
      class="bg-[#14161a] border-[#2a2d33] sm:max-w-2xl md:max-w-3xl flex flex-col max-h-[85vh] p-6 outline-none"
      @open-auto-focus.prevent
    >
      <DialogHeader class="space-y-1 text-left pr-6">
        <div class="flex items-center gap-2.5 flex-wrap">
          <DialogTitle class="text-white text-xl font-semibold tracking-tight">
            {{ $t("changelog.title") }}
          </DialogTitle>
          <span
            data-testid="changelog-version-badge"
            class="px-2 py-0.5 text-xs font-mono font-medium bg-[#1e2127] text-gray-200 border border-[#2a2d33] rounded-md tabular-nums"
          >
            {{ displayVersion }}
          </span>
          <span v-if="formattedDate" class="text-xs text-gray-400 tabular-nums">
            {{ formattedDate }}
          </span>
        </div>
        <DialogDescription class="sr-only">
          {{ $t("changelog.description") }}
        </DialogDescription>
      </DialogHeader>

      <!-- Scrollable Release Notes Content -->
      <div
        class="flex-auto min-h-0 overflow-y-auto overflow-x-hidden pr-2 scrollbar-thin"
        data-testid="changelog-body"
      >
        <!-- Loading State -->
        <div
          v-if="state.status === 'loading' || state.status === 'idle'"
          data-testid="changelog-loading"
          class="space-y-4 py-2"
        >
          <span class="sr-only">{{ $t("changelog.loading") }}</span>
          <div v-for="group in 2" :key="group" class="space-y-2.5">
            <div class="h-4 w-28 bg-[#1e2127] rounded animate-pulse" />
            <div class="space-y-2 pl-3">
              <div class="h-3.5 w-full bg-[#1e2127]/80 rounded animate-pulse" />
              <div class="h-3.5 w-5/6 bg-[#1e2127]/80 rounded animate-pulse" />
              <div class="h-3.5 w-4/6 bg-[#1e2127]/80 rounded animate-pulse" />
            </div>
          </div>
        </div>

        <!-- Error State -->
        <div
          v-else-if="state.status === 'error'"
          data-testid="changelog-error"
          class="flex flex-col items-center justify-center text-center py-8 px-4 space-y-3"
        >
          <div
            class="size-10 rounded-full bg-[#1e2127] border border-[#2a2d33] flex items-center justify-center text-gray-400"
            aria-hidden="true"
          >
            <AlertCircle class="size-5" />
          </div>
          <div class="space-y-1 max-w-sm">
            <p class="text-sm font-medium text-white">
              {{ $t("changelog.errorTitle") }}
            </p>
            <p class="text-xs text-gray-400 leading-relaxed">
              {{ $t("changelog.errorDescription") }}
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            data-testid="changelog-retry-btn"
            class="mt-1 border-[#2a2d33] bg-[#1e2127] text-gray-300 hover:text-white hover:bg-[#2a2d33] transition-colors cursor-pointer"
            @click="fetchChangelog"
          >
            <RefreshCw class="size-3.5 mr-1.5" aria-hidden="true" />
            {{ $t("changelog.retry") }}
          </Button>
        </div>

        <!-- Success: Maintenance Release -->
        <div
          v-else-if="state.status === 'success' && state.release.isMaintenance"
          data-testid="changelog-maintenance"
          class="py-6 px-4 rounded-xl bg-[#181a1f] border border-[#2a2d33]/80 text-xs sm:text-sm text-gray-300 leading-relaxed"
        >
          {{ $t("changelog.maintenance") }}
        </div>

        <div
          v-else-if="state.status === 'success'"
          class="space-y-5 py-1"
          data-testid="changelog-sections"
        >
          <ChangelogSections :sections="state.release.highlights" @open="openExternalLink" />
          <template v-if="state.release.technical.length">
            <div v-if="state.release.highlights.length" class="border-t border-[#2a2d33] pt-2">
              <button
                type="button"
                data-testid="changelog-details-toggle"
                :aria-expanded="expanded"
                aria-controls="changelog-details"
                class="flex min-h-10 w-full items-center gap-2 text-sm font-medium text-gray-300 hover:text-white transition-colors cursor-pointer focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-white/50 rounded"
                @click="expanded = !expanded"
              >
                <ChevronDown
                  class="size-4 motion-safe:transition-transform"
                  :class="{ '-rotate-90': !expanded }"
                  aria-hidden="true"
                />
                {{ $t("changelog.technicalDetails") }}
              </button>
            </div>
            <div
              id="changelog-details"
              class="grid motion-safe:transition-[grid-template-rows] duration-200"
              :class="
                expanded || !state.release.highlights.length ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'
              "
              :inert="!expanded && !!state.release.highlights.length"
            >
              <div class="overflow-hidden space-y-5">
                <ChangelogSections
                  :sections="state.release.technical"
                  technical
                  :show-avatars="expanded || !state.release.highlights.length"
                  @open="openExternalLink"
                />
              </div>
            </div>
          </template>
        </div>
      </div>

      <!-- Footer -->
      <DialogFooter
        class="pt-4 mt-2 border-t border-[#2a2d33]/50 flex flex-row items-center justify-between sm:justify-between gap-3"
      >
        <button
          type="button"
          data-testid="changelog-github-link"
          class="inline-flex items-center gap-1.5 text-xs text-gray-400 hover:text-white transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/20 rounded px-1 py-1 min-h-[32px]"
          @click="openExternalLink(releaseUrl)"
        >
          <ExternalLink class="size-3.5 shrink-0" aria-hidden="true" />
          <span>{{ $t("changelog.viewOnGithub") }}</span>
        </button>

        <Button
          type="button"
          data-testid="changelog-close-btn"
          class="bg-white text-black hover:bg-gray-200 font-medium text-xs px-4 min-h-[32px] cursor-pointer transition-colors"
          @click="handleClose"
        >
          {{ $t("changelog.gotIt") }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
