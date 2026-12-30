// @vitest-environment happy-dom

import { mount } from "@vue/test-utils";
import { type DefineComponent, defineComponent, h, ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Chat as ChatSFC } from "../src/components/chat.ts";
import type { ChatProps, MessageScrollerItemProps } from "../registry/chat/types.ts";
import {
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScroller,
  MessageScrollerViewport,
} from "../src/headless.ts";
import { stubAnimationFrames } from "./support/dom.ts";

const Chat = ChatSFC as DefineComponent<ChatProps>;

class ResizeObserverStub implements ResizeObserver {
  callback: ResizeObserverCallback;
  targets = new Set<Element>();

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    resizeObservers.push(this);
  }

  disconnect() {
    this.targets.clear();
  }

  observe(target: Element) {
    this.targets.add(target);
  }

  unobserve(target: Element) {
    this.targets.delete(target);
  }
}

class MutationObserverStub {
  constructor(_callback: MutationCallback) {}
  disconnect() {}
  observe() {}
}

const resizeObservers: ResizeObserverStub[] = [];
let raf: ReturnType<typeof stubAnimationFrames>;

function triggerResize(index = 0) {
  resizeObservers[index]!.callback([], resizeObservers[index]!);
  raf.tick();
}

function mockViewport(
  viewport: { element: Element },
  options: {
    clientHeight?: number;
    scrollHeight?: number | (() => number);
    scrollTop?: number;
    syncScrollTo?: boolean;
  } = {},
) {
  let scrollHeight = typeof options.scrollHeight === "number" ? options.scrollHeight : 500;
  let scrollTop = options.scrollTop ?? 400;
  const scrollTo = vi.fn();
  if (options.syncScrollTo) {
    scrollTo.mockImplementation(({ top }: ScrollToOptions) => {
      if (Number.isFinite(top)) scrollTop = Number(top);
    });
  }
  Object.defineProperties(viewport.element, {
    clientHeight: { configurable: true, value: options.clientHeight ?? 100 },
    scrollHeight: {
      configurable: true,
      get: typeof options.scrollHeight === "function" ? options.scrollHeight : () => scrollHeight,
    },
    scrollTop: {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value;
      },
    },
    scrollTo: { configurable: true, value: scrollTo },
  });
  return {
    scrollTo,
    get scrollHeight() {
      return scrollHeight;
    },
    set scrollHeight(value: number) {
      scrollHeight = value;
    },
    get scrollTop() {
      return scrollTop;
    },
    set scrollTop(value: number) {
      scrollTop = value;
    },
  };
}

function mountScroller(options: {
  attachTo?: Element;
  buttonProps?: Record<string, unknown>;
  includeButton?: boolean;
  items?: string[];
  manualScroll?: boolean;
  onKeydown?: ReturnType<typeof vi.fn>;
} = {}) {
  const Harness = defineComponent({
    setup: () => () => h(MessageScroller, options.manualScroll ? { manualScroll: true } : null, {
      default: () => {
        const viewportNode = h(
          MessageScrollerViewport,
          options.onKeydown ? { onKeydown: options.onKeydown } : null,
          options.items
            ? {
                default: () => h(MessageScrollerContent, { items: options.items }, {
                  default: () => options.items!.map((id) => h(MessageScrollerItem, { messageId: id }, { default: () => id })),
                }),
              }
            : undefined,
        );
        return options.includeButton || options.buttonProps
          ? [viewportNode, h(MessageScrollerButton, options.buttonProps ?? null)]
          : viewportNode;
      },
    }),
  });
  const wrapper = mount(Harness, options.attachTo ? { attachTo: options.attachTo } : undefined);
  return { viewport: wrapper.get("[data-slot='message-scroller-viewport']"), wrapper };
}

async function mountScrollableViewport(options: Parameters<typeof mountScroller>[0] & {
  scrollHeight?: number;
  scrollTop?: number;
  syncScrollTo?: boolean;
  triggerInitialScroll?: boolean;
} = {}) {
  const { viewport, wrapper } = mountScroller(options);
  const metrics = mockViewport(viewport, {
    scrollHeight: options.scrollHeight,
    scrollTop: options.scrollTop,
    syncScrollTo: options.syncScrollTo,
  });
  if (options.triggerInitialScroll !== false) await viewport.trigger("scroll");
  return { metrics, scrollTo: metrics.scrollTo, viewport, wrapper };
}

beforeEach(() => {
  resizeObservers.length = 0;
  raf = stubAnimationFrames();
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  vi.stubGlobal("MutationObserver", MutationObserverStub);
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false })));
});

afterEach(async () => {
  await vi.dynamicImportSettled();
});

describe("message scroller behavior", () => {
  it("labels the keyboard-scrollable transcript and announces added rows", () => {
    const wrapper = mount(MessageScroller, {
      slots: {
        default: () =>
          h(MessageScrollerViewport, null, {
            default: () => h(MessageScrollerContent),
          }),
      },
    });

    expect(wrapper.get("[data-slot='message-scroller-viewport']").attributes()).toMatchObject({
      "aria-label": "Messages",
      role: "region",
      tabindex: "0",
    });
    expect(wrapper.get("[data-slot='message-scroller-content']").attributes()).toMatchObject({
      "aria-relevant": "additions text",
      role: "log",
    });
  });

  it("marks the transcript busy until a streamed response settles", async () => {
    const wrapper = mount(Chat, { props: { status: "streaming" } });

    expect(wrapper.get("[data-slot='message-scroller-content']").attributes("aria-busy")).toBe("true");
    await wrapper.setProps({ status: "ready" });
    expect(wrapper.get("[data-slot='message-scroller-content']").attributes("aria-busy")).toBeUndefined();
  });

  it("keeps following when a submitted user message is the live edge", () => {
    const wrapper = mount(Chat, {
      props: {
        messages: [{ id: "user", parts: [{ text: "Question", type: "text" }], role: "user" }],
        status: "submitted",
      },
    });

    expect(wrapper.findComponent(MessageScrollerItem as DefineComponent<MessageScrollerItemProps>).props("scrollAnchor")).toBe(false);
  });

  it("passes scroll thresholds from the chat props to the scroller", () => {
    const wrapper = mount(Chat, { props: { edgeThreshold: 12, previousItemPeek: 72 } });

    expect(wrapper.findComponent(MessageScroller).props()).toMatchObject({
      edgeThreshold: 12,
      previousItemPeek: 72,
    });
  });

  it("renders the jump control as a labelled native button with an icon", () => {
    const wrapper = mount(Chat);
    const button = wrapper.get("[data-slot='message-scroller-button']");

    expect(button.element.tagName).toBe("BUTTON");
    expect(button.attributes()).toMatchObject({ "aria-label": "Scroll to end", type: "button" });
    expect(button.find("svg").exists()).toBe(true);
    expect(button.text()).toBe("Scroll to end");
  });

  it("preserves custom jump-control content", () => {
    const wrapper = mount(Chat, {
      props: { scrollButtonLabel: "Jump to newest" },
      slots: { "scroll-button": () => "Newest message", "scroll-button-icon": () => h("i", { class: "icon" }) },
    });

    const button = wrapper.get("[data-slot='message-scroller-button']");
    expect(button.attributes("aria-label")).toBe("Jump to newest");
    expect(button.text()).toBe("Newest message");
    expect(button.find(".icon").exists()).toBe(true);
  });

  it("renders the chat root through the scroller render slot", () => {
    const wrapper = mount(Chat, { attrs: { class: "custom" } });

    expect(wrapper.get("[data-slot='chat']").classes()).toContain("custom");
    expect(wrapper.find("[data-slot='message-scroller']").exists()).toBe(false);
  });

  it("lets a part render its own element through the render slot", () => {
    const wrapper = mount(MessageScroller, {
      slots: {
        default: () => h(MessageScrollerViewport, null, {
          render: ({ props, children }: { props: Record<string, unknown>; children: () => unknown }) => h("section", props, [children() as never]),
        }),
      },
    });

    expect(wrapper.get("[data-slot='message-scroller-viewport']").element.tagName).toBe("SECTION");
  });

  it("renders root default content once without replacing message bodies", () => {
    const wrapper = mount(Chat, {
      props: {
        messages: [{ id: "message", parts: [{ text: "Message body", type: "text" }], role: "assistant" }],
      },
      slots: {
        default: () => h("div", { class: "composer" }, "Composer"),
        text: () => h("div", { class: "message-body" }, "Message body"),
      },
    });

    expect(wrapper.findAll(".composer")).toHaveLength(1);
    expect(wrapper.find(".message-body").text()).toBe("Message body");
  });

  it("renders a composer overlay once without forwarding it to message bodies", () => {
    const wrapper = mount(Chat, {
      props: {
        messages: [{ id: "message", parts: [{ text: "Message body", type: "text" }], role: "assistant" }],
      },
      slots: {
        composer: () => h("form", { class: "composer" }, "Composer"),
      },
    });

    expect(wrapper.get("[data-slot='chat-composer']").findAll(".composer")).toHaveLength(1);
    expect(wrapper.findAll(".composer")).toHaveLength(1);
  });

  it("keeps the reader offset on prepend unless jumpOnPrepend is set", async () => {
    const items = ref(["two"]);
    const jumpOnPrepend = ref(false);
    const Harness = defineComponent({
      setup() {
        return () => h(MessageScroller, { manualScroll: true }, {
          default: () => h(MessageScrollerViewport, null, {
            default: () => h(MessageScrollerContent, { items: items.value, jumpOnPrepend: jumpOnPrepend.value }, {
              default: () => items.value.map((id) => h(MessageScrollerItem, { key: id, messageId: id }, { default: () => id })),
            }),
          }),
        });
      },
    });
    const wrapper = mount(Harness);
    const viewport = wrapper.find("[data-slot='message-scroller-viewport']");
    const content = wrapper.get("[data-slot='message-scroller-content']").element;
    const metrics = mockViewport(viewport, {
      scrollHeight: () => 300 + 200 * content.children.length,
      scrollTop: 200,
    });
    const retained = wrapper.get("[data-message-id='two']").element;
    retained.getBoundingClientRect = () => new DOMRect(0, 200 * Array.from(content.children).indexOf(retained) - metrics.scrollTop, 100, 200);
    await viewport.trigger("scroll");

    items.value = ["one", "two"];
    await wrapper.vm.$nextTick();
    expect(metrics.scrollTop).toBe(400);

    jumpOnPrepend.value = true;
    await wrapper.vm.$nextTick();
    items.value = ["zero", "one", "two"];
    await wrapper.vm.$nextTick();
    expect(metrics.scrollTop).toBe(400);
  });

  it("does not follow new content when manualScroll is set", async () => {
    const { scrollTo } = await mountScrollableViewport({ manualScroll: true, scrollTop: 100, triggerInitialScroll: false });
    triggerResize();

    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("does not preserve an offset when replacing the message list", async () => {
    const items = ref(["old"]);
    const Harness = defineComponent({
      setup() {
        return () => h(MessageScroller, null, {
          default: () => h(MessageScrollerViewport, null, {
            default: () => h(MessageScrollerContent, { items: items.value }),
          }),
        });
      },
    });
    const wrapper = mount(Harness);
    const viewport = wrapper.find("[data-slot='message-scroller-viewport']");
    const metrics = mockViewport(viewport, { scrollTop: 200 });
    await viewport.trigger("scroll");

    metrics.scrollHeight = 700;
    items.value = ["new"];
    await wrapper.vm.$nextTick();

    expect(metrics.scrollTop).toBe(200);
  });

  it("shows a jump control away from the live edge and follows on demand", async () => {
    const { viewport, wrapper } = mountScroller({ attachTo: document.body, includeButton: true, items: ["one"] });
    const inactiveButton = wrapper.get("[data-slot='message-scroller-button']");
    expect(inactiveButton.attributes()).toMatchObject({
      "data-active": "false",
      hidden: "",
      inert: "",
      tabindex: "-1",
    });
    const metrics = mockViewport(viewport, { scrollTop: 200 });
    const { scrollTo } = metrics;
    await viewport.trigger("scroll");
    const button = wrapper.find("[data-slot='message-scroller-button']");
    expect(button.exists()).toBe(true);
    expect(button.attributes("data-active")).toBe("true");
    expect(button.attributes("hidden")).toBeUndefined();
    expect(button.attributes("inert")).toBeUndefined();
    if (!(button.element instanceof HTMLElement)) throw new TypeError("Expected the scroll control to be an HTML element");
    button.element.focus();
    await button.trigger("click");
    expect(scrollTo).toHaveBeenCalledWith({ behavior: "smooth", top: 500 });
    expect(document.activeElement).toBe(viewport.element);

    scrollTo.mockClear();
    metrics.scrollTop = 300;
    await viewport.trigger("scroll");
    metrics.scrollHeight = 600;
    triggerResize();
    expect(scrollTo).toHaveBeenCalledWith({ behavior: "auto", top: 600 });
    wrapper.unmount();
  });

  it("preserves a consumer-hidden jump control while active", async () => {
    const { wrapper } = await mountScrollableViewport({ buttonProps: { hidden: true }, scrollTop: 200 });

    const button = wrapper.get("[data-slot='message-scroller-button']");
    expect(button.attributes("data-active")).toBe("true");
    expect(button.attributes("hidden")).toBe("");
  });

  it("uses instant scrolling when reduced motion is requested", async () => {
    const reducedMotion = Object.assign(new EventTarget(), {
      addListener: vi.fn(),
      matches: true,
      media: "(prefers-reduced-motion: reduce)",
      onchange: null,
      removeListener: vi.fn(),
    }) satisfies MediaQueryList;
    const matchMedia = vi.spyOn(globalThis, "matchMedia").mockReturnValue(reducedMotion);
    const { scrollTo, wrapper } = await mountScrollableViewport({ includeButton: true, scrollTop: 200 });

    await wrapper.get("[data-slot='message-scroller-button']").trigger("click");

    expect(scrollTo).toHaveBeenCalledWith({ behavior: "auto", top: 500 });
    matchMedia.mockRestore();
  });

  it("stops following before user scrolling and follows content-only growth at the edge", async () => {
    const { metrics, scrollTo, viewport, wrapper } = await mountScrollableViewport({ items: ["one"], syncScrollTo: true });
    const content = wrapper.find("[data-slot='message-scroller-content']");

    const observer = resizeObservers[0]!;
    expect(observer.targets.has(content.element)).toBe(true);
    scrollTo.mockClear();
    metrics.scrollTop = 250;
    await viewport.trigger("wheel", { deltaY: -20 });
    await viewport.trigger("scroll");
    metrics.scrollHeight = 600;
    triggerResize();
    expect(scrollTo).not.toHaveBeenCalled();

    metrics.scrollTop = 500;
    await viewport.trigger("scroll");
    scrollTo.mockClear();
    metrics.scrollHeight = 700;
    triggerResize();
    expect(scrollTo).toHaveBeenCalledWith({ behavior: "auto", top: 700 });
  });

  it("keeps following when a pointer interaction does not scroll", async () => {
    const { metrics, scrollTo, viewport } = await mountScrollableViewport();

    await viewport.trigger("pointerdown");
    await viewport.trigger("pointerup");
    metrics.scrollHeight = 600;
    triggerResize();

    expect(scrollTo).toHaveBeenCalledWith({ behavior: "auto", top: 600 });
  });

  it("stops following when a cancelled touch gesture scrolls away", async () => {
    const { metrics, scrollTo, viewport } = await mountScrollableViewport();

    await viewport.trigger("pointerdown");
    await viewport.trigger("pointercancel");
    metrics.scrollTop = 250;
    await viewport.trigger("scroll");
    metrics.scrollHeight = 600;
    triggerResize();

    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("keeps following for downward wheel input at the live edge", async () => {
    const { metrics, scrollTo, viewport } = await mountScrollableViewport();

    await viewport.trigger("wheel", { deltaY: 20 });
    metrics.scrollHeight = 600;
    triggerResize();

    expect(scrollTo).toHaveBeenCalledWith({ behavior: "auto", top: 600 });
  });

  it("stops following when keyboard input scrolls away from the live edge", async () => {
    const onKeydown = vi.fn();
    const { metrics, scrollTo, viewport } = await mountScrollableViewport({ onKeydown });

    await viewport.trigger("keydown", { key: "PageUp" });
    expect(onKeydown).toHaveBeenCalledOnce();
    metrics.scrollTop = 200;
    await viewport.trigger("scroll");
    metrics.scrollHeight = 600;
    triggerResize();

    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("keeps following for forward keyboard navigation at the live edge", async () => {
    const onKeydown = vi.fn();
    const { metrics, scrollTo, viewport } = await mountScrollableViewport({ onKeydown });

    for (const key of ["ArrowDown", "End", "PageDown"]) await viewport.trigger("keydown", { key });
    expect(onKeydown).toHaveBeenCalledTimes(3);
    metrics.scrollHeight = 600;
    triggerResize();

    expect(scrollTo).toHaveBeenCalledWith({ behavior: "auto", top: 600 });
  });
});
