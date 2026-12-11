<script setup lang="ts">
import { ref, onMounted, onUnmounted, watch } from "vue";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Loader2 } from "@lucide/vue";
import { useYoutubeAuth } from "@/composables/useYoutubeAuth";
import { useI18n } from "vue-i18n";
import YoutubeIcon from "@/components/icons/YoutubeIcon.vue";
import { toast } from "@/composables/useToast";

const props = defineProps<{
  open?: boolean;
}>();

const emit = defineEmits<{
  (e: "update:open", value: boolean): void;
}>();

const { t } = useI18n();
const { startLogin, cancelLogin, authenticated, username } = useYoutubeAuth();

const authError = ref<string | null>(null);

function startFlow() {
  authError.value = null;
  startLogin();
}

function handleCancel() {
  emit("update:open", false);
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      if (!authenticated.value) {
        startFlow();
      } else {
        emit("update:open", false);
      }
    } else if (!authenticated.value) {
      cancelLogin();
    }
  },
  { immediate: true }
);

watch(authenticated, (isAuth) => {
  if (isAuth && props.open) {
    toast.success(t("chat.unified.auth.successTitle", { platform: "YouTube" }), {
      description: t("chat.unified.auth.successDesc", {
        username: username.value || t("chat.unified.auth.defaultUser"),
      }),
      duration: 10000,
    });
    emit("update:open", false);
  }
});

const handleAuthError = (e: Event) => {
  const customEvent = e as CustomEvent<string>;
  authError.value = customEvent.detail;
};

onMounted(() => {
  window.addEventListener("youtube-auth-error", handleAuthError);
});

onUnmounted(() => {
  window.removeEventListener("youtube-auth-error", handleAuthError);
  if (!authenticated.value) {
    cancelLogin();
  }
});
</script>

<template>
  <Dialog :open="open" @update:open="emit('update:open', $event)">
    <DialogContent
      class="sm:max-w-md w-full overflow-hidden bg-[#14161a] border-[#2a2d33] text-white"
    >
      <DialogHeader>
        <DialogTitle class="flex items-center gap-2 text-white">
          <YoutubeIcon class="size-5 text-[#FF0000] shrink-0" aria-hidden="true" />
          <span>{{ t("settings.auth.youtubeConnect") }}</span>
        </DialogTitle>
        <DialogDescription class="text-xs text-gray-400">
          {{ t("settings.auth.description") }}
        </DialogDescription>
      </DialogHeader>

      <div class="flex flex-col items-center justify-center py-5 space-y-4 w-full min-w-0">
        <template v-if="authError">
          <div
            class="text-red-400 bg-red-400/10 p-3.5 rounded-xl w-full text-center text-xs border border-red-400/20 leading-relaxed space-y-2"
          >
            <p>{{ t("chat.unified.auth.error") + authError }}</p>
            <p class="text-gray-400">{{ t("settings.auth.youtubeBlockedHint") }}</p>
          </div>
          <Button
            class="w-full bg-[#FF0000] hover:bg-[#e60000] text-white font-medium text-sm transition-colors active:scale-[0.98]"
            @click="startFlow"
          >
            {{ t("chat.unified.auth.tryAgain") }}
          </Button>
        </template>

        <template v-else>
          <p class="text-xs text-gray-300 text-center leading-relaxed px-2">
            {{ t("settings.auth.youtubeWindowHint") }}
          </p>
          <div class="flex items-center justify-center gap-2 pt-2 text-gray-400">
            <Loader2 class="size-4 animate-spin text-[#FF0000]" aria-hidden="true" />
            <span class="text-xs text-gray-400 font-medium">
              {{ t("chat.unified.auth.waiting") }}
            </span>
          </div>
        </template>
      </div>

      <DialogFooter class="pt-4 border-t border-[#2a2d33]/50 sm:justify-end">
        <Button
          variant="outline"
          class="border-[#2a2d33] bg-transparent text-gray-400 hover:text-white hover:bg-white/5 hover:border-[#3a3f4b] transition-all duration-200 text-xs h-9 px-4"
          @click="handleCancel"
        >
          {{ t("chat.unified.auth.cancel") }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
