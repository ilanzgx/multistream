import { ref, computed } from "vue";
import { createSharedComposable, useEventListener } from "@vueuse/core";
import { useStreams, type Stream } from "./useStreams";
import { useFocusedStream } from "./useFocusedStream";
import { useTabs } from "./useTabs";

export const NEW_TAB_DROP_TARGET = "__new_tab__";

const _useDragAndDrop = () => {
  const draggingId = ref<string | null>(null);
  const overId = ref<string | null>(null);
  const overTabId = ref<string | null>(null);

  const { streams } = useStreams();
  const { focusedStreamId } = useFocusedStream();
  const { moveStreamToTab, moveStreamToNewTab } = useTabs();

  const isDragging = computed(() => draggingId.value !== null);

  const swapStreams = (targetId: string) => {
    if (draggingId.value === null || draggingId.value === targetId) return;

    const fromIndex = streams.value.findIndex((s) => s.id === draggingId.value);
    const toIndex = streams.value.findIndex((s) => s.id === targetId);

    if (fromIndex === -1 || toIndex === -1) return;

    const draggedStream = streams.value[fromIndex] as Stream;
    const targetStream = streams.value[toIndex] as Stream;

    const next = [...streams.value];
    next[fromIndex] = targetStream;
    next[toIndex] = draggedStream;
    streams.value = next;

    if (focusedStreamId.value === draggedStream.id) {
      focusedStreamId.value = targetStream.id;
    } else if (focusedStreamId.value === targetStream.id) {
      focusedStreamId.value = draggedStream.id;
    }
  };

  const resetDrag = () => {
    draggingId.value = null;
    overId.value = null;
    overTabId.value = null;
  };

  const onMouseDown = (id: string) => {
    draggingId.value = id;
  };

  const onMouseEnter = (id: string) => {
    if (draggingId.value === null) return;
    overId.value = id;
  };

  const onMouseLeave = () => {
    if (draggingId.value === null) return;
    overId.value = null;
  };

  const onMouseUp = (targetId: string) => {
    if (draggingId.value !== null && overId.value !== null) {
      swapStreams(targetId);
    }
    resetDrag();
  };

  const onTabMouseEnter = (targetTabId: string) => {
    if (draggingId.value === null) return;
    overTabId.value = targetTabId;
  };

  const onTabMouseLeave = () => {
    if (draggingId.value === null) return;
    overTabId.value = null;
  };

  const onTabMouseUp = (targetTabId: string) => {
    if (draggingId.value !== null) {
      if (targetTabId === NEW_TAB_DROP_TARGET) {
        moveStreamToNewTab(draggingId.value);
      } else {
        moveStreamToTab(draggingId.value, targetTabId);
      }
    }
    resetDrag();
  };

  const onGlobalMouseUp = () => {
    resetDrag();
  };

  if (typeof window !== "undefined") {
    useEventListener(window, "blur", resetDrag);
  }

  return {
    draggingId,
    overId,
    overTabId,
    isDragging,
    onMouseDown,
    onMouseEnter,
    onMouseLeave,
    onMouseUp,
    onTabMouseEnter,
    onTabMouseLeave,
    onTabMouseUp,
    onGlobalMouseUp,
  };
};

export const useDragAndDrop = createSharedComposable(_useDragAndDrop);
