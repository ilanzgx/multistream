<script setup lang="ts">
import { computed, ref, nextTick, watch } from "vue";
import { useI18n } from "vue-i18n";
import ChannelIdentity from "./ChannelIdentity.vue";
import { ArrowLeft, Plus, Search, Settings, Trash2, Video } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import RecordingFields from "@/components/dialogs/_components/RecordingFields.vue";
import { PLATFORMS } from "@/config/platforms";
import { useFavorites, type FavoriteChannel } from "@/composables/useFavorites";
import { useRecordingRules, ruleKey, type RecordingRule } from "@/composables/useRecordingRules";
import { useLiveStatus } from "@/composables/useLiveStatus";
import { useRecording } from "@/composables/useRecording";
import { sources } from "@/composables/useAutoRecording";

const { t } = useI18n();
const { favorites } = useFavorites();
const { rules, handled, outcomes, initiallyLive, latestBroadcast } = useRecordingRules();
const { getStatus } = useLiveStatus();
const { recordings, isDependenciesInstalled } = useRecording();
const query = ref("");
const filter = ref("all");
const picking = ref(false);
const editing = ref("");
const removing = ref("");
const search = ref<HTMLInputElement>();
const defaults: RecordingRule = {
  enabled: true,
  newOnly: false,
  quality: "",
  folder: "",
  minutes: 0,
  limit: 1,
};
const draft = ref({ ...defaults });
const mode = ref("unlimited");
const minutes = ref(60);
const channels = computed(() =>
  favorites.value
    .filter((f) => f.platform !== "custom")
    .map((f) => {
      const status = getStatus(f.channel, f.platform);
      const key = ruleKey(f);
      return {
        key,
        f,
        status,
        rule: rules.value[key],
        name: f.displayName || status?.displayName || f.channel,
      };
    })
);
const current = computed(() => channels.value.find((row) => row.key === editing.value));
const configured = computed(() => channels.value.filter((c) => !!c.rule));
const rows = computed(() => {
  const term = query.value.trim().toLowerCase();
  const matches = channels.value.filter(
    (c) =>
      (picking.value ? !c.rule : !!c.rule || !!term) &&
      (filter.value === "all" || c.f.platform === filter.value) &&
      [c.name, c.f.channel, c.f.platform].some((v) => v.toLowerCase().includes(term))
  );
  return matches.toSorted((a, b) => Number(!!b.rule) - Number(!!a.rule));
});
function navigate(pick: boolean) {
  picking.value = pick;
  if (!pick) query.value = "";
  if (!pick) filter.value = "all";
  removing.value = "";
  editing.value = "";
  nextTick(() => search.value?.focus());
}
function edit(f: FavoriteChannel) {
  const key = ruleKey(f);
  draft.value = { ...defaults, ...rules.value[key] };
  minutes.value = draft.value.minutes || 60;
  mode.value = draft.value.minutes ? "minutes" : "unlimited";
  editing.value = key;
  removing.value = "";
}
function save() {
  if (!current.value) return;
  rules.value[editing.value] = {
    ...draft.value,
    minutes: mode.value === "minutes" ? minutes.value : 0,
  };
  navigate(false);
}
function remove(key: string) {
  delete rules.value[key];
  removing.value = "";
}

watch([query, filter], () => (removing.value = ""));
function summary(row: (typeof channels.value)[number]) {
  const { rule, status, key, f } = row;
  if (!rule) return status?.isLive ? t("nativePlayer.live") : t("add.channelOffline");
  if (!rule.enabled) return t("recordings.disabled");
  const group = handled.value[key] ?? {};
  const active = Object.values(group)
    .map((id) => recordings.get(id))
    .filter((item) => !!item);
  if (active.some((a) => a.status === "reconnecting")) return t("settings.recording.reconnecting");
  const count = active.filter((a) => a.status === "recording" || a.status === "starting").length;
  if (count && f.platform === "youtube" && status?.isLive) {
    const queued = sources(f, status).filter(
      ({ id }) => !Object.hasOwn(group, id) && !initiallyLive.get(key)?.has(id)
    ).length;
    if (queued) return t("recordings.queued", { count, queued });
  }
  if (count)
    return f.platform === "youtube" && rule.limit > 1
      ? t("recordings.recordingCount", { count, limit: rule.limit })
      : t("recordings.recordingNow");
  if (active.length)
    return t(
      active.some((a) => a.status === "remuxing")
        ? "settings.recording.remuxing"
        : "settings.recording.stopping"
    );
  if (status?.isLive) {
    const reason = sources(f, status, latestBroadcast.value[key])
      .map(({ id }) => outcomes.value[group[id] ?? ""])
      .find(Boolean);
    if (reason === "diskFull" || reason === "captureFailed")
      return t("settings.recording." + reason);
    if (reason) return t("recordings." + reason);
  }
  return t("recordings.waiting");
}
function resumable(row: (typeof channels.value)[number]) {
  if (!row.rule?.enabled || !row.status?.isLive) return;
  const group = handled.value[row.key] ?? {};
  if (Object.values(group).some((id) => recordings.has(id))) return;
  return sources(row.f, row.status, latestBroadcast.value[row.key]).find(
    ({ id }) => !!outcomes.value[group[id] ?? ""]
  )?.id;
}
function resume(row: (typeof channels.value)[number]) {
  const id = resumable(row);
  if (id) delete handled.value[row.key]?.[id];
}
const action =
  "border-[#2a2d33] bg-[#1e2127] text-gray-200 hover:text-white hover:bg-[#2a2d33] text-xs";
const icon = "size-8 text-gray-400 hover:text-white hover:bg-[#2a2d33]";
</script>
<template>
  <section class="flex flex-col gap-3 min-h-0 flex-1" data-testid="automatic-recordings">
    <form
      v-if="current"
      :key="current.key"
      class="flex min-h-0 flex-1 flex-col gap-3"
      @submit.prevent="save"
    >
      <div class="flex gap-2 items-center">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          :class="icon"
          :aria-label="t('onboarding.back')"
          @click="editing = ''"
          ><ArrowLeft class="size-4"
        /></Button>
        <ChannelIdentity
          :platform="current.f.platform"
          :name="current.name"
          :avatar="current.status?.avatarUrl"
        />
      </div>
      <div class="grid sm:grid-cols-2 gap-x-3 gap-y-2 min-h-0 overflow-y-auto scrollbar-thin px-1">
        <RecordingFields
          v-model:new-only="draft.newOnly"
          v-model:quality="draft.quality"
          v-model:folder="draft.folder"
          v-model:minutes="minutes"
          v-model:mode="mode"
          v-model:limit="draft.limit"
          automatic
          :youtube="current.f.platform === 'youtube'"
        />
      </div>
      <footer class="mt-auto flex flex-wrap items-center gap-2 border-t border-[#2a2d33] pt-3">
        <label class="flex items-center gap-2 text-xs text-gray-300 mr-auto"
          ><Switch
            v-model:checked="draft.enabled"
            data-testid="auto-record-toggle"
            :aria-label="t('recordings.whenLive')"
          />{{ t("recordings.whenLive") }}</label
        >
        <Button
          type="button"
          variant="ghost"
          size="sm"
          class="text-xs text-gray-400 hover:text-white hover:bg-white/5"
          @click="navigate(false)"
          >{{ t("common.cancel") }}</Button
        >
        <Button variant="outline" type="submit" size="sm" :class="action" data-testid="auto-save">{{
          t("recordings.save")
        }}</Button>
      </footer>
    </form>
    <template v-else>
      <div class="flex items-center gap-2">
        <Button
          v-if="picking"
          variant="ghost"
          size="icon"
          :class="icon"
          :aria-label="t('onboarding.back')"
          @click="navigate(false)"
          ><ArrowLeft class="size-4"
        /></Button>
        <label
          class="flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-[#2a2d33] bg-[#1e2127] px-3 h-8 focus-within:border-gray-500"
        >
          <Search class="size-3.5 text-gray-400 shrink-0" aria-hidden="true" />
          <input
            ref="search"
            v-model="query"
            type="search"
            class="w-full min-w-0 text-xs outline-none placeholder:text-gray-400"
            :placeholder="t('recordings.searchChannel')"
            :aria-label="t('recordings.searchChannel')"
            data-testid="auto-search"
          />
        </label>
        <select
          v-model="filter"
          :aria-label="t('add.platform')"
          class="rounded-lg border border-[#2a2d33] bg-[#1e2127] h-8 px-2 text-xs text-gray-200 cursor-pointer"
        >
          <option value="all">{{ t("add.categoryAll") }}</option>
          <option
            v-for="platform in ['twitch', 'kick', 'youtube'] as const"
            :key="platform"
            :value="platform"
          >
            {{ PLATFORMS[platform].name }}
          </option>
        </select>
        <Button
          v-if="!picking"
          variant="outline"
          size="sm"
          :class="action"
          data-testid="auto-add"
          :disabled="!isDependenciesInstalled"
          @click="navigate(true)"
          ><Plus class="size-4" />{{ t("recordings.addChannel") }}</Button
        >
      </div>
      <div
        v-if="!picking && !query.trim() && !configured.length"
        class="flex-1 flex flex-col items-center justify-center text-center gap-2"
      >
        <Video class="size-6 text-gray-400 mb-1" aria-hidden="true" />
        <p class="text-sm font-medium">{{ t("recordings.noRules") }}</p>
        <p class="text-xs text-gray-400">{{ t("recordings.rulesHint") }}</p>
      </div>
      <div
        v-else
        :key="String(picking)"
        class="flex-1 min-h-0 overflow-y-auto scrollbar-thin divide-y divide-[#2a2d33]"
      >
        <p v-if="!rows.length" class="my-12 text-center text-sm text-gray-400">
          {{ t("recordings.noMatches") }}
        </p>
        <div v-for="row in rows" :key="row.key" class="flex items-center gap-2 py-2.5">
          <button
            class="flex items-center text-left min-w-0 flex-1 gap-2.5 cursor-pointer hover:text-gray-200 focus-visible:ring-1 rounded"
            :disabled="!row.rule && !isDependenciesInstalled"
            :data-testid="'auto-channel-' + row.f.platform + '-' + row.f.channel"
            @click="edit(row.f)"
          >
            <ChannelIdentity
              :platform="row.f.platform"
              :name="row.name"
              :avatar="row.status?.avatarUrl"
              :description="summary(row)"
            />
            <span
              v-if="!row.rule"
              class="grid size-8 place-items-center text-gray-300"
              :title="t('recordings.addChannel')"
              ><Plus class="size-4" /><span class="sr-only">{{
                t("recordings.addChannel")
              }}</span></span
            >
          </button>
          <template v-if="row.rule">
            <template v-if="removing === row.key">
              <Button
                size="sm"
                variant="ghost"
                class="text-xs text-gray-400 hover:bg-white/5 hover:text-white"
                @click="removing = ''"
                >{{ t("common.cancel") }}</Button
              >
              <Button
                size="sm"
                variant="outline"
                :class="action"
                data-testid="auto-confirm-remove"
                @click="remove(row.key)"
                >{{ t("recordings.removeRule") }}</Button
              >
            </template>
            <template v-else>
              <Button
                v-if="resumable(row)"
                :class="action"
                size="sm"
                variant="outline"
                @click="resume(row)"
                >{{ t("stream.actions.record") }}</Button
              >
              <Switch
                v-model:checked="row.rule.enabled"
                :aria-label="t('recordings.whenLive') + ' ' + row.name"
                data-testid="auto-enabled"
              />
              <Button
                variant="ghost"
                size="icon"
                :class="icon"
                :aria-label="t('common.settings') + ' ' + row.name"
                :title="t('common.settings')"
                @click="edit(row.f)"
                ><Settings class="size-4"
              /></Button>
              <Button
                variant="ghost"
                size="icon"
                :class="icon"
                data-testid="auto-remove"
                :title="t('recordings.removeRule')"
                :aria-label="t('recordings.removeRule') + ' ' + row.name"
                @click="removing = row.key"
                ><Trash2 class="size-4"
              /></Button>
            </template>
          </template>
        </div>
      </div>
    </template>
  </section>
</template>
