// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMessageScrollerCore, startsAtEnd, type MessageScrollerHost, type MessageScrollerView } from "../src/internal/message-scroller-core.ts";
import { stubAnimationFrames } from "./support/dom.ts";

interface Observer {
  callback: () => void;
  targets: Set<Element>;
}

const resizeObservers: Observer[] = [];
const mutationObservers: Observer[] = [];
let raf: ReturnType<typeof stubAnimationFrames>;

function observerStub(list: Observer[]) {
  return class {
    targets = new Set<Element>();
    callback: () => void;
    constructor(callback: () => void) {
      this.callback = callback;
      list.push(this);
    }

    disconnect() {
      this.targets.clear();
    }

    observe(target: Element) {
      this.targets.add(target);
    }
  };
}

function grow(observer = resizeObservers.at(-1)!) {
  if (observer.targets.size > 0) observer.callback();
  raf.tick();
}

function metricsOf(node: HTMLElement, start: { clientHeight?: number; scrollHeight?: number; scrollTop?: number } = {}) {
  const metrics = { clientHeight: start.clientHeight ?? 100, scrollHeight: start.scrollHeight ?? 500, scrollTop: start.scrollTop ?? 400 };
  const scrollTo = vi.fn(({ top }: ScrollToOptions) => {
    metrics.scrollTop = Math.min(Number(top), metrics.scrollHeight - metrics.clientHeight);
  });
  Object.defineProperties(node, {
    clientHeight: { configurable: true, get: () => metrics.clientHeight },
    scrollHeight: { configurable: true, get: () => metrics.scrollHeight },
    scrollTop: {
      configurable: true,
      get: () => metrics.scrollTop,
      set: (value: number) => {
        metrics.scrollTop = value;
      },
    },
    scrollTo: { configurable: true, value: scrollTo },
  });
  return Object.assign(metrics, { scrollTo });
}

function setup(options: Partial<Omit<MessageScrollerHost, "view">> & { metrics?: Parameters<typeof metricsOf>[1] } = {}) {
  const host: MessageScrollerHost = {
    afterRender: action => action(),
    defaultScrollPosition: () => "end",
    edgeThreshold: () => 8,
    manualScroll: () => false,
    previousItemPeek: () => 64,
    ...options,
    view: { atEnd: true, isScrollable: false, viewport: null },
  };
  host.view.atEnd = startsAtEnd(host);
  const core = createMessageScrollerCore(host);
  const viewportNode = document.createElement("div");
  const contentNode = document.createElement("div");
  viewportNode.append(contentNode);
  document.body.append(viewportNode);
  const metrics = metricsOf(viewportNode, options.metrics);
  const viewport = core.viewport();
  viewport.setElement(viewportNode);
  return { contentNode, core, metrics, view: host.view as MessageScrollerView, viewport, viewportNode };
}

function scrollBy(scroller: ReturnType<typeof setup>, top: number, input: "wheel" | "pointer" = "wheel") {
  if (input === "wheel") scroller.viewport.onWheel(new WheelEvent("wheel", { deltaY: top - scroller.metrics.scrollTop }));
  else scroller.viewport.onPointerdown();
  scroller.metrics.scrollTop = top;
  scroller.viewport.onScroll();
}

beforeEach(() => {
  resizeObservers.length = 0;
  mutationObservers.length = 0;
  raf = stubAnimationFrames();
  document.body.replaceChildren();
  vi.stubGlobal("ResizeObserver", observerStub(resizeObservers));
  vi.stubGlobal("MutationObserver", observerStub(mutationObservers));
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false })));
});

describe("message scroller core", () => {
  it("reads nothing from the DOM until it connects", () => {
    vi.stubGlobal("ResizeObserver", undefined);
    vi.stubGlobal("MutationObserver", undefined);
    const view = { atEnd: false, isScrollable: false, viewport: null };
    const core = createMessageScrollerCore({ afterRender: action => action(), defaultScrollPosition: () => "end", edgeThreshold: () => 8, manualScroll: () => false, previousItemPeek: () => 64, view });
    core.viewport();
    core.content({ items: () => [], jumpOnPrepend: () => false }).measure();
    core.item({ messageId: () => "one", scrollAnchor: () => true });
    expect(core.button({ behavior: () => "smooth" }).active()).toBe(false);
    expect(view).toEqual({ atEnd: false, isScrollable: false, viewport: null });
  });

  it("follows new content while the reader is at the end", () => {
    const scroller = setup();
    const content = scroller.core.content({ items: () => [], jumpOnPrepend: () => false });
    content.setElement(scroller.contentNode);
    const disconnect = scroller.viewport.connect();
    expect(resizeObservers[0]!.targets).toEqual(new Set([scroller.viewportNode, scroller.contentNode]));
    expect(mutationObservers[0]!.targets).toEqual(new Set([scroller.contentNode]));
    expect(scroller.metrics.scrollTo).toHaveBeenLastCalledWith({ behavior: "auto", top: 500 });

    scroller.metrics.scrollHeight = 700;
    grow();
    expect(scroller.metrics.scrollTo).toHaveBeenLastCalledWith({ behavior: "auto", top: 700 });
    expect(scroller.view).toMatchObject({ atEnd: true, isScrollable: true });

    scroller.metrics.scrollHeight = 800;
    grow(mutationObservers[0]);
    expect(scroller.metrics.scrollTop).toBe(700);
    disconnect();
  });

  it("coalesces rapid mutation and resize bursts into one layout follow per frame", () => {
    const scroller = setup();
    const content = scroller.core.content({ items: () => [], jumpOnPrepend: () => false });
    content.setElement(scroller.contentNode);
    const disconnect = scroller.viewport.connect();
    scroller.metrics.scrollTo.mockClear();

    for (let step = 1; step <= 10; step++) {
      scroller.metrics.scrollHeight = 500 + step * 50;
      mutationObservers[0]!.callback();
      resizeObservers[0]!.callback();
    }
    expect(scroller.metrics.scrollTo).not.toHaveBeenCalled();
    raf.tick();
    expect(scroller.metrics.scrollTo).toHaveBeenCalledTimes(1);
    expect(scroller.metrics.scrollTo).toHaveBeenLastCalledWith({ behavior: "auto", top: 1000 });
    disconnect();
  });

  it("does not follow once the reader has scrolled up, and shows the jump control", () => {
    const scroller = setup();
    const button = scroller.core.button({ behavior: () => "smooth" });
    scroller.viewport.connect();
    expect(button.active()).toBe(false);

    scrollBy(scroller, 200);
    scroller.metrics.scrollTo.mockClear();
    scroller.metrics.scrollHeight = 700;
    grow();
    expect(scroller.metrics.scrollTo).not.toHaveBeenCalled();
    expect(scroller.metrics.scrollTop).toBe(200);
    expect(scroller.view.atEnd).toBe(false);
    expect(button.active()).toBe(true);
  });

  it("jumps to the end from the control, moves focus to the viewport, and follows again", () => {
    const scroller = setup();
    const button = scroller.core.button({ behavior: () => "smooth" });
    const control = document.createElement("button");
    document.body.append(control);
    scroller.viewportNode.tabIndex = 0;
    scroller.viewport.connect();

    control.addEventListener("click", button.press);
    control.focus();
    control.click();
    expect(document.activeElement).toBe(control);

    scrollBy(scroller, 100);
    scroller.metrics.scrollTo.mockClear();
    control.click();
    expect(scroller.metrics.scrollTo).toHaveBeenCalledWith({ behavior: "smooth", top: 500 });
    expect(document.activeElement).toBe(scroller.viewportNode);
    expect(button.active()).toBe(false);

    scroller.metrics.scrollHeight = 900;
    grow();
    expect(scroller.metrics.scrollTop).toBe(800);
  });

  it("jumps without animation when reduced motion is requested", () => {
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true })));
    const scroller = setup();
    scroller.viewport.connect();
    scrollBy(scroller, 100);
    scroller.core.scrollToEnd();
    expect(scroller.metrics.scrollTo).toHaveBeenLastCalledWith({ behavior: "auto", top: 500 });
  });

  it("stops following for backward keys and a pointer scroll, not for a pointer press or forward keys at the end", () => {
    const scroller = setup();
    scroller.viewport.connect();
    const follows = () => {
      scroller.metrics.scrollTo.mockClear();
      scroller.metrics.scrollHeight += 100;
      grow();
      return scroller.metrics.scrollTo.mock.calls.length > 0;
    };

    scroller.viewport.onPointerdown();
    scroller.viewport.onPointerup();
    for (const key of ["ArrowDown", "End", "PageDown", " "]) scroller.viewport.onKeydown(new KeyboardEvent("keydown", { key }));
    scroller.viewport.onWheel(new WheelEvent("wheel", { deltaY: 20 }));
    expect(follows()).toBe(true);

    scroller.viewport.onKeydown(new KeyboardEvent("keydown", { key: "PageUp" }));
    scroller.metrics.scrollTop = 200;
    scroller.viewport.onScroll();
    expect(follows()).toBe(false);

    scroller.core.scrollToEnd({ behavior: "instant" });
    expect(follows()).toBe(true);
    scrollBy(scroller, 200, "pointer");
    expect(follows()).toBe(false);

    scroller.metrics.scrollTop = scroller.metrics.scrollHeight - scroller.metrics.clientHeight;
    scroller.viewport.onScroll();
    expect(follows()).toBe(true);
    scroller.viewport.onKeydown(new KeyboardEvent("keydown", { key: " ", shiftKey: true }));
    expect(follows()).toBe(false);
  });

  it("does not follow again while the reader moves up in small steps inside the edge threshold", () => {
    for (const input of ["pointer", "wheel"] as const) {
      const scroller = setup({ edgeThreshold: () => 32 });
      scroller.viewport.connect();
      const end = scroller.metrics.scrollTop;
      scrollBy(scroller, end - 5, input);
      scrollBy(scroller, end - 14, "wheel");
      expect(scroller.view.atEnd).toBe(true);
      scroller.metrics.scrollHeight += 100;
      grow();
      expect(scroller.metrics.scrollTo).toHaveBeenCalledTimes(1);
      expect(scroller.metrics.scrollTop).toBe(end - 14);

      scrollBy(scroller, scroller.metrics.scrollHeight - scroller.metrics.clientHeight - 5);
      scroller.metrics.scrollHeight += 100;
      grow();
      expect(scroller.metrics.scrollTo).toHaveBeenCalledTimes(2);
    }
  });

  it("holds a drag when content grows before the scroll event", () => {
    const scroller = setup();
    scroller.viewport.connect();
    scroller.viewport.onPointerdown();
    scroller.metrics.scrollTop -= 5;
    scroller.metrics.scrollHeight += 100;
    grow();
    expect(scroller.metrics.scrollTop).toBe(395);
  });

  it.each(["wheel", "keyboard"])("ignores a late automatic scroll event after upward %s input", (input) => {
    const scroller = setup();
    scroller.viewport.connect();
    if (input === "wheel") scroller.viewport.onWheel(new WheelEvent("wheel", { deltaY: -5 }));
    else scroller.viewport.onKeydown(new KeyboardEvent("keydown", { key: "ArrowUp" }));
    scroller.viewport.onScroll();
    scroller.metrics.scrollTop -= 5;
    scroller.viewport.onScroll();
    scroller.metrics.scrollHeight += 100;
    grow();
    expect(scroller.metrics.scrollTop).toBe(395);
  });

  it("keeps a pointer drag active across an automatic scroll before the first upward step", () => {
    const scroller = setup();
    scroller.viewport.connect();
    scroller.viewport.onPointerdown();
    scroller.metrics.scrollHeight += 100;
    grow();
    scroller.viewport.onScroll();
    scroller.metrics.scrollTop -= 5;
    scroller.viewport.onScroll();
    scroller.viewport.onPointerup();
    scroller.metrics.scrollHeight += 100;
    grow();
    expect(scroller.metrics.scrollTop).toBe(495);
  });

  it("follows growth during a stationary press when the automatic scroll event is late", () => {
    const scroller = setup();
    scroller.viewport.connect();
    scroller.viewport.onPointerdown();
    scroller.metrics.scrollHeight += 100;
    grow();
    scroller.metrics.scrollHeight += 100;
    scroller.viewport.onScroll();
    grow();
    expect(scroller.metrics.scrollTop).toBe(600);
  });

  it.each(["scroll", "pointerup", "touchend"])("holds the last upward step when %s arrives first", (first) => {
    const scroller = setup();
    scroller.viewport.connect();
    scroller.viewport.onPointerdown();
    for (const top of [395, 398]) {
      scroller.metrics.scrollTop = top;
      scroller.viewport.onScroll();
    }
    scroller.metrics.scrollTop = 390;
    if (first === "scroll") scroller.viewport.onScroll();
    if (first === "touchend") scroller.viewportNode.dispatchEvent(new Event("touchend"));
    else scroller.viewport.onPointerup();
    if (first !== "scroll") scroller.viewport.onScroll();
    scroller.metrics.scrollHeight += 100;
    grow();
    expect(scroller.metrics.scrollTop).toBe(390);
  });

  it("continues following after a native touch pan ends and the transcript shrinks", () => {
    const scroller = setup();
    scroller.viewport.connect();
    scroller.viewport.onPointerdown();
    scroller.viewportNode.dispatchEvent(new Event("pointercancel"));
    scroller.metrics.scrollTop = 395;
    scroller.viewport.onScroll();
    scroller.viewportNode.dispatchEvent(new Event("touchend"));
    scroller.metrics.scrollTop = 400;
    scroller.viewport.onScroll();
    scroller.metrics.scrollHeight -= 100;
    scroller.metrics.scrollTop = 300;
    scroller.viewport.onScroll();
    scroller.metrics.scrollHeight += 100;
    grow();
    expect(scroller.metrics.scrollTop).toBe(400);
  });

  it.each([493, 495])("holds the reader at %i when the prepend scroll event arrives", (top) => {
    const scroller = setup();
    scroller.viewport.connect();
    let ids = ["first"];
    const content = scroller.core.content({ items: () => ids, jumpOnPrepend: () => false });
    content.connect();
    scroller.viewport.onPointerdown();
    scroller.metrics.scrollTop = 395;
    content.measure();
    ids = ["older", ...ids];
    scroller.metrics.scrollHeight += 100;
    content.rendered();
    expect(scroller.metrics.scrollTop).toBe(495);
    if (top === 495) scroller.viewport.onScroll();
    else scrollBy(scroller, top);
    scroller.metrics.scrollHeight += 50;
    grow();
    expect(scroller.metrics.scrollTop).toBe(top);
  });

  it.each(["wheel", "pointer"] as const)("holds a fractional upward %s step when the scroll range stays the same", (input) => {
    const scroller = setup();
    scroller.viewport.connect();
    scrollBy(scroller, 399.5, input);
    scroller.metrics.scrollHeight += 50;
    grow();
    expect(scroller.metrics.scrollTop).toBe(399.5);
  });

  it.each(["wheel", "pointer"] as const)("holds a fractional %s step after the end moves to the reader", (input) => {
    const scroller = setup();
    scroller.viewport.connect();
    scrollBy(scroller, 395, input);
    scroller.metrics.scrollHeight -= 5;
    grow();
    scrollBy(scroller, 394.5, input);
    scroller.metrics.scrollHeight += 50;
    grow();
    expect(scroller.metrics.scrollTop).toBe(394.5);
  });

  it("resumes following when the transcript shrinks and clamps the reader to the end", () => {
    const scroller = setup();
    scroller.viewport.connect();
    scrollBy(scroller, 350);
    scroller.metrics.scrollHeight = 400;
    scroller.metrics.scrollTop = 299.6;
    grow();
    scroller.viewport.onScroll();
    scroller.metrics.scrollHeight += 50;
    grow();
    expect(scroller.metrics.scrollTop).toBe(350);
  });

  it("holds an upward step before the automatic scroll event arrives", () => {
    const scroller = setup();
    scroller.viewport.connect();
    scroller.metrics.scrollHeight += 100;
    grow();
    expect(scroller.metrics.scrollTop).toBe(500);
    scrollBy(scroller, 495, "pointer");
    scroller.metrics.scrollHeight += 100;
    grow();
    expect(scroller.metrics.scrollTop).toBe(495);
  });

  it("never follows with manualScroll or a start position", () => {
    for (const options of [{ manualScroll: () => true }, { defaultScrollPosition: () => "start" as const }]) {
      const scroller = setup({ ...options, metrics: { scrollTop: 0 } });
      scroller.viewport.connect();
      scroller.metrics.scrollHeight = 700;
      grow();
      expect(scroller.metrics.scrollTo).not.toHaveBeenCalled();
    }
    expect(startsAtEnd({ defaultScrollPosition: () => "start" })).toBe(false);
  });

  it("uses the newest edge threshold", () => {
    let threshold = 8;
    const scroller = setup({ edgeThreshold: () => threshold });
    scroller.viewport.connect();
    scrollBy(scroller, 380);
    expect(scroller.view.atEnd).toBe(false);
    threshold = 24;
    scroller.core.refresh();
    expect(scroller.view.atEnd).toBe(true);
  });

  it("connects, cleans up, and connects again", () => {
    const scroller = setup();
    const content = scroller.core.content({ items: () => [], jumpOnPrepend: () => false });
    content.setElement(scroller.contentNode);
    const first = scroller.viewport.connect();
    first();
    expect(resizeObservers[0]!.targets.size).toBe(0);
    expect(mutationObservers[0]!.targets.size).toBe(0);
    scroller.metrics.scrollTo.mockClear();
    scroller.metrics.scrollHeight = 600;
    grow(resizeObservers[0]);
    expect(scroller.metrics.scrollTo).not.toHaveBeenCalled();

    const second = scroller.viewport.connect();
    expect(resizeObservers).toHaveLength(2);
    expect(resizeObservers[1]!.targets).toEqual(new Set([scroller.viewportNode, scroller.contentNode]));
    scroller.metrics.scrollHeight = 700;
    grow();
    expect(scroller.metrics.scrollTop).toBe(600);
    second();
    expect(resizeObservers[1]!.targets.size).toBe(0);
  });

  it("observes a content element that is set after it connected", () => {
    const scroller = setup();
    scroller.viewport.connect();
    expect(resizeObservers[0]!.targets).toEqual(new Set([scroller.viewportNode]));
    scroller.core.content({ items: () => [], jumpOnPrepend: () => false }).setElement(scroller.contentNode);
    scroller.viewport.observe();
    expect(resizeObservers[0]!.targets).toEqual(new Set([scroller.viewportNode, scroller.contentNode]));
  });

  it("does nothing on connect without a viewport element", () => {
    const scroller = setup();
    scroller.viewport.setElement(null);
    scroller.viewport.connect()();
    expect(resizeObservers).toHaveLength(0);
  });

  it("keeps the reader's place when older messages are added, unless jumpOnPrepend is set", () => {
    let ids = ["two"];
    let jump = false;
    const scroller = setup({ manualScroll: () => true, metrics: { scrollTop: 200 } });
    const content = scroller.core.content({ items: () => ids, jumpOnPrepend: () => jump });
    content.setElement(scroller.contentNode);
    content.connect();
    const render = (next: string[], height: number) => {
      content.measure();
      ids = next;
      scroller.metrics.scrollHeight = height;
      content.rendered();
    };

    render(["one", "two"], 700);
    expect(scroller.metrics.scrollTop).toBe(400);

    render(["new"], 900);
    expect(scroller.metrics.scrollTop).toBe(400);

    jump = true;
    render(["older", "new"], 1100);
    expect(scroller.metrics.scrollTop).toBe(400);
  });

  it("counts only growth above the reader when history and a streamed answer arrive together", () => {
    const scroller = setup({ manualScroll: () => true, metrics: { scrollTop: 200 } });
    scroller.viewport.connect();
    let ids = ["first", "answer"];
    const content = scroller.core.content({ items: () => ids, jumpOnPrepend: () => false });
    const first = document.createElement("div");
    let above = 0;
    first.getBoundingClientRect = () => new DOMRect(0, above - scroller.metrics.scrollTop, 100, 50);
    scroller.core.item({ messageId: () => "first", scrollAnchor: () => false }).setElement(first);
    content.connect();
    content.measure();
    ids = ["older", ...ids];
    above = 100;
    scroller.metrics.scrollHeight += 170;
    content.rendered();
    expect(scroller.metrics.scrollTop).toBe(300);
    above += 80;
    scroller.metrics.scrollHeight += 120;
    grow();
    expect(scroller.metrics.scrollTop).toBe(380);
  });

  it("anchors a message below the peek of the one before it, and scrolls to a message by id", () => {
    const scroller = setup({ previousItemPeek: () => 40 });
    scroller.viewport.connect();
    const node = document.createElement("div");
    node.getBoundingClientRect = () => new DOMRect(0, 350, 100, 50);
    scroller.viewportNode.getBoundingClientRect = () => new DOMRect(0, 10, 100, 100);
    const scrollIntoView = vi.fn();
    node.scrollIntoView = scrollIntoView;
    const item = scroller.core.item({ messageId: () => "user", scrollAnchor: () => true });
    item.setElement(node);
    scroller.metrics.scrollTop = 100;
    const first = item.connect();
    expect(scroller.metrics.scrollTop).toBe(400);

    scroller.metrics.scrollTo.mockClear();
    scroller.metrics.scrollHeight = 900;
    grow();
    expect(scroller.metrics.scrollTo).not.toHaveBeenCalled();

    scroller.core.scrollToMessage("user", { behavior: "instant" });
    expect(scrollIntoView).toHaveBeenLastCalledWith({ behavior: "auto", block: "start" });
    first();
    scrollIntoView.mockClear();
    scroller.core.scrollToMessage("user");
    expect(scrollIntoView).not.toHaveBeenCalled();

    const second = item.connect();
    scroller.core.scrollToMessage("user", { block: "end" });
    expect(scrollIntoView).toHaveBeenLastCalledWith({ behavior: "smooth", block: "end" });
    scroller.metrics.scrollHeight = 1000;
    grow();
    expect(scroller.metrics.scrollTo).toHaveBeenLastCalledWith({ behavior: "auto", top: 1000 });
    second();
  });

  it("keeps an anchored message in place when the content ends before it can reach the top", () => {
    const scroller = setup({ previousItemPeek: () => 40, metrics: { scrollTop: 100 } });
    scroller.viewport.connect();
    const node = document.createElement("div");
    node.getBoundingClientRect = () => new DOMRect(0, 450 - scroller.metrics.scrollTop, 100, 50);
    scroller.viewportNode.getBoundingClientRect = () => new DOMRect(0, 10, 100, 100);
    const item = scroller.core.item({ messageId: () => "user", scrollAnchor: () => true });
    item.setElement(node);
    item.connect();
    expect(scroller.metrics.scrollTop).toBe(400);

    scroller.viewport.onScroll();
    expect(scroller.view.atEnd).toBe(true);
    scroller.metrics.scrollTo.mockClear();
    scroller.metrics.scrollHeight = 900;
    grow();
    expect(scroller.metrics.scrollTo).not.toHaveBeenCalled();
    expect(scroller.metrics.scrollTop).toBe(400);

    scrollBy(scroller, 800);
    scroller.metrics.scrollHeight = 1000;
    grow();
    expect(scroller.metrics.scrollTo).toHaveBeenLastCalledWith({ behavior: "auto", top: 1000 });
  });
});
