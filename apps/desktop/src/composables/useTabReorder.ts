import { onScopeDispose, shallowRef, watch, type Ref } from "vue";
import { useEventListener } from "@vueuse/core";
import type { StreamTab } from "./useTabs";

const DRAG_THRESHOLD_PX = 5;
const SCROLL_ZONE_PX = 24;
const SCROLL_STEP_PX = 8;

interface DragPreview {
  from: number;
  to: number;
  offset: number;
  step: number;
}

function scrollAtEdge(bar: HTMLElement, bounds: DOMRect, x: number): boolean {
  const previous = bar.scrollLeft;
  if (x < bounds.left + SCROLL_ZONE_PX) bar.scrollLeft -= SCROLL_STEP_PX;
  else if (x > bounds.right - SCROLL_ZONE_PX) bar.scrollLeft += SCROLL_STEP_PX;
  return bar.scrollLeft !== previous;
}

function measureTabs(bar: HTMLElement, from: number) {
  const rects = Array.from(bar.querySelectorAll('[role="tab"]'), (tab) =>
    tab.getBoundingClientRect()
  );
  const [first, second] = rects;
  const source = rects[from];
  const last = rects.at(-1);
  if (!source || !first || !second || !last) return;

  const gap = second.left - first.right;
  const minOffset = first.left - source.left;
  const maxOffset = last.right - source.right;
  const neighborCenters = rects
    .filter((_, index) => index !== from)
    .map((rect) => rect.left + rect.width / 2);

  return (delta: number): DragPreview => {
    const offset = Math.max(minOffset, Math.min(maxOffset, delta));
    const leadingEdge = (offset < 0 ? source.left : source.right) + offset;
    const to = neighborCenters.filter((center) => center < leadingEdge).length;
    return { from, to, offset, step: source.width + gap };
  };
}

export function useTabReorder(
  tabs: Ref<StreamTab[]>,
  reorderTabs: (from: number, to: number) => void
) {
  const preview = shallowRef<DragPreview>();
  let gesture: { pointerId: number; move: (x: number) => void } | undefined;
  let frame = 0;
  let suppressClick = false;

  const cancel = () => {
    cancelAnimationFrame(frame);
    gesture = undefined;
    preview.value = undefined;
  };

  const start = (event: PointerEvent, from: number) => {
    if (event.button !== 0 || !event.isPrimary) return;
    suppressClick = false;
    const tab = event.currentTarget;
    if (!(tab instanceof HTMLElement) || tabs.value.length < 2) return;
    const bar = tab.parentElement;
    if (!bar) return;

    const getPreview = measureTabs(bar, from);
    if (!getPreview) return;
    const bounds = bar.getBoundingClientRect();
    const startScroll = bar.scrollLeft;
    const startX = event.clientX;
    try {
      tab.setPointerCapture(event.pointerId);
    } catch {
      // Ignore WebView2 pointer capture desync so the drag gesture still proceeds.
    }

    const updatePreview = (x: number) => {
      if (!preview.value && Math.abs(x - startX) < DRAG_THRESHOLD_PX) return;
      suppressClick = true;
      cancelAnimationFrame(frame);
      if (scrollAtEdge(bar, bounds, x)) {
        frame = requestAnimationFrame(() => updatePreview(x));
      }

      const pointerDelta = x - startX;
      const scrollDelta = bar.scrollLeft - startScroll;
      preview.value = getPreview(pointerDelta + scrollDelta);
    };
    gesture = { pointerId: event.pointerId, move: updatePreview };
  };

  const move = (event: PointerEvent) => {
    if (gesture?.pointerId === event.pointerId) gesture.move(event.clientX);
  };

  const end = (event: PointerEvent) => {
    if (gesture?.pointerId !== event.pointerId) return;
    const drop = preview.value;
    cancel();
    if (event.type === "pointerup" && drop && drop.from !== drop.to)
      reorderTabs(drop.from, drop.to);
  };

  const style = (index: number) => {
    if (!preview.value) return;
    const { from, to, offset, step } = preview.value;
    if (index === from) return { transform: `translateX(${offset}px)`, transition: "none" };
    let shift = 0;
    if (index > from && index <= to) shift = -step;
    if (index < from && index >= to) shift = step;
    return { transform: `translateX(${shift}px)`, transition: "transform 130ms ease-out" };
  };

  const allowClick = (event: MouseEvent) => !suppressClick || event.detail === 0;
  onScopeDispose(cancel);
  useEventListener(window, "blur", cancel);
  useEventListener(window, "keydown", (event) => {
    if (event.key === "Escape") cancel();
  });
  watch(() => tabs.value.map((tab) => tab.id).join(), cancel);

  return { preview, start, move, end, style, allowClick };
}
