<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import type { UnifiedChatMessage } from "@/composables/useUnifiedChat";
import type { KickChatMessage } from "@/composables/useKickChat";
import type { YouTubeChatMessage } from "@/composables/useYoutubeChat";
import { useEmotes, type ParsedToken } from "@/composables/useEmotes";
import { Sword, Crown, Gem, Star, Reply, CornerDownRight, Sparkles } from "@lucide/vue";
import TwitchIcon from "@/components/icons/TwitchIcon.vue";
import KickIcon from "@/components/icons/KickIcon.vue";
import YoutubeIcon from "@/components/icons/YoutubeIcon.vue";
import { open as openUrl } from "@tauri-apps/plugin-shell";
import { useTwitchAuth } from "@/composables/useTwitchAuth";
import { useKickAuth } from "@/composables/useKickAuth";
import { useYoutubeAuth } from "@/composables/useYoutubeAuth";

const props = withDefaults(
  defineProps<{
    message: (UnifiedChatMessage | KickChatMessage | YouTubeChatMessage) & {
      isPending?: boolean;
      reply?: UnifiedChatMessage["reply"];
    };
    channelColor: string;
    channelAvatar?: string;
    channelName?: string;
    compact?: boolean;
    showPlatformIcon?: boolean;
    isPending?: boolean;
    canReply?: boolean;
    canMention?: boolean;
    currentUsername?: string | null;
  }>(),
  {
    compact: false,
    showPlatformIcon: false,
    canReply: false,
    canMention: false,
  }
);

const emit = defineEmits<{
  reply: [message: UnifiedChatMessage | KickChatMessage | YouTubeChatMessage];
  mention: [username: string];
}>();

const { username: twitchUsername } = useTwitchAuth();
const { username: kickUsername } = useKickAuth();
const { username: youtubeUsername } = useYoutubeAuth();
const { t } = useI18n();

const channelLabel = computed(
  () =>
    props.channelName ?? (props.message.platform === "youtube" ? undefined : props.message.channel)
);
const channelTooltip = computed(() =>
  channelLabel.value ? t("chat.streamTooltip", { channel: channelLabel.value }) : undefined
);

const activeUsername = computed(() => {
  if (props.currentUsername) return props.currentUsername;
  if (props.message.platform === "kick") return kickUsername.value;
  if (props.message.platform === "youtube") return youtubeUsername.value;
  return twitchUsername.value;
});

const isMentionedOrReplied = computed(() => {
  const myName = activeUsername.value;
  if (!myName) return false;
  const lowerMyName = myName.toLowerCase();

  // Never highlight user's own messages
  if (props.message.username?.toLowerCase() === lowerMyName) return false;

  // 1. Replied to user
  if (props.message.reply) {
    if (
      props.message.reply.parent_username?.toLowerCase() === lowerMyName ||
      props.message.reply.parent_display_name?.toLowerCase() === lowerMyName
    ) {
      return true;
    }
  }

  // 2. Mentioned in message (@username or @display_name)
  const msgText = props.message.message;
  if (!msgText || !msgText.includes("@")) return false;

  const escaped = lowerMyName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(`(^|\\s|[^a-zA-Z0-9_])@${escaped}(\\b|[^a-zA-Z0-9_]|$)`, "i");
  return regex.test(msgText);
});

const isHighlightedReward = computed(
  () => (props.message as UnifiedChatMessage).msg_id === "highlighted-message"
);

const isCustomReward = computed(() =>
  Boolean((props.message as UnifiedChatMessage).custom_reward_id)
);

const youtubeMeta = computed(() => (props.message as UnifiedChatMessage).youtube_meta);

const youtubeHighlightLabel = computed(() => {
  const meta = youtubeMeta.value;
  if (!meta) return "";
  if (meta.kind === "superchat") {
    return meta.amount
      ? `${t("chat.youtube.superchat")} · ${meta.amount}`
      : t("chat.youtube.superchat");
  }
  if (meta.kind === "supersticker") {
    return meta.amount
      ? `${t("chat.youtube.supersticker")} · ${meta.amount}`
      : t("chat.youtube.supersticker");
  }
  if (meta.kind === "membership") {
    return meta.header || t("chat.youtube.membership");
  }
  return "";
});

// Own messages keep a `local-*` id (Twitch never echoes them), so they have no real parent id to reply to.
const isReplyable = computed(
  () =>
    Boolean(props.canReply) &&
    !props.isPending &&
    !props.message.isPending &&
    Boolean(props.message.id) &&
    !props.message.id.startsWith("local-")
);

const { parseMessage, parseYouTubeRuns } = useEmotes();

const parsedTokens = computed(() => {
  const ytRuns = (props.message as UnifiedChatMessage).runs;
  if (props.message.platform === "youtube" && ytRuns && ytRuns.length > 0) {
    return parseYouTubeRuns(ytRuns);
  }
  return parseMessage(props.message.message, props.message.emotes ?? null, props.message.channel);
});

// Twitch IRC prepends `@target_username ` to reply messages for legacy IRC clients,
// but modern clients (Twitch Web/Mobile) keep this mention implicit and omit it from the body.
const displayTokens = computed<ParsedToken[]>(() => {
  const tokens = parsedTokens.value;
  if (!props.message.reply || tokens.length === 0) return tokens;

  const reply = props.message.reply;
  const rawTargets = [reply.parent_username, reply.parent_display_name].filter((s): s is string =>
    Boolean(s && s.trim().length > 0)
  );

  if (rawTargets.length === 0) return tokens;

  const escapedTargets = rawTargets.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const prefixRegex = new RegExp(`^@(?:${escapedTargets.join("|")})[,:]?\\s*`, "i");

  const firstToken = tokens[0];
  if (!firstToken || firstToken.type !== "text" || !prefixRegex.test(firstToken.content)) {
    return tokens;
  }

  const strippedContent = firstToken.content.replace(prefixRegex, "");
  if (strippedContent.length === 0) {
    return tokens.slice(1);
  }

  const updatedToken: ParsedToken = { type: "text", content: strippedContent };
  return [updatedToken, ...tokens.slice(1)];
});

const cleanParentMessage = computed(() => {
  const raw = props.message.reply?.parent_message;
  if (!raw) return "";
  const cleaned = raw.replace(/^@[a-zA-Z0-9_]+[,:]?\s*/, "").trim();
  return cleaned || raw;
});

const parsedBadges = computed(() => {
  const badges = [];
  // Ensure we have an array (just in case the backend sent null or something)
  for (const b of props.message.badges || []) {
    const type = b.split("/")[0];
    if (type === "broadcaster")
      badges.push({
        type,
        icon: Crown,
        color: "text-red-500 fill-red-500/20",
        label: t("chat.badges.broadcaster"),
      });
    else if (type === "moderator")
      badges.push({
        type,
        icon: Sword,
        color: "text-green-500 fill-green-500/20",
        label: t("chat.badges.moderator"),
      });
    else if (type === "vip")
      badges.push({
        type,
        icon: Gem,
        color: "text-pink-400 fill-pink-400/20",
        label: t("chat.badges.vip"),
      });
    else if (type === "subscriber" || type === "founder")
      badges.push({
        type,
        icon: Star,
        color: "text-purple-400 fill-purple-400/20",
        label: t("chat.badges.subscriber"),
      });
  }
  return badges;
});

const nameColor = computed(() => props.message.color || "#e5e7eb"); // Default to gray-200

const handleLinkClick = async (url: string) => {
  try {
    await openUrl(url);
  } catch {
    window.open(url, "_blank", "noopener,noreferrer");
  }
};
</script>

<template>
  <div
    class="message-row group relative px-3 py-1.5 transition-colors"
    :class="[
      isMentionedOrReplied
        ? props.message.platform === 'kick'
          ? 'bg-[#53fc18]/10 hover:bg-[#53fc18]/15'
          : props.message.platform === 'youtube'
            ? 'bg-[#FF0000]/10 hover:bg-[#FF0000]/15'
            : 'bg-[#9146FF]/10 hover:bg-[#9146FF]/15'
        : isHighlightedReward
          ? 'bg-[#9146FF]/10 hover:bg-[#9146FF]/15'
          : youtubeMeta
            ? 'bg-amber-500/[0.08] hover:bg-amber-500/[0.12]'
            : 'hover:bg-white/[0.03]',
      { 'opacity-60': props.isPending || props.message.isPending },
    ]"
  >
    <!-- Mention / Reply Left Highlight Indicator -->
    <div
      v-if="isMentionedOrReplied"
      class="absolute left-0 top-0 bottom-0 w-[3px]"
      :class="
        props.message.platform === 'kick'
          ? 'bg-[#53fc18]'
          : props.message.platform === 'youtube'
            ? 'bg-[#FF0000]'
            : 'bg-[#9146FF]'
      "
    />
    <!-- Highlighted Reward Left Indicator -->
    <div
      v-else-if="isHighlightedReward"
      class="absolute left-0 top-0 bottom-0 w-[3px] bg-[#9146FF]"
      data-testid="chat-highlighted-reward-indicator"
    />
    <!-- YouTube SuperChat / Membership Left Indicator -->
    <div
      v-else-if="youtubeMeta"
      class="absolute left-0 top-0 bottom-0 w-[3px] bg-amber-400/80"
      data-testid="chat-youtube-highlight-indicator"
    />
    <!-- Channel Color Left Indicator -->
    <div
      v-else-if="!props.compact"
      class="absolute left-0 top-0 bottom-0 w-[3px] opacity-70"
      :style="{ backgroundColor: props.channelColor }"
    />

    <div
      v-if="props.message.reply"
      class="flex items-center gap-1 mb-0.5 text-[11px] min-w-0"
      :class="{ 'pl-0.5': !props.compact }"
      data-testid="chat-reply-context"
    >
      <CornerDownRight class="w-3 h-3 text-gray-400 shrink-0" />
      <span class="font-semibold text-gray-300 shrink-0"
        >{{ props.message.reply.parent_display_name
        }}<span class="text-gray-500 font-normal">:</span></span
      >
      <span class="truncate text-gray-400">{{ cleanParentMessage }}</span>
    </div>

    <!-- Action Button (Reply) -->
    <button
      v-if="isReplyable"
      type="button"
      class="absolute right-1.5 top-1 hidden group-hover:flex items-center justify-center w-5 h-5 rounded bg-[#1f232b] hover:bg-[#2a2f3a] text-gray-400 hover:text-gray-100 border border-white/10 shadow-xs transition-colors z-10"
      :title="t('chat.reply')"
      :aria-label="t('chat.reply')"
      data-testid="chat-reply-button"
      @click="emit('reply', props.message)"
    >
      <Reply class="w-2.5 h-2.5" />
    </button>

    <div class="flex items-start gap-2" :class="{ 'pl-1': !props.compact }">
      <template v-if="!props.compact">
        <!-- Channel Avatar -->
        <img
          v-if="props.channelAvatar"
          :src="props.channelAvatar"
          :alt="channelLabel || ''"
          :title="channelTooltip"
          class="w-[18px] h-[18px] rounded-full object-cover mt-[1px] shrink-0 border border-white/5"
          loading="lazy"
          decoding="async"
        />
        <div
          v-else
          class="w-[18px] h-[18px] rounded-full mt-[1px] shrink-0 border border-white/5 flex items-center justify-center text-[8px] font-bold text-white/50 uppercase"
          :style="{ backgroundColor: props.channelColor + '40' }"
          :title="channelTooltip"
        >
          {{ channelLabel?.charAt(0) }}
        </div>
      </template>

      <!-- Message Content -->
      <p class="text-sm leading-relaxed break-words text-gray-300 flex-1 min-w-0">
        <!-- Platform Icon (Only shown in Unified Chat View) -->
        <span v-if="props.showPlatformIcon" class="inline-flex items-center mr-1.5 align-[-0.1em]">
          <TwitchIcon v-if="props.message.platform === 'twitch'" class="w-3 h-3 text-[#9146FF]" />
          <KickIcon
            v-else-if="props.message.platform === 'kick'"
            :size="12"
            :style="{ color: '#53fc18' }"
          />
          <YoutubeIcon
            v-else-if="props.message.platform === 'youtube'"
            :size="12"
            :style="{ color: '#FF0000' }"
          />
        </span>

        <!-- YouTube SuperChat / Membership Badge -->
        <span
          v-if="youtubeHighlightLabel"
          class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-500/15 text-amber-300 border border-amber-400/25 mr-1.5 align-middle select-none"
          data-testid="chat-youtube-meta-badge"
        >
          <span>{{ youtubeHighlightLabel }}</span>
        </span>

        <!-- Channel Points Custom Reward Badge -->
        <span
          v-if="isCustomReward"
          class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[#9146FF]/20 text-[#bf94ff] border border-[#9146FF]/30 mr-1.5 align-middle select-none"
          :title="t('chat.reward')"
          data-testid="chat-custom-reward-badge"
        >
          <Sparkles class="w-2.5 h-2.5" aria-hidden="true" />
          <span>{{ t("chat.reward") }}</span>
        </span>

        <!-- Badges -->
        <component
          :is="badge.icon"
          v-for="badge in parsedBadges"
          :key="badge.type"
          :class="['inline-block w-4 h-4 mr-1 align-[-0.2em]', badge.color]"
          :title="badge.label"
          stroke-width="2.5"
        />

        <!-- User Name -->
        <span
          class="font-bold mr-1 inline-flex items-center gap-1 align-baseline"
          :class="{ 'cursor-pointer hover:underline': props.canMention }"
          :style="{ color: nameColor }"
          :title="props.canMention ? t('chat.mention') : undefined"
          @click="props.canMention ? emit('mention', props.message.username) : undefined"
        >
          {{ props.message.display_name }}<span class="text-gray-400">:</span>
        </span>

        <!-- Tokens -->
        <template v-for="(token, index) in displayTokens" :key="index">
          <span v-if="token.type === 'text'">{{ token.content }}</span>
          <a
            v-else-if="token.type === 'link'"
            :href="token.url"
            class="text-blue-400 hover:text-blue-300 hover:underline transition-colors break-all cursor-pointer"
            @click.prevent.stop="handleLinkClick(token.url)"
            >{{ token.content }}</a
          >
          <img
            v-else
            :src="token.content"
            :alt="token.code"
            :title="token.code"
            class="inline-block object-contain mx-0.5 align-middle"
            style="height: 1.5em; max-width: 100%"
            loading="lazy"
            decoding="async"
          />
        </template>
      </p>
    </div>
  </div>
</template>
