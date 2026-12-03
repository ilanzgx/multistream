import { computed } from "vue";
import { createSharedComposable } from "@vueuse/core";
import { useTabs } from "./useTabs";

const _useFocusedStream = () => {
  const { activeTab, setActiveTabFocusedStreamId } = useTabs();

  const focusedStreamId = computed<string | null>({
    get: () => activeTab.value.focusedStreamId,
    set: (next) => setActiveTabFocusedStreamId(next),
  });

  const toggleFocus = (id: string) => {
    focusedStreamId.value = focusedStreamId.value === id ? null : id;
  };

  const isFocused = (id: string) => focusedStreamId.value === id;

  const clearFocus = () => {
    focusedStreamId.value = null;
  };

  return {
    focusedStreamId,
    toggleFocus,
    isFocused,
    clearFocus,
  };
};

export const useFocusedStream = createSharedComposable(_useFocusedStream);
