import { effectScope, type EffectScope } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTabs } from "../useTabs";
import { useTabReorder } from "../useTabReorder";

class TabElement extends EventTarget {
  setPointerCapture = vi.fn();
  readonly left: number;
  readonly width: number;
  constructor(left: number, width: number) {
    super();
    this.left = left;
    this.width = width;
  }
  getBoundingClientRect() {
    return { left: this.left, width: this.width, right: this.left + this.width };
  }
  get parentElement() {
    return bar;
  }
}

const elements = [new TabElement(0, 80), new TabElement(82, 160), new TabElement(244, 100)];
let scrollPosition = 0;
const bar = {
  get scrollLeft() {
    return scrollPosition;
  },
  set scrollLeft(value: number) {
    scrollPosition = Math.max(0, Math.min(100, value));
  },
  querySelectorAll: () => elements,
  getBoundingClientRect: () => ({ left: 0, right: 200 }),
};

const pointer = (type: string, clientX: number, index = 0) =>
  ({
    type,
    clientX,
    currentTarget: elements[index] ?? null,
    pointerId: 1,
    isPrimary: true,
    button: 0,
  }) as unknown as PointerEvent;

describe("horizontal tab reordering", () => {
  let scope: EffectScope;
  let drag: ReturnType<typeof useTabReorder>;
  let state: ReturnType<typeof useTabs>;
  const frames = new Map<number, FrameRequestCallback>();

  function advanceFrame() {
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach((callback) => callback(16));
  }

  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("HTMLElement", TabElement);
    frames.clear();
    let frameId = 0;
    vi.stubGlobal(
      "cancelAnimationFrame",
      vi.fn((id: number) => frames.delete(id))
    );
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frames.set(++frameId, callback);
      return frameId;
    });
    bar.scrollLeft = 0;
    scope = effectScope();
    scope.run(() => {
      state = useTabs();
      state.createTab();
      state.createTab({ switchTo: false });
      drag = useTabReorder(state.tabs, state.reorderTabs);
    });
  });

  afterEach(() => {
    scope.stop();
    vi.unstubAllGlobals();
  });

  it("previews unequal widths and only commits on release without activating the dragged tab", () => {
    // Arrange
    const original = state.tabs.value;
    drag.start(pointer("pointerdown", 40), 0);

    // Act
    drag.move(pointer("pointermove", 123));
    const shift = drag.style(1);
    drag.move(pointer("pointermove", 320));
    const beforeDrop = state.tabs.value;
    drag.end(pointer("pointerup", 320));

    // Assert
    expect(shift?.transform).toBe("translateX(-82px)");
    expect(beforeDrop).toBe(original);
    expect(state.tabs.value).toEqual([original[1], original[2], original[0]]);
    expect(state.activeTab.value).toBe(original[1]);
    expect(drag.allowClick({ detail: 1 } as MouseEvent)).toBe(false);
  });

  it("accounts for accumulated scrolling and cancels the next frame on release", () => {
    // Arrange
    bar.scrollLeft = 60;
    drag.start(pointer("pointerdown", 150, 1), 1);

    // Act
    drag.move(pointer("pointermove", 190));
    advanceFrame();
    advanceFrame();
    const offset = drag.preview.value?.offset;
    drag.end(pointer("pointerup", 190));
    advanceFrame();

    // Assert
    expect(offset).toBe(64);
    expect(bar.scrollLeft).toBe(84);
    expect(frames.size).toBe(0);
  });

  it("moves left and stops scrolling after release", () => {
    // Arrange
    bar.scrollLeft = 30;
    const last = state.tabs.value[2];
    drag.start(pointer("pointerdown", 260, 2), 2);

    // Act
    drag.move(pointer("pointermove", 10));
    drag.end(pointer("pointerup", 10));

    // Assert
    expect(state.tabs.value[0]).toBe(last);
    expect(bar.scrollLeft).toBe(22);
    expect(cancelAnimationFrame).toHaveBeenCalledWith(1);
  });

  it.each(["pointercancel", "lostpointercapture"])("discards the preview on %s", (type) => {
    // Arrange
    const original = state.tabs.value;
    drag.start(pointer("pointerdown", 40), 0);
    drag.move(pointer("pointermove", 300));

    // Act
    drag.end(pointer(type, 300));
    drag.end(pointer("pointerup", 300));

    // Assert
    expect(state.tabs.value).toBe(original);
    expect(drag.preview.value).toBeUndefined();
  });

  it("keeps ordinary clicks with slight movement", () => {
    // Arrange
    drag.start(pointer("pointerdown", 40), 0);

    // Act
    drag.move(pointer("pointermove", 43));
    drag.end(pointer("pointerup", 43));

    // Assert
    expect(drag.allowClick({ detail: 1 } as MouseEvent)).toBe(true);
  });
});
