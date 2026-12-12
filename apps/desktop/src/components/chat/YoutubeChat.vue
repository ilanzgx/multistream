<script setup lang="ts">
import BaseChat from "./BaseChat.vue";
import YoutubeNativeChat from "./YoutubeNativeChat.vue";
import { isTauri } from "@/composables/useUpdater";
import { PLATFORMS } from "@/config/platforms";

defineProps<{ channel: string }>();
</script>

<template>
  <YoutubeNativeChat v-if="isTauri()" :key="channel.trim()" :channel="channel.trim()" />
  <BaseChat v-else platform="youtube">
    <iframe
      :title="`YouTube Chat: ${channel}`"
      :src="PLATFORMS.youtube.getChatUrl(channel.trim())"
      frameborder="0"
      sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"
    />
  </BaseChat>
</template>
