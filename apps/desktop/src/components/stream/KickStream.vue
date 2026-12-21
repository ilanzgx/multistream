<script setup lang="ts">
import { computed } from "vue";
import BaseStream from "./BaseStream.vue";
import NativeHlsPlayer from "./NativeHlsPlayer.vue";
import { PLATFORMS } from "@/config/platforms";
import { usePreferences } from "@/composables/usePreferences";
import { useLiveStatus } from "@/composables/useLiveStatus";
import { useProfilePicture } from "@/composables/useProfilePicture";
import { useFocusedStream } from "@/composables/useFocusedStream";

const props = defineProps<{ channel: string; channelid: string; backgroundMuted?: boolean }>();

const { kickNativePlayerEnabled } = usePreferences();
const { getStatus } = useLiveStatus();
const { getProfilePicture } = useProfilePicture();
const { isFocused } = useFocusedStream();

const liveStatus = computed(() => getStatus(props.channel, "kick"));
const profilePicture = getProfilePicture(props.channel, "kick");
const isStreamFocused = computed(() => isFocused(props.channelid));
</script>

<template>
  <BaseStream :channelid="channelid" :channel="channel" platform="kick">
    <NativeHlsPlayer
      v-if="kickNativePlayerEnabled"
      :key="channel"
      platform="kick"
      :channel="channel"
      :display-name="liveStatus?.displayName"
      :game-name="liveStatus?.category"
      :channelid="channelid"
      :title="liveStatus?.title"
      :viewer-count="liveStatus?.viewerCount"
      :avatar-url="profilePicture"
      :is-focused="isStreamFocused"
      :background-muted="backgroundMuted"
    />
    <iframe
      v-else
      :title="`Kick Stream: ${channel}`"
      :src="PLATFORMS.kick.getEmbedUrl(channel)"
      allowfullscreen
      frameborder="0"
      scrolling="no"
    />
  </BaseStream>
</template>
