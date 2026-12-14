<script setup lang="ts">
import { ref, watch, onBeforeUnmount } from "vue";
import { PopoverContent, PopoverPortal, PopoverRoot, PopoverTrigger } from "reka-ui";
import { Search, Pin, Loader2, X } from "@lucide/vue";
import {
  searchCategoriesAcrossPlatforms,
  type CategorySearchResult,
} from "@/lib/liveStatus/categories";
import { searchTwitchCategories } from "@/lib/liveStatus/twitchClient";
import { searchKickCategories } from "@/lib/liveStatus/kickClient";

const props = defineProps<{
  pinnedCategories: readonly string[];
  isPinned: (category: string) => boolean;
}>();

const emit = defineEmits<{
  select: [category: string];
  togglePin: [category: string];
}>();

const open = ref(false);
const query = ref("");
const results = ref<CategorySearchResult[]>([]);
const isSearching = ref(false);

let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let searchVersion = 0;

watch(query, (value) => {
  if (debounceTimer) clearTimeout(debounceTimer);
  const version = ++searchVersion;
  const clean = value.trim();
  if (!clean) {
    results.value = [];
    isSearching.value = false;
    return;
  }

  isSearching.value = true;
  debounceTimer = setTimeout(async () => {
    try {
      const found = await searchCategoriesAcrossPlatforms(
        clean,
        searchTwitchCategories,
        searchKickCategories
      );
      if (version === searchVersion) {
        results.value = found;
      }
    } finally {
      if (version === searchVersion) {
        isSearching.value = false;
      }
    }
  }, 300);
});

watch(open, (isOpen) => {
  if (!isOpen) {
    query.value = "";
    results.value = [];
    isSearching.value = false;
  }
});

onBeforeUnmount(() => {
  if (debounceTimer) clearTimeout(debounceTimer);
  searchVersion++;
});

const handleSelect = (category: string) => {
  emit("select", category);
  open.value = false;
};
</script>

<template>
  <PopoverRoot v-model:open="open">
    <PopoverTrigger as-child>
      <button
        type="button"
        class="flex-none inline-flex items-center justify-center px-2.5 py-1 rounded-full text-xs border transition-colors duration-150 cursor-pointer text-gray-400 border-[#2a2d33] bg-[#14161a] hover:text-white hover:border-[#3a3f4b]"
        :title="$t('add.searchCategoryPlaceholder')"
        :aria-label="$t('add.searchCategoryPlaceholder')"
        data-testid="category-search-trigger"
      >
        <Search class="size-3.5" />
      </button>
    </PopoverTrigger>

    <PopoverPortal>
      <PopoverContent
        side="bottom"
        align="start"
        :side-offset="6"
        class="z-50 w-64 rounded-xl bg-[#14161a] border border-[#2a2d33] shadow-xl shadow-black/60 p-2 text-xs text-gray-200 outline-none"
      >
        <div
          class="flex items-center gap-1.5 px-2 py-1.5 rounded-lg bg-[#0f1115] border border-[#2a2d33] focus-within:border-[#3a3f4b]"
        >
          <Search aria-hidden="true" class="size-3.5 text-gray-500 shrink-0" />
          <input
            v-model="query"
            type="text"
            class="w-full bg-transparent text-xs text-white placeholder:text-gray-500 outline-none"
            :placeholder="$t('add.searchCategoryPlaceholder')"
            :aria-label="$t('add.searchCategoryPlaceholder')"
            autofocus
            data-testid="category-search-input"
          />
          <Loader2
            v-if="isSearching"
            aria-hidden="true"
            class="size-3.5 text-gray-400 animate-spin shrink-0"
          />
          <button
            v-else-if="query"
            type="button"
            class="inline-flex items-center justify-center min-w-6 min-h-6 -mr-1 text-gray-500 hover:text-gray-300 cursor-pointer"
            :title="$t('chat.transcript.clear')"
            :aria-label="$t('chat.transcript.clear')"
            @click="query = ''"
          >
            <X aria-hidden="true" class="size-3" />
          </button>
        </div>

        <div class="mt-1.5 max-h-56 overflow-y-auto flex flex-col gap-0.5">
          <template v-if="query.trim()">
            <div
              v-for="item in results"
              :key="item.slug || item.name"
              class="flex items-center justify-between gap-1 rounded-lg hover:bg-white/5 transition-colors"
            >
              <button
                type="button"
                class="flex-1 min-w-0 text-left px-2 py-1.5 truncate text-gray-200 hover:text-white cursor-pointer"
                @click="handleSelect(item.name)"
              >
                {{ item.name }}
              </button>
              <button
                type="button"
                class="p-1.5 rounded-md transition-colors cursor-pointer shrink-0"
                :class="
                  props.isPinned(item.name) ? 'text-white' : 'text-gray-500 hover:text-gray-300'
                "
                :title="props.isPinned(item.name) ? $t('add.unpinCategory') : $t('add.pinCategory')"
                :aria-label="
                  props.isPinned(item.name) ? $t('add.unpinCategory') : $t('add.pinCategory')
                "
                @click.stop="emit('togglePin', item.name)"
              >
                <Pin class="size-3" :class="{ 'fill-current': props.isPinned(item.name) }" />
              </button>
            </div>
            <p
              v-if="!isSearching && results.length === 0"
              class="px-2 py-3 text-center text-gray-500"
            >
              {{ $t("add.searchCategoryEmpty") }}
            </p>
          </template>

          <template v-else-if="props.pinnedCategories.length > 0">
            <div
              v-for="category in props.pinnedCategories"
              :key="category"
              class="flex items-center justify-between gap-1 rounded-lg hover:bg-white/5 transition-colors"
            >
              <button
                type="button"
                class="flex-1 min-w-0 text-left px-2 py-1.5 truncate text-gray-200 hover:text-white cursor-pointer"
                @click="handleSelect(category)"
              >
                {{ category }}
              </button>
              <button
                type="button"
                class="p-1.5 rounded-md text-gray-400 hover:text-white cursor-pointer shrink-0"
                :title="$t('add.unpinCategory')"
                :aria-label="$t('add.unpinCategory')"
                @click.stop="emit('togglePin', category)"
              >
                <Pin class="size-3 fill-current" />
              </button>
            </div>
          </template>

          <p v-else class="px-2 py-3 text-center text-gray-500">
            {{ $t("add.searchCategoryHint") }}
          </p>
        </div>
      </PopoverContent>
    </PopoverPortal>
  </PopoverRoot>
</template>
