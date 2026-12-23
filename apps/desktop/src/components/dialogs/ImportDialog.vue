<script setup lang="ts">
import { ref, computed } from "vue";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogClose,
} from "@/components/ui/dialog";
import Button from "../ui/button/Button.vue";
import { useStreams } from "@/composables/useStreams";
import { parseUrlOptions } from "@/lib/parseUrlOptions";
import { resolveStream } from "@/lib/streamResolver";
import { useLiveStatus } from "@/composables/useLiveStatus";
import { toast } from "@/composables/useToast";
import { useI18n } from "vue-i18n";
import { APP_LINKS } from "@/config/links";

const { t, locale } = useI18n();
const { getStatus } = useLiveStatus();

const websiteLocale = computed(() =>
  locale.value === "pt" || locale.value === "pt-br" ? "pt-br" : "en"
);

defineProps<{
  open?: boolean;
}>();

const emit = defineEmits<{
  (e: "update:open", value: boolean): void;
}>();

const { addStream, clearStreams } = useStreams();

const importLink = ref("");

const handleImport = async () => {
  const link = importLink.value.trim();
  if (!link) return;

  try {
    const url = new URL(link);
    const parsedStreams = parseUrlOptions(url.search);

    if (!parsedStreams || parsedStreams.length === 0) {
      toast.error(t("import.invalidLink"));
      return;
    }

    const hasYoutube = parsedStreams.some((s) => s.platform === "youtube");
    if (hasYoutube) {
      toast.info(t("toasts.youtube.detecting"), { id: "yt-detecting", duration: 8000 });
    }

    const resolvedList = [];
    try {
      for (const s of parsedStreams) {
        const resolved = await resolveStream(s, getStatus);
        if (resolved) {
          resolvedList.push(resolved);
        } else if (s.platform === "youtube") {
          toast.error(t("toasts.youtube.offline"));
        }
      }
    } finally {
      if (hasYoutube) {
        toast.dismiss("yt-detecting");
      }
    }

    if (resolvedList.length === 0) {
      return;
    }

    if ((await clearStreams()) === false) return;
    for (const resolved of resolvedList) {
      addStream(
        resolved.channel,
        resolved.platform,
        resolved.iframeUrl,
        resolved.displayName,
        resolved.handle
      );
    }

    toast.success(t("import.success"));
    importLink.value = "";
    emit("update:open", false);
  } catch {
    toast.error(t("import.invalidLink"));
  }
};
</script>

<template>
  <Dialog :open="open" :modal="false" @update:open="emit('update:open', $event)">
    <DialogContent class="bg-[#14161a] border-[#2a2d33]">
      <DialogHeader>
        <DialogTitle class="text-white">
          {{ $t("import.title") }}
        </DialogTitle>
        <DialogDescription class="text-gray-400">
          {{ $t("import.description") }}
        </DialogDescription>
      </DialogHeader>

      <div class="space-y-4">
        <input
          v-model="importLink"
          data-testid="import-link-input"
          type="text"
          :placeholder="
            `${APP_LINKS.website}/${websiteLocale}/?action=share... | ` + $t('import.placeholder')
          "
          class="w-full px-3.5 py-2.5 rounded-lg bg-[#0f1115] text-white border border-[#2a2d33] text-sm transition-all duration-200 focus:outline-none focus:border-white/30 focus:ring-1 focus:ring-white/20 focus:shadow-[0_0_0_3px_rgba(255,255,255,0.06)] hover:border-[#3a3f4b] placeholder:text-gray-400"
          @keyup.enter="handleImport"
        />
      </div>

      <DialogFooter class="pt-5 border-t border-[#2a2d33]/50">
        <DialogClose as-child>
          <Button
            variant="outline"
            class="border-[#2a2d33] bg-transparent text-gray-400 hover:text-white hover:bg-white/5 hover:border-[#3a3f4b] transition-all duration-200"
          >
            {{ $t("common.close") }}
          </Button>
        </DialogClose>
        <Button
          data-testid="import-submit-btn"
          class="bg-white text-[#14161a] font-medium border-transparent hover:bg-gray-200 active:scale-[0.98] transition-all duration-200 disabled:opacity-40 disabled:cursor-not-allowed"
          :disabled="!importLink.trim()"
          @click="handleImport"
        >
          {{ $t("import.importButton") }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
