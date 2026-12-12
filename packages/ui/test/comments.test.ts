// @vitest-environment happy-dom

import {
  createCommentsClient,
  type CommentThread as CommentThreadModel,
  type CommentUser,
} from "@vite-hub/comments/client";
import { createMemoryTransport } from "@vite-hub/comments/testing";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { renderToString } from "@vue/server-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSSRApp, defineComponent, h, nextTick, ref, type VNode } from "vue";
import {
  CommentComposer,
  CommentFilters,
  CommentLayer,
  CommentList,
  CommentReply,
  CommentThread,
  CommentToolbar,
  PromptInput,
  commentLeaveMs,
  createCommentVisibility,
  useComments,
  type CommentsState,
} from "../src/index.ts";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

const ana: CommentUser = { id: "ana", name: "Ana Ruiz" };
const ben: CommentUser = { id: "ben", name: "Ben Soto" };
const pricing = { id: "/pricing", kind: "page" };
const about = { id: "/about", kind: "page" };

const ButtonStub = defineComponent({
  setup(_props, { attrs, slots }) {
    return () => h("button", { ...attrs, type: "button" }, slots.default?.() ?? (typeof attrs.label === "string" ? attrs.label : undefined));
  },
});
const global = { stubs: { ViteHubButton: ButtonStub, ViteHubIcon: defineComponent({ setup: () => () => h("span") }) } };

const rect = { height: 40, left: 100, top: 100, width: 200 };
let target: HTMLElement;
const mounted: VueWrapper[] = [];

beforeEach(() => {
  document.body.innerHTML = `<main><button id="cta">Buy</button></main>`;
  target = document.getElementById("cta")!;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const box = this === target ? rect : { height: 0, left: 0, top: 0, width: 0 };
    return { ...box, bottom: box.top + box.height, right: box.left + box.width, toJSON: () => box, x: box.left, y: box.top };
  });
  document.elementsFromPoint = () => [target, document.body];
});

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function thread(n: number, patch: Partial<CommentThreadModel> = {}): CommentThreadModel {
  const id = `thread-${n}`;
  return {
    anchor: { kind: "element", selector: "#cta", x: 500, y: 500 },
    author: ana,
    createdAt: 1_000,
    id,
    messages: [{ author: ana, body: `Comment ${n}`, createdAt: 1_000, attachments: [], id: `message-${n}`, mentions: [], threadId: id }],
    n,
    scope: "site",
    status: "open",
    subject: pricing,
    updatedAt: 1_000,
    ...patch,
  };
}

function setup(threads: CommentThreadModel[] = [], user: CommentUser = ana) {
  const transport = createMemoryTransport({ threads, user, users: [ana, ben] });
  const client = createCommentsClient({ transport, user });
  return { client, transport };
}

async function layer(threads: CommentThreadModel[] = [], props: Record<string, unknown> = {}, useRealButton = false) {
  const { client, transport } = setup(threads);
  const wrapper = mount(CommentLayer, { attachTo: document.body, global: useRealButton ? undefined : global, props: { client, subject: pricing, ...props } });
  mounted.push(wrapper);
  await vi.waitFor(() => expect(client.status).toBe("ready"));
  await flushPromises();
  return { client, transport, wrapper };
}

const press = (key: string, init: KeyboardEventInit = {}, on: EventTarget = document) =>
  on.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key, ...init }));

type Page = Pick<VueWrapper, "find" | "findAll" | "get">;

async function drop(wrapper: Page) {
  press("c");
  await flushPromises();
  const overlay = wrapper.get("[data-slot=comment-layer-overlay]");
  await overlay.trigger("pointerdown", { button: 0, clientX: 150, clientY: 120 });
  await overlay.trigger("pointerup", { button: 0, clientX: 150, clientY: 120 });
  await flushPromises();
}

const composer = (wrapper: Page) => wrapper.get("[data-slot=comment-composer]");
const textarea = (wrapper: Page) => wrapper.get("textarea");
const pinComposer = (wrapper: Page) => wrapper.find("[data-slot=comment-card][data-kind=composer] [data-slot=comment-composer]");

describe("comment mode", () => {
  it("enters with C and returns focus on Escape from the composer", async () => {
    const { wrapper } = await layer();
    const root = wrapper.get("[data-slot=comment-layer]");
    expect(wrapper.find("[data-slot=comment-layer-overlay]").exists()).toBe(false);

    target.focus();
    press("c", {}, target);
    await flushPromises();
    expect(root.attributes("data-active")).toBe("true");
    expect(wrapper.find("[data-slot=comment-layer-overlay]").exists()).toBe(true);
    expect(wrapper.get("[data-slot=comment-toolbar-mode]").attributes("aria-pressed")).toBe("true");

    expect(document.activeElement).toBe(textarea(wrapper).element);
    press("Escape", {}, textarea(wrapper).element);
    await flushPromises();
    expect(root.attributes("data-active")).toBeUndefined();
    expect(document.activeElement).toBe(target);
  });

  it("only switches from a pin thread to the page composer when the reply is clean", async () => {
    const { wrapper } = await layer([thread(1)]);
    await wrapper.get("[data-slot=comment-pin]").trigger("click");
    const reply = wrapper.get("[data-slot=comment-thread] textarea");
    const toolbar = wrapper.get("[data-slot=comment-toolbar-mode]");
    await reply.setValue("Unsent reply");
    press("c", {}, toolbar.element);
    await flushPromises();
    expect(toolbar.attributes("aria-pressed")).toBe("false");
    expect((reply.element as HTMLTextAreaElement).value).toBe("Unsent reply");

    await reply.setValue("");
    press("c", {}, toolbar.element);
    await flushPromises();
    expect(toolbar.attributes("aria-pressed")).toBe("true");
    expect(wrapper.find("[data-slot=comment-thread]:not([data-preview])").exists()).toBe(false);
    expect(document.activeElement).toBe(wrapper.get("[data-state=compose] textarea").element);
  });

  it("toggles with the toolbar button", async () => {
    const { wrapper } = await layer();
    await wrapper.get("[data-slot=comment-toolbar-mode]").trigger("click");
    expect(wrapper.get("[data-slot=comment-layer]").attributes("data-active")).toBe("true");
  });

  it("ignores C while someone types in a field", async () => {
    const { wrapper } = await layer();
    const field = document.createElement("input");
    document.body.append(field);
    press("c", {}, field);
    await flushPromises();
    expect(wrapper.get("[data-slot=comment-layer]").attributes("data-active")).toBeUndefined();
  });

  it("ignores C in custom editors, with a modifier, while composing, on repeat, and when something else handled it", async () => {
    const { wrapper } = await layer();
    const active = () => wrapper.get("[data-slot=comment-layer]").attributes("data-active");
    for (const role of ["textbox", "combobox", "searchbox"]) {
      const editor = document.createElement("div");
      editor.setAttribute("role", role);
      document.body.append(editor);
      press("c", {}, editor);
      await flushPromises();
      expect(active(), role).toBeUndefined();
    }
    for (const init of [{ shiftKey: true }, { ctrlKey: true }, { altKey: true }, { metaKey: true }, { isComposing: true }, { repeat: true }]) {
      press("c", init);
      await flushPromises();
      expect(active(), JSON.stringify(init)).toBeUndefined();
    }
    const handled = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "c" });
    document.addEventListener("keydown", (event) => event.preventDefault(), { capture: true, once: true });
    document.dispatchEvent(handled);
    await flushPromises();
    expect(active()).toBeUndefined();
    press("c");
    await flushPromises();
    expect(active()).toBe("true");
  });

  it("names the send button for what it sends: a comment, a reply, or a saved edit", async () => {
    for (const [variant, name] of [["comment", "Comment"], ["reply", "Reply"], ["edit", "Save"]] as const) {
      const wrapper = mount(CommentComposer, { attachTo: document.body, global, props: { modelValue: "Text", variant } });
      mounted.push(wrapper);
      await flushPromises();
      expect(wrapper.find(`button[aria-label="${name}"]`).exists(), variant).toBe(true);
      expect(wrapper.find('button[aria-label="Send prompt"]').exists(), variant).toBe(false);
    }
    const prompt = mount(PromptInput, { global, props: { modelValue: "Text" } });
    expect(prompt.find('button[aria-label="Send prompt"]').exists()).toBe(true);
    const named = mount(PromptInput, { global, props: { modelValue: "Text", submitLabel: "Post" } });
    expect(named.find('button[aria-label="Post"]').exists()).toBe(true);
    const streaming = mount(PromptInput, { global, props: { modelValue: "Text", status: "streaming", submitLabel: "Post" } });
    expect(streaming.find('button[aria-label="Stop response"]').exists()).toBe(true);
  });

  it("drops a numbered pin with the avatar and focuses the composer", async () => {
    const { wrapper } = await layer([thread(4)]);
    await drop(wrapper);

    const pin = wrapper.get("[data-slot=comment-pin][data-draft=true]");
    expect(pin.find("[data-slot=comment-pin-number]").exists()).toBe(false);
    expect(pin.attributes("aria-label")).toBe("New comment");
    expect(pin.get("[data-slot=avatar-stack-fallback]").text()).toBe("AR");
    expect(wrapper.get("[data-draft=true][data-slot=comment-layer-item]").attributes("style")).toContain("left: 150px");
    expect(wrapper.get("[data-draft=true][data-slot=comment-layer-item]").attributes("style")).toContain("top: 120px");
    expect(document.activeElement).toBe(textarea(wrapper).element);
  });

  it("sends with Enter, keeps the line break for Shift+Enter, and stays in comment mode", async () => {
    const { client, wrapper } = await layer();
    await drop(wrapper);

    await textarea(wrapper).setValue("Make this bigger");
    await textarea(wrapper).trigger("keydown", { key: "Enter", shiftKey: true });
    await flushPromises();
    expect(client.threads).toHaveLength(0);

    await textarea(wrapper).trigger("keydown", { key: "Enter" });
    await vi.waitFor(() => expect(client.threads).toHaveLength(1));
    await flushPromises();

    expect(client.threads[0]).toMatchObject({
      anchor: { kind: "element", selector: "#cta", x: 250, y: 500 },
      messages: [{ author: ana, body: "Make this bigger" }],
      n: 1,
      subject: pricing,
    });
    expect(pinComposer(wrapper).exists()).toBe(false);
    expect(wrapper.find("[data-slot=comment-pin][aria-label^='Comment 1 by Ana Ruiz: Make this bigger']").exists()).toBe(true);
    expect(wrapper.get("[data-slot=comment-layer]").attributes("data-active")).toBe("true");
  });

  it("does not send an empty comment", async () => {
    const { client, wrapper } = await layer();
    await drop(wrapper);
    await textarea(wrapper).setValue("   ");
    await textarea(wrapper).trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(client.threads).toHaveLength(0);
    expect(wrapper.find("[data-slot=comment-composer]").exists()).toBe(true);
  });

  it("closes the composer on Esc when it is empty, and stays in comment mode", async () => {
    const { wrapper } = await layer();
    await drop(wrapper);

    await textarea(wrapper).trigger("keydown", { key: "Escape" });
    await flushPromises();
    expect(pinComposer(wrapper).exists()).toBe(false);
    expect(wrapper.get("[data-slot=comment-layer]").attributes("data-active")).toBe("true");
  });

  it("shakes the composer on Esc when it has text, and keeps the focus and the text", async () => {
    const { wrapper } = await layer();
    await drop(wrapper);
    await textarea(wrapper).setValue("Half a thought");

    await textarea(wrapper).trigger("keydown", { key: "Escape" });
    await flushPromises();

    expect(composer(wrapper).attributes("data-shake")).toBe("shake");
    expect((textarea(wrapper).element as HTMLTextAreaElement).value).toBe("Half a thought");
    expect(document.activeElement).toBe(textarea(wrapper).element);
    expect(wrapper.get("[data-slot=comment-layer]").attributes("data-active")).toBe("true");
  });

  it("flashes the border instead of shaking under prefers-reduced-motion", async () => {
    vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true } as MediaQueryList);
    const { wrapper } = await layer();
    await drop(wrapper);
    await textarea(wrapper).setValue("Half a thought");

    await textarea(wrapper).trigger("keydown", { key: "Escape" });
    await flushPromises();
    expect(composer(wrapper).attributes("data-shake")).toBe("flash");
    expect((textarea(wrapper).element as HTMLTextAreaElement).value).toBe("Half a thought");
  });

  it("shakes on a click outside when there is a draft, and drops no new pin", async () => {
    const { wrapper } = await layer();
    await drop(wrapper);
    await textarea(wrapper).setValue("Keep me");

    document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
    await flushPromises();

    expect(composer(wrapper).attributes("data-shake")).toBe("shake");
    expect((textarea(wrapper).element as HTMLTextAreaElement).value).toBe("Keep me");
    expect(wrapper.findAll("[data-slot=comment-composer]")).toHaveLength(1);
  });

  it("closes an empty composer on a click outside", async () => {
    const { wrapper } = await layer();
    await drop(wrapper);

    document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
    await flushPromises();
    expect(pinComposer(wrapper).exists()).toBe(false);
  });

  it("leaves comment mode on Esc outside a composer", async () => {
    const { wrapper } = await layer();
    press("c");
    await flushPromises();

    press("Escape");
    await flushPromises();
    expect(wrapper.get("[data-slot=comment-layer]").attributes("data-active")).toBeUndefined();
  });

  it("keeps a draft with text when Esc comes from outside the composer", async () => {
    const { wrapper } = await layer();
    await drop(wrapper);
    await textarea(wrapper).setValue("Keep me");

    press("Escape", {}, document.body);
    await flushPromises();
    expect(composer(wrapper).attributes("data-shake")).toBe("shake");
    expect(wrapper.get("[data-slot=comment-layer]").attributes("data-active")).toBe("true");
  });

  it("shows a failed send in the composer and keeps the text", async () => {
    const { client, wrapper } = await layer();
    client.create = () => Promise.reject(new Error("You cannot comment here."));
    await drop(wrapper);
    await textarea(wrapper).setValue("Hello");
    await textarea(wrapper).trigger("keydown", { key: "Enter" });
    await flushPromises();

    expect(wrapper.get("[data-slot=comment-composer-error]").text()).toBe("You cannot comment here.");
    expect((textarea(wrapper).element as HTMLTextAreaElement).value).toBe("Hello");
  });
});

describe("mentions", () => {
  it("discards a lookup after the caret leaves the mention token without new input", async () => {
    const { client, wrapper } = await layer();
    await drop(wrapper);
    let resolve!: (people: CommentUser[]) => void;
    const search = vi.spyOn(client, "users").mockImplementation(() => new Promise((done) => { resolve = done; }));
    const field = textarea(wrapper);
    await field.setValue("Hi @be");
    await vi.waitFor(() => expect(search).toHaveBeenCalled());
    (field.element as HTMLTextAreaElement).setSelectionRange(0, 0);
    resolve([ben]);
    await flushPromises();
    expect(wrapper.find("[data-slot=comment-composer-mentions]").exists()).toBe(false);
    expect((field.element as HTMLTextAreaElement).value).toBe("Hi @be");
  });

  it.each([
    ["Hi @Ben Sotomore.", []],
    ["Hi @ben soto!", ["ben"]],
    ["Hi x@Ben Soto.", []],
  ])("sends only complete, case-insensitive mention tokens in %s", async (body, mentions) => {
    const { client, wrapper } = await layer();
    await drop(wrapper);
    const field = textarea(wrapper);
    await field.setValue("Hi @be");
    await vi.waitFor(() => expect(wrapper.find("[data-slot=comment-composer-mentions]").exists()).toBe(true));
    await field.trigger("keydown", { key: "Enter" });
    await flushPromises();
    await field.setValue(body);
    await field.trigger("keydown", { key: "Enter" });
    await vi.waitFor(() => expect(client.threads).toHaveLength(1));
    expect(client.threads[0]!.messages[0]!.mentions).toEqual(mentions);
  });

  it("does not replace text when the caret moves after the mention menu opens", async () => {
    const { wrapper } = await layer();
    await drop(wrapper);
    const field = textarea(wrapper);
    await field.setValue("Hi @be");
    await vi.waitFor(() => expect(wrapper.find("[data-slot=comment-composer-mentions]").exists()).toBe(true));
    (field.element as HTMLTextAreaElement).setSelectionRange(0, 0);
    await wrapper.get("[data-slot=comment-composer-mention]").trigger("mousedown");
    expect((field.element as HTMLTextAreaElement).value).toBe("Hi @be");
    expect(wrapper.find("[data-slot=comment-composer-mentions]").exists()).toBe(false);
  });

  it("discards a lookup after the mention token is deleted", async () => {
    const { client, wrapper } = await layer();
    await drop(wrapper);
    let resolve!: (people: CommentUser[]) => void;
    const search = vi.spyOn(client, "users").mockImplementation(() => new Promise((done) => { resolve = done; }));
    const field = textarea(wrapper);
    await field.setValue("Hi @be");
    await vi.waitFor(() => expect(search).toHaveBeenCalled());
    await field.setValue("Hi ");
    resolve([ben]);
    await flushPromises();
    expect(wrapper.find("[data-slot=comment-composer-mentions]").exists()).toBe(false);
    expect((field.element as HTMLTextAreaElement).value).toBe("Hi ");
  });

  it("suggests people after @, inserts the pick, and sends the id", async () => {
    const { client, wrapper } = await layer();
    await drop(wrapper);

    const field = textarea(wrapper);
    await field.setValue("Hi @be");
    await vi.waitFor(() => expect(wrapper.find("[data-slot=comment-composer-mentions]").exists()).toBe(true));
    expect(wrapper.findAll("[data-slot=comment-composer-mention-name]").map((item) => item.text())).toEqual(["Ben Soto"]);

    await field.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect((field.element as HTMLTextAreaElement).value).toBe("Hi @Ben Soto ");
    expect(wrapper.find("[data-slot=comment-composer-mentions]").exists()).toBe(false);
    expect(client.threads).toHaveLength(0);

    await field.setValue("Hi @Ben Soto please look");
    await field.trigger("keydown", { key: "Enter" });
    await vi.waitFor(() => expect(client.threads).toHaveLength(1));
    expect(client.threads[0]!.messages[0]!.mentions).toEqual(["ben"]);
  });

  it("closes the menu on Esc without closing the composer", async () => {
    const { wrapper } = await layer();
    await drop(wrapper);
    await textarea(wrapper).setValue("@b");
    await vi.waitFor(() => expect(wrapper.find("[data-slot=comment-composer-mentions]").exists()).toBe(true));

    await textarea(wrapper).trigger("keydown", { key: "Escape" });
    await flushPromises();
    expect(wrapper.find("[data-slot=comment-composer-mentions]").exists()).toBe(false);
    expect(wrapper.find("[data-slot=comment-composer]").exists()).toBe(true);
  });
});

describe("pins and threads", () => {
  it("places a pin on its element, and hides threads that are detached or on another page", async () => {
    const { wrapper } = await layer([
      thread(1),
      thread(2, { anchor: { kind: "element", selector: "#gone", x: 0, y: 0 } }),
      thread(3, { subject: about }),
      thread(4, { anchor: { kind: "page" } }),
    ]);

    const pins = wrapper.findAll("[data-slot=comment-pin]");
    expect(pins.map((pin) => pin.attributes("aria-label"))).toEqual(["Comment 1 by Ana Ruiz: Comment 1"]);
    expect(wrapper.get("[data-slot=comment-layer-item]").attributes("style")).toContain("left: 200px");
  });

  it("unobserves closed preview and thread cards while the layer stays mounted", async () => {
    const observed = new Set<Element>();
    vi.stubGlobal("ResizeObserver", class {
      observe(element: Element) { observed.add(element); }
      unobserve(element: Element) { observed.delete(element); }
      disconnect() { observed.clear(); }
    });
    try {
      const { wrapper } = await layer([thread(1)]);
      const pin = wrapper.get("[data-slot=comment-pin]");
      for (let cycle = 0; cycle < 3; cycle++) {
        (pin.element as HTMLElement).blur();
        await pin.trigger("pointerenter");
        const preview = wrapper.get("[data-slot=comment-card][data-preview=true]").element;
        expect(observed.has(preview)).toBe(true);
        await pin.trigger("pointerleave");
        expect(observed.has(preview)).toBe(false);
        await pin.trigger("click");
        const card = wrapper.get("[data-slot=comment-card]:not([data-preview])").element;
        expect(observed.has(card)).toBe(true);
        await wrapper.get("[aria-label=Close]").trigger("click");
        await flushPromises();
        expect(observed.has(card)).toBe(false);
      }
      expect([...observed].filter(element => !element.isConnected)).toEqual([]);
      wrapper.unmount();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("previews a thread on hover and opens it on click", async () => {
    const { wrapper } = await layer([thread(1, { messages: [...thread(1).messages, { ...thread(1).messages[0]!, body: "A reply", id: "reply-1" }] })]);
    const pin = wrapper.get("[data-slot=comment-pin]");

    await pin.trigger("pointerenter");
    const preview = wrapper.get("[data-slot=comment-card][data-preview=true]");
    expect(preview.text()).toContain("Comment 1");
    expect(preview.text()).toContain("1 reply");
    expect(wrapper.find("[data-slot=comment-thread]:not([data-preview])").exists()).toBe(false);

    await pin.trigger("pointerleave");
    expect(wrapper.find("[data-slot=comment-card]").exists()).toBe(false);

    await pin.trigger("click");
    const open = wrapper.get("[data-slot=comment-thread]:not([data-preview])");
    expect(open.attributes("role")).toBe("dialog");
    expect(open.text()).toContain("Comment 1");
    expect(open.text()).toContain("A reply");
    expect(pin.attributes("aria-expanded")).toBe("true");
  });

  it("replies, edits its own message, and deletes it", async () => {
    const { client, wrapper } = await layer([thread(1)]);
    await wrapper.get("[data-slot=comment-pin]").trigger("click");

    const field = wrapper.get("[data-slot=comment-thread] [data-variant=reply] textarea");
    await field.setValue("Thanks");
    await field.trigger("keydown", { key: "Enter" });
    await vi.waitFor(() => expect(client.threads[0]!.messages).toHaveLength(2));
    await flushPromises();
    expect(wrapper.findAll("[data-slot=comment-reply]")).toHaveLength(2);
    expect((field.element as HTMLTextAreaElement).value).toBe("");

    const replies = wrapper.findAll("[data-slot=comment-reply]");
    await replies[1]!.get("[aria-label=Edit]").trigger("click");
    expect(replies[1]!.get("[data-variant=edit]").attributes("data-layout")).toBe("row");
    const editor = replies[1]!.get("textarea");
    await editor.setValue("Thanks a lot");
    await editor.trigger("keydown", { key: "Enter" });
    await vi.waitFor(() => expect(client.threads[0]!.messages[1]!.body).toBe("Thanks a lot"));
    await flushPromises();
    expect(wrapper.findAll("[data-slot=comment-reply]")[1]!.text()).toContain("edited");

    await wrapper.findAll("[data-slot=comment-reply]")[1]!.get("[aria-label=Delete]").trigger("click");
    await vi.waitFor(() => expect(client.threads[0]!.messages).toHaveLength(1));
  });

  it("offers no edit or delete on the messages of other people", async () => {
    const { wrapper } = await layer([thread(1, { author: ben, messages: [{ ...thread(1).messages[0]!, author: ben }] })]);
    await wrapper.get("[data-slot=comment-pin]").trigger("click");
    expect(wrapper.find("[aria-label=Edit]").exists()).toBe(false);
    expect(wrapper.find("[aria-label=Delete]").exists()).toBe(false);
  });

  it("resolves a thread, hides its pin, and shows it again with the Resolved filter", async () => {
    const { client, wrapper } = await layer([thread(1)]);
    await wrapper.get("[data-slot=comment-pin]").trigger("click");

    await wrapper.get("[aria-label=Resolve]").trigger("click");
    await vi.waitFor(() => expect(client.threads[0]!.status).toBe("resolved"));
    await flushPromises();
    expect(wrapper.find("[data-slot=comment-pin]").exists()).toBe(false);

    await wrapper.get("[data-slot=comment-toolbar-list]").trigger("click");
    const resolved = wrapper.findAll("[data-slot=comment-filter]").find((button) => button.text().startsWith("Resolved"))!;
    await resolved.trigger("click");
    const pin = wrapper.get("[data-slot=comment-pin]");
    expect(pin.attributes("data-status")).toBe("resolved");

    await pin.trigger("click");
    await wrapper.get("[aria-label=Reopen]").trigger("click");
    await vi.waitFor(() => expect(client.threads[0]!.status).toBe("open"));
  });

  it("closes an open thread on a click outside, and shakes its reply when it has text", async () => {
    const { wrapper } = await layer([thread(1)]);
    await wrapper.get("[data-slot=comment-pin]").trigger("click");
    const field = wrapper.get("[data-slot=comment-thread] textarea");
    await field.setValue("Not yet");

    document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
    await flushPromises();
    expect(wrapper.get("[data-slot=comment-thread] [data-slot=comment-composer]").attributes("data-shake")).toBe("shake");
    expect(wrapper.find("[data-slot=comment-thread]").exists()).toBe(true);

    await field.setValue("");
    document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
    await flushPromises();
    expect(wrapper.find("[data-slot=comment-thread]").exists()).toBe(false);
  });

  it("closes an open thread on Esc and leaves comment mode", async () => {
    const { wrapper } = await layer([thread(1)]);
    press("c");
    await wrapper.get("[data-slot=comment-pin]").trigger("click");

    press("Escape");
    await flushPromises();
    expect(wrapper.find("[data-slot=comment-thread]").exists()).toBe(false);
    expect(wrapper.get("[data-slot=comment-layer]").attributes("data-active")).toBeUndefined();
  });

  it("closes a thread from its empty reply on Esc and restores focus to the pin", async () => {
    const { wrapper } = await layer([thread(1)]);
    await wrapper.get("[data-slot=comment-pin]").trigger("click");
    const field = wrapper.get("[data-slot=comment-thread] textarea");
    (field.element as HTMLTextAreaElement).focus();

    await field.trigger("keydown", { key: "Escape" });
    await flushPromises();
    expect(wrapper.find("[data-slot=comment-thread]:not([data-preview])").exists()).toBe(false);
    expect(document.activeElement).toBe(wrapper.get("[data-slot=comment-pin]").element);
  });

  it("protects an unsent edit when Esc cancels an empty reply", async () => {
    const { wrapper } = await layer([thread(1)]);
    await wrapper.get("[data-slot=comment-pin]").trigger("click");
    await wrapper.get("[aria-label=Edit]").trigger("click");
    const edit = wrapper.get("[data-slot=comment-reply] textarea");
    await edit.setValue("Unsent edit");

    await wrapper.get("[data-slot=comment-thread] > [data-slot=comment-composer] textarea").trigger("keydown", { key: "Escape" });
    await flushPromises();
    expect(wrapper.find("[data-slot=comment-thread]:not([data-preview])").exists()).toBe(true);
    expect((edit.element as HTMLTextAreaElement).value).toBe("Unsent edit");
    expect(wrapper.get("[data-slot=comment-reply] [data-slot=comment-composer]").attributes("data-shake")).toBe("shake");
  });

  it("shows live changes that the transport pushes", async () => {
    const { client, transport, wrapper } = await layer();
    await transport.as(ben).create({ anchor: { kind: "element", selector: "#cta", x: 0, y: 0 }, body: "From Ben", subject: pricing });
    await flushPromises();
    expect(client.threads).toHaveLength(1);
    expect(wrapper.findAll("[data-slot=comment-pin]")).toHaveLength(1);
  });
});

describe("deep link", () => {
  function harness(threads: CommentThreadModel[], search: string, slots: { actions?: (scope: { thread: CommentThreadModel }) => VNode[] } = {}) {
    const { client } = setup(threads);
    const wrapper = mount(
      defineComponent({
        setup() {
          const comments = useComments({
            client,
            location: () => ({ href: `http://app.test/pricing${search}`, origin: "http://app.test", search }),
            subject: pricing,
          });
          return () => h(CommentLayer, { comments }, slots);
        },
      }),
      { attachTo: document.body, global },
    );
    mounted.push(wrapper);
    return { client, wrapper };
  }

  it("opens the thread that ?comment=<n> names", async () => {
    const { client, wrapper } = harness([thread(1), thread(2)], "?comment=2");
    await vi.waitFor(() => expect(client.status).toBe("ready"));
    await flushPromises();

    const open = wrapper.get("[data-slot=comment-thread]:not([data-preview])");
    expect(open.attributes("aria-label")).toBe("Comment 2");
    expect(wrapper.get("[data-slot=comment-pin][aria-label^='Comment 2']").attributes("data-active")).toBe("true");
  });

  it("puts the actions slot in the header of the thread that opens", async () => {
    const { client, wrapper } = harness([thread(1), thread(2)], "?comment=2", {
      actions: ({ thread }) => [h("button", { "data-test": "thread-action" }, `Act on ${thread.n}`)],
    });
    await vi.waitFor(() => expect(client.status).toBe("ready"));
    await flushPromises();

    const open = wrapper.get("[data-slot=comment-thread]:not([data-preview])");
    expect(open.get("[data-slot=comment-thread-actions] [data-test=thread-action]").text()).toBe("Act on 2");
  });

  it("opens a resolved thread too, and ignores a number that does not exist", async () => {
    const resolved = harness([thread(1, { status: "resolved" })], "?comment=1");
    await vi.waitFor(() => expect(resolved.client.status).toBe("ready"));
    await flushPromises();
    expect(resolved.wrapper.find("[data-slot=comment-thread]:not([data-preview])").exists()).toBe(true);

    const missing = harness([thread(1)], "?comment=9");
    await vi.waitFor(() => expect(missing.client.status).toBe("ready"));
    await flushPromises();
    expect(missing.wrapper.findAll("[data-slot=comment-thread]:not([data-preview])")).toHaveLength(0);
  });
});

describe("list and filters", () => {
  it.each(["draft", "reply", "edit"])("protects an unsent %s when keyboard activation changes scope", async (kind) => {
    const { wrapper } = await layer([thread(1)]);
    await wrapper.get("[data-slot=comment-toolbar-list]").trigger("click");
    if (kind === "draft") await drop(wrapper);
    else {
      await wrapper.get("[data-slot=comment-pin]").trigger("click");
      if (kind === "edit") await wrapper.get("[aria-label=Edit]").trigger("click");
    }
    const selector = kind === "edit" ? "[data-variant=edit] textarea" : "textarea";
    await wrapper.get(selector).setValue("Keep this text");
    const scopes = wrapper.findAll("[data-slot=comment-list-scope]");
    (scopes[1]!.element as HTMLElement).focus();
    await scopes[1]!.trigger("click", { detail: 0 });
    await flushPromises();
    expect(wrapper.get(selector).element).toHaveProperty("value", "Keep this text");
    expect(scopes[0]!.attributes("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(wrapper.get(selector).element);
  });

  const threads = [
    thread(1),
    thread(2, { author: ben, messages: [{ ...thread(2).messages[0]!, author: ben }] }),
    thread(3, { status: "resolved" }),
    thread(4, { anchor: { kind: "element", selector: "#gone", x: 0, y: 0 } }),
    thread(5, { subject: about }),
  ];

  async function panel(navigate = vi.fn()) {
    const { client } = setup(threads);
    let comments!: CommentsState;
    const wrapper = mount(
      defineComponent({
        setup() {
          comments = useComments({
            client,
            location: () => ({ href: "http://app.test/pricing", origin: "http://app.test", search: "" }),
            subject: pricing,
          });
          return () => h("div", [h(CommentToolbar, { comments }), h(CommentFilters, { comments }), h(CommentList, { comments, navigate })]);
        },
      }),
      { attachTo: document.body, global },
    );
    mounted.push(wrapper);
    await vi.waitFor(() => expect(client.status).toBe("ready"));
    await flushPromises();
    return { comments, navigate, wrapper };
  }

  const numbers = (wrapper: VueWrapper) => wrapper.findAll("[data-slot=comment-list-number]").map((item) => item.text());
  const filter = (wrapper: VueWrapper, label: string) =>
    wrapper.get("[data-slot=comment-list]").findAll("[data-slot=comment-filter]").find((button) => button.text().startsWith(label))!;

  it("keeps the whole-page action on a standalone toolbar without an icon slot", async () => {
    const { comments, wrapper } = await panel();
    await wrapper.get('[aria-label="Comment on page"]').trigger("click");
    expect(comments.draft.value?.anchor.kind).toBe("page");
  });

  it("lists the open threads of this page, with their counts", async () => {
    const { wrapper } = await panel();
    expect(numbers(wrapper)).toEqual(["1", "2", "4"]);
    expect(wrapper.get("[data-slot=comment-list-detached]").text()).toBe("Detached");
    expect(filter(wrapper, "Open").text()).toBe("Open 3");
    expect(filter(wrapper, "Resolved").text()).toBe("Resolved 1");
  });

  it("filters by resolved and mine", async () => {
    const { wrapper } = await panel();

    await filter(wrapper, "Resolved").trigger("click");
    expect(numbers(wrapper)).toEqual(["1", "2", "3", "4"]);
    expect(filter(wrapper, "Resolved").attributes("aria-pressed")).toBe("true");

    await filter(wrapper, "Open").trigger("click");
    expect(numbers(wrapper)).toEqual(["3"]);

    await filter(wrapper, "Open").trigger("click");
    await filter(wrapper, "Mine").trigger("click");
    expect(numbers(wrapper)).toEqual(["1", "3", "4"]);

    await filter(wrapper, "Open").trigger("click");
    await filter(wrapper, "Resolved").trigger("click");
    expect(wrapper.findAll("[data-slot=comment-list-item]")).toHaveLength(0);
    expect(wrapper.get("[data-slot=comment-list-empty]").text()).toBe("No comments here.");
  });

  it("opens a thread of this page from the list", async () => {
    const { wrapper } = await panel();
    await wrapper.findAll("[data-slot=comment-list-item]")[1]!.trigger("click");
    expect(wrapper.findAll("[data-slot=comment-list-item]")[1]!.attributes("aria-current")).toBe("true");
  });

  it("lists the whole site and goes to the page of a thread", async () => {
    const { navigate, wrapper } = await panel();
    await wrapper.findAll("[data-slot=comment-list-scope]")[1]!.trigger("click");
    await vi.waitFor(() => expect(numbers(wrapper)).toEqual(["1", "2", "4", "5"]));

    const row = wrapper.findAll("[data-slot=comment-list-item]")[3]!;
    expect(row.attributes("href")).toBe("/about?comment=5");
    expect(row.text()).toContain("/about");
    await row.trigger("click");
    expect(navigate).toHaveBeenCalledWith("/about?comment=5");
  });

  it("shows how many threads are on this page in the toolbar", async () => {
    const { wrapper } = await panel();
    expect(wrapper.get("[data-slot=comment-toolbar-list]").attributes("aria-label")).toBe("Comment list, 3 on this page");
  });
});

describe("parts without a layer", () => {
  it("throws a coded error when a part has no comments state", () => {
    expect(() => mount(CommentList, { global })).toThrowError(expect.objectContaining({ code: "UI_R0002" }));
  });
});

describe("shadow DOM and keys", () => {
  it("does not toggle comment mode for a key typed in an input inside a shadow root", async () => {
    const { wrapper } = await layer();
    const host = document.createElement("div");
    document.body.append(host);
    const input = host.attachShadow({ mode: "open" }).appendChild(document.createElement("input"));

    input.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, composed: true, key: "c" }));
    await flushPromises();
    expect(wrapper.get("[data-slot=comment-layer]").attributes("data-active")).toBeUndefined();

    press("c");
    await flushPromises();
    expect(wrapper.get("[data-slot=comment-layer]").attributes("data-active")).toBe("true");
  });

  it("looks for composers with text in the shadow root that holds the layer", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const shadow = host.attachShadow({ mode: "open" });
    const mount_ = document.createElement("div");
    shadow.append(mount_);
    const { client } = setup();
    const wrapper = mount(CommentLayer, { attachTo: mount_, global, props: { client, subject: pricing } });
    mounted.push(wrapper);
    await vi.waitFor(() => expect(client.status).toBe("ready"));

    press("c");
    await flushPromises();
    await wrapper.get("[data-slot=comment-layer-overlay]").trigger("pointerdown", { button: 0, clientX: 150, clientY: 120 });
    await wrapper.get("[data-slot=comment-layer-overlay]").trigger("pointerup", { button: 0, clientX: 150, clientY: 120 });
    await flushPromises();
    await textarea(wrapper).setValue("Typed in a shadow root");

    press("Escape", {}, document.body);
    await flushPromises();
    expect(composer(wrapper).attributes("data-shake")).toBe("shake");
    expect(wrapper.get("[data-slot=comment-layer]").attributes("data-active")).toBe("true");
  });

  it("ignores a key that repeats", async () => {
    const { wrapper } = await layer();
    press("c", { repeat: true });
    await flushPromises();
    expect(wrapper.get("[data-slot=comment-layer]").attributes("data-active")).toBeUndefined();
  });

  it("matches the hotkey without regard to case on both sides", async () => {
    const { wrapper } = await layer([], { hotkey: "C" });
    press("c");
    await flushPromises();
    expect(wrapper.get("[data-slot=comment-layer]").attributes("data-active")).toBe("true");
    press("C");
    await flushPromises();
    expect(wrapper.get("[data-slot=comment-layer]").attributes("data-active")).toBeUndefined();
  });
});

describe("placing a pin", () => {
  it("drops the pin on pointer up, and not when the pointer moved like a scroll", async () => {
    const { wrapper } = await layer();
    press("c");
    await flushPromises();
    const overlay = wrapper.get("[data-slot=comment-layer-overlay]");

    await overlay.trigger("pointerdown", { button: 0, clientX: 150, clientY: 120 });
    expect(pinComposer(wrapper).exists()).toBe(false);
    await overlay.trigger("pointerup", { button: 0, clientX: 150, clientY: 190 });
    await flushPromises();
    expect(pinComposer(wrapper).exists()).toBe(false);

    await overlay.trigger("pointerdown", { button: 0, clientX: 150, clientY: 120 });
    await overlay.trigger("pointercancel");
    await overlay.trigger("pointerup", { button: 0, clientX: 150, clientY: 120 });
    await flushPromises();
    expect(pinComposer(wrapper).exists()).toBe(false);

    await overlay.trigger("pointerdown", { button: 0, clientX: 150, clientY: 120 });
    await overlay.trigger("pointerup", { button: 0, clientX: 152, clientY: 121 });
    await flushPromises();
    expect(pinComposer(wrapper).exists()).toBe(true);
  });

  it("starts a comment on the focused element with Enter in comment mode", async () => {
    const { client, wrapper } = await layer();
    target.focus();
    press("Enter", {}, target);
    await flushPromises();
    expect(wrapper.find("[data-slot=comment-composer]").exists()).toBe(false);

    press("c");
    await flushPromises();
    press("Enter", {}, target);
    await flushPromises();
    await textarea(wrapper).setValue("Keyboard comment");
    await textarea(wrapper).trigger("keydown", { key: "Enter" });
    await vi.waitFor(() => expect(client.threads).toHaveLength(1));
    expect(client.threads[0]!.anchor).toEqual({ kind: "element", selector: "#cta", x: 500, y: 500 });
  });

  it("comments on the whole page from the toolbar", async () => {
    const { client, wrapper } = await layer();
    expect(wrapper.find("[data-slot=comment-toolbar-page]").exists()).toBe(false);
    await wrapper.get("[data-slot=comment-toolbar-mode]").trigger("click");
    await flushPromises();
    expect(wrapper.find("[data-slot=comment-pin-number]").exists()).toBe(false);
    await textarea(wrapper).setValue("About the whole page");
    await textarea(wrapper).trigger("keydown", { key: "Enter" });
    await vi.waitFor(() => expect(client.threads).toHaveLength(1));
    expect(client.threads[0]!.anchor).toEqual({ kind: "page" });
    await flushPromises();
    expect(wrapper.find("[data-slot=comment-pin]").exists()).toBe(false);
  });
});

describe("draft state", () => {
  it("keeps a draft when the parent re-renders with an equal subject object", async () => {
    const { client } = setup();
    const tick = ref(0);
    const wrapper = mount(
      defineComponent({
        setup: () => () => {
          void tick.value;
          return h(CommentLayer, { client, subject: { id: "/pricing", kind: "page" } });
        },
      }),
      { attachTo: document.body, global },
    );
    mounted.push(wrapper);
    await vi.waitFor(() => expect(client.status).toBe("ready"));
    await drop(wrapper);
    await textarea(wrapper).setValue("Do not lose me");

    tick.value++;
    await flushPromises();
    expect((wrapper.get("textarea").element as HTMLTextAreaElement).value).toBe("Do not lose me");
  });

  it("drops the draft when the page really changes", async () => {
    const { client } = setup();
    const page = ref("/pricing");
    const wrapper = mount(
      defineComponent({ setup: () => () => h(CommentLayer, { client, subject: { id: page.value, kind: "page" } }) }),
      { attachTo: document.body, global },
    );
    mounted.push(wrapper);
    await vi.waitFor(() => expect(client.status).toBe("ready"));
    await drop(wrapper);
    expect(pinComposer(wrapper).exists()).toBe(true);

    page.value = "/about";
    await flushPromises();
    expect(pinComposer(wrapper).exists()).toBe(false);
  });
});

describe("thread actions", () => {
  const message = thread(1).messages[0]!;

  function pending() {
    let finish!: () => void;
    let fail!: (error: Error) => void;
    const promise = new Promise<void>((resolve, reject) => {
      finish = resolve;
      fail = reject;
    });
    return { fail, finish, promise };
  }

  it("keeps the reply and shows the error when sending fails, and clears it after success", async () => {
    const onReply = vi.fn().mockRejectedValueOnce(new Error("Offline.")).mockResolvedValueOnce(undefined);
    const wrapper = mount(CommentThread, { attachTo: document.body, global, props: { onReply, thread: thread(1), user: ana } });
    mounted.push(wrapper);
    const field = wrapper.get("textarea");

    await field.setValue("Please answer");
    await field.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect((field.element as HTMLTextAreaElement).value).toBe("Please answer");
    expect(wrapper.get("[data-slot=comment-composer-error]").text()).toBe("Offline.");

    await field.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(onReply).toHaveBeenCalledTimes(2);
    expect((field.element as HTMLTextAreaElement).value).toBe("");
    expect(wrapper.find("[data-slot=comment-composer-error]").exists()).toBe(false);
  });

  it("does not send twice while the first send is on its way", async () => {
    const first = pending();
    const onReply = vi.fn().mockReturnValue(first.promise);
    const wrapper = mount(CommentThread, { attachTo: document.body, global, props: { onReply, thread: thread(1), user: ana } });
    mounted.push(wrapper);
    const field = wrapper.get("textarea");

    await field.setValue("Once");
    await field.trigger("keydown", { key: "Enter" });
    await field.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(onReply).toHaveBeenCalledTimes(1);
    expect(wrapper.get("[data-slot=comment-composer]").attributes("data-busy")).toBe("true");

    first.finish();
    await flushPromises();
    expect((field.element as HTMLTextAreaElement).value).toBe("");
  });

  it("keeps text typed while a reply is being sent", async () => {
    const request = pending();
    const onReply = vi.fn().mockReturnValue(request.promise);
    const wrapper = mount(CommentThread, { attachTo: document.body, global, props: { onReply, thread: thread(1), user: ana } });
    mounted.push(wrapper);
    const field = wrapper.get("textarea");
    await field.setValue("First reply");
    await field.trigger("keydown", { key: "Enter" });
    await field.setValue("Second thought");
    request.finish();
    await flushPromises();
    expect(onReply).toHaveBeenCalledWith("First reply", [], []);
    expect(field.element).toHaveProperty("value", "Second thought");
  });

  function modelThread(onReply: (body: string, mentions: string[], files: File[]) => Promise<void> | void, draft = { files: [] as File[], mentions: [] as string[], reply: "" }) {
    const reply = ref(draft.reply);
    const mentions = ref(draft.mentions);
    const files = ref(draft.files);
    const wrapper = mount(defineComponent(() => () => h(CommentThread, {
      files: files.value,
      mentions: mentions.value,
      onReply: (body: string, ids: string[], list: File[]) => onReply(body, ids, list),
      "onUpdate:files": (value: File[]) => (files.value = value),
      "onUpdate:mentions": (value: string[]) => (mentions.value = value),
      "onUpdate:reply": (value: string) => (reply.value = value),
      people: [ben],
      reply: reply.value,
      thread: thread(1),
      user: ana,
    })), { attachTo: document.body, global });
    mounted.push(wrapper);
    return { files, mentions, reply, wrapper };
  }

  it("shows the reply model in the box and updates it when the reader types", async () => {
    const { reply, wrapper } = modelThread(vi.fn());
    const field = wrapper.get("textarea");
    reply.value = "From the app";
    await nextTick();
    expect(field.element).toHaveProperty("value", "From the app");

    await field.setValue("Typed");
    expect(reply.value).toBe("Typed");
  });

  it("sends the draft of the models with its mentions and files", async () => {
    const file = new File(["x"], "shot.png", { type: "image/png" });
    const onReply = vi.fn();
    const { files, mentions, reply, wrapper } = modelThread(onReply, { files: [file], mentions: ["ben"], reply: "See @Ben Soto" });
    await wrapper.get("textarea").trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(onReply).toHaveBeenCalledWith("See @Ben Soto", ["ben"], [file]);
    expect(reply.value).toBe("");
    expect(mentions.value).toEqual([]);
    expect(files.value).toEqual([]);
  });

  it.each(["files", "mentions"])("keeps in-place changes to bound %s while a reply is being sent", async (model) => {
    const request = pending();
    const onReply = vi.fn().mockReturnValue(request.promise);
    const { files, mentions, reply, wrapper } = modelThread(onReply, { files: [], mentions: ["ben"], reply: "See @Ben Soto" });
    const nextFile = new File(["x"], "next.png", { type: "image/png" });
    await wrapper.get("textarea").trigger("keydown", { key: "Enter" });
    expect(onReply).toHaveBeenCalledWith("See @Ben Soto", ["ben"], []);

    if (model === "files") files.value.push(nextFile);
    else mentions.value.splice(0, 1, "ana");
    request.finish();
    await flushPromises();

    expect(files.value).toEqual(model === "files" ? [nextFile] : []);
    expect(mentions.value).toEqual(model === "mentions" ? ["ana"] : ["ben"]);
    expect(reply.value).toBe("See @Ben Soto");
  });

  it("starts an unbound thread from defaultReply and clears it after onReply succeeds", async () => {
    const onReply = vi.fn().mockResolvedValue(undefined);
    const wrapper = mount(CommentThread, { attachTo: document.body, global, props: { defaultReply: "Saved draft", onReply, thread: thread(1), user: ana } });
    mounted.push(wrapper);
    const field = wrapper.get("textarea");
    expect(field.element).toHaveProperty("value", "Saved draft");

    await field.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(onReply).toHaveBeenCalledWith("Saved draft", [], []);
    expect(field.element).toHaveProperty("value", "");
  });

  it("lets the app clear the models while onReply is pending, and keeps what is typed next", async () => {
    const request = pending();
    let models: ReturnType<typeof modelThread> | undefined;
    const onReply = vi.fn(() => {
      models!.reply.value = "";
      return request.promise;
    });
    models = modelThread(onReply, { files: [], mentions: [], reply: "Pasted" });
    const field = models.wrapper.get("textarea");
    await field.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(onReply).toHaveBeenCalledWith("Pasted", [], []);
    expect(field.element).toHaveProperty("value", "");

    await field.setValue("Next one");
    request.finish();
    await flushPromises();
    expect(models.reply.value).toBe("Next one");
    expect(field.element).toHaveProperty("value", "Next one");
  });

  it("keeps text typed while an edit is being saved", async () => {
    const request = pending();
    const onEdit = vi.fn().mockReturnValue(request.promise);
    const wrapper = mount(CommentReply, { attachTo: document.body, global, props: { editable: true, message, onEdit } });
    mounted.push(wrapper);
    await wrapper.get("[aria-label=Edit]").trigger("click");
    const field = wrapper.get("textarea");
    await field.setValue("First edit");
    await field.trigger("keydown", { key: "Enter" });
    await field.setValue("Second edit");
    request.finish();
    await flushPromises();
    expect(wrapper.get("textarea").element).toHaveProperty("value", "Second edit");
  });

  it.each(["Close", "Resolve"])("protects a dirty reply from %s", async (action) => {
    const { wrapper, client } = await layer([thread(1)]);
    await wrapper.get("[data-slot=comment-pin]").trigger("click");
    const field = wrapper.get("[data-slot=comment-thread] textarea");
    await field.setValue("Unsent reply");
    await wrapper.get(`[aria-label=${action}]`).trigger("click");
    await flushPromises();
    expect(wrapper.get("[data-slot=comment-thread] textarea").element).toHaveProperty("value", "Unsent reply");
    expect(client.threads[0]?.status).toBe("open");
  });

  it.each(["Close", "Resolve"])("protects a dirty edit from %s", async (action) => {
    const { wrapper, client } = await layer([thread(1)]);
    await wrapper.get("[data-slot=comment-pin]").trigger("click");
    await wrapper.get("[aria-label=Edit]").trigger("click");
    await wrapper.get("[data-variant=edit] textarea").setValue("Unsent edit");
    await wrapper.get(`[aria-label=${action}]`).trigger("click");
    await flushPromises();
    expect(wrapper.get("[data-variant=edit] textarea").element).toHaveProperty("value", "Unsent edit");
    expect(client.threads[0]?.status).toBe("open");
  });

  it("closes the edit box only after the edit was saved", async () => {
    const save = pending();
    const onEdit = vi.fn().mockReturnValueOnce(save.promise);
    const wrapper = mount(CommentReply, { attachTo: document.body, global, props: { editable: true, message, onEdit } });
    mounted.push(wrapper);
    await wrapper.get("[aria-label=Edit]").trigger("click");
    const editor = wrapper.get("textarea");
    await editor.setValue("Changed");
    await editor.trigger("keydown", { key: "Enter" });
    await editor.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(wrapper.find("textarea").exists()).toBe(true);

    save.fail(new Error("Not saved."));
    await flushPromises();
    expect(wrapper.find("textarea").exists()).toBe(true);
    expect((wrapper.get("textarea").element as HTMLTextAreaElement).value).toBe("Changed");
    expect(wrapper.get("[data-slot=comment-composer-error]").text()).toBe("Not saved.");

    onEdit.mockResolvedValueOnce(undefined);
    await wrapper.get("textarea").trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(wrapper.find("textarea").exists()).toBe(false);
  });

  it("puts host actions between Copy link and Delete thread and asks before deleting", async () => {
    const onCopyLink = vi.fn();
    const onDeleteThread = vi.fn();
    const onSelect = vi.fn();
    const wrapper = mount(CommentThread, {
      attachTo: document.body,
      props: { menu: [{ label: "Open in app", onSelect }], onCopyLink, onDeleteThread, thread: thread(1), user: ana },
      slots: { actions: () => h("button", "Accept") },
    });
    mounted.push(wrapper);
    const more = wrapper.get('[aria-label="More actions"]');
    expect(wrapper.get("[data-slot=comment-thread-actions]").text()).toBe("Accept");
    async function select(index: number) {
      await more.trigger("keydown", { key: "ArrowDown" });
      await flushPromises();
      const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
      expect(items.map(item => item.textContent)).toEqual(["Copy link", "Open in app", "Delete thread"]);
      items[index]!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      items[index]!.click();
      await flushPromises();
    }
    await select(0);
    expect(onCopyLink).toHaveBeenCalledOnce();
    await select(1);
    expect(onSelect).toHaveBeenCalledOnce();
    const draft = wrapper.get("textarea");
    await draft.setValue("Keep this draft");
    await select(2);
    expect(document.querySelector('[aria-label="Delete this thread?"]')).toBeNull();
    expect(onDeleteThread).not.toHaveBeenCalled();
    expect(draft.element.value).toBe("Keep this draft");
    expect(wrapper.get('[role="alert"]').text()).toBe("Send or clear your draft before deleting this thread.");
    await draft.setValue("");
    await select(2);
    const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Delete this thread?"]')!;
    expect(dialog.textContent).toContain("The comment and every reply to it go away for everyone.");
    expect(onDeleteThread).not.toHaveBeenCalled();
    const confirm = [...dialog.querySelectorAll("button")].find(button => button.textContent === "Delete thread")!;
    confirm.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    confirm.click();
    confirm.click();
    await flushPromises();
    expect(onDeleteThread).toHaveBeenCalledOnce();
    expect(wrapper.emitted("close")).toBeUndefined();
  });

  it("shows More actions only for available actions and checks deletion against the first message", async () => {
    const item = thread(1);
    item.messages.push(thread(2).messages[0]!);
    const wrapper = mount(CommentThread, { attachTo: document.body, props: { thread: item, user: ana } });
    mounted.push(wrapper);
    const more = () => wrapper.find('[aria-label="More actions"]').exists();
    expect(more()).toBe(false);
    await wrapper.setProps({ onDeleteThread: vi.fn(), can: (action, { message }) => action === "delete" && message?.id === "message-2" });
    expect(more()).toBe(false);
    await wrapper.setProps({ can: (action, { message }) => action === "delete" && message?.id === "message-1" });
    expect(more()).toBe(true);
    await wrapper.setProps({ readOnly: true });
    expect(more()).toBe(false);
    await wrapper.setProps({ menu: [{ label: "Open in app", onSelect: vi.fn() }] });
    expect(more()).toBe(true);
    await wrapper.setProps({ preview: true });
    expect(more()).toBe(false);
  });

  it("asks before it deletes the first message, which deletes the thread", async () => {
    const onDelete = vi.fn().mockResolvedValue(undefined);
    const wrapper = mount(CommentThread, { attachTo: document.body, global, props: { onDelete, thread: thread(1), user: ana } });
    mounted.push(wrapper);

    await wrapper.get("[aria-label=Delete]").trigger("click");
    expect(onDelete).not.toHaveBeenCalled();
    const confirm = wrapper.get("[data-slot=comment-reply-confirm]");
    await confirm.findAll("button").find((button) => button.text() === "Cancel")!.trigger("click");
    expect(wrapper.find("[data-slot=comment-reply-confirm]").exists()).toBe(false);

    await wrapper.get("[aria-label=Delete]").trigger("click");
    await wrapper.get("[data-slot=comment-reply-confirm]").findAll("button").find((button) => button.text() === "Delete thread")!.trigger("click");
    await flushPromises();
    expect(onDelete).toHaveBeenCalledWith("message-1");
  });

  it("shows a failed Resolve", async () => {
    const onResolve = vi.fn().mockRejectedValue(new Error("Not allowed."));
    const wrapper = mount(CommentThread, { attachTo: document.body, global, props: { onResolve, thread: thread(1), user: ana } });
    mounted.push(wrapper);
    await wrapper.get("[aria-label=Resolve]").trigger("click");
    await flushPromises();
    expect(wrapper.get("[data-slot=comment-composer-error]").text()).toBe("Not allowed.");
  });

  it("drops the mention of a person whose @name is gone from an edited message", async () => {
    const onEdit = vi.fn().mockResolvedValue(undefined);
    const withMention = { ...message, author: ana, body: "Hi @Ben Soto and @Ana Ruiz", mentions: ["ben", "ana"] };
    const wrapper = mount(CommentReply, {
      attachTo: document.body,
      global,
      props: { editable: true, message: withMention, onEdit, people: [ana, ben] },
    });
    mounted.push(wrapper);
    await wrapper.get("[aria-label=Edit]").trigger("click");
    const editor = wrapper.get("textarea");

    await editor.setValue("Hi @Ana Ruiz only");
    await editor.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(onEdit).toHaveBeenCalledWith("message-1", "Hi @Ana Ruiz only", ["ana"]);
  });

  it("keeps an existing mention on an unchanged edit even when its name is not known", async () => {
    const onEdit = vi.fn().mockResolvedValue(undefined);
    const wrapper = mount(CommentReply, {
      attachTo: document.body,
      global,
      props: { editable: true, message: { ...message, body: "Hi @Cleo", mentions: ["cleo"] }, onEdit },
    });
    mounted.push(wrapper);
    await wrapper.get("[aria-label=Edit]").trigger("click");
    await wrapper.get("textarea").trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(onEdit).toHaveBeenCalledWith("message-1", "Hi @Cleo", ["cleo"]);
  });
});

describe("accessibility", () => {
  it("moves the focus into an opened thread and back to its pin when it closes", async () => {
    const { wrapper } = await layer([thread(1)]);
    const pin = wrapper.get("[data-slot=comment-pin]");
    await pin.trigger("click");
    await flushPromises();
    const dialog = wrapper.get("[data-slot=comment-thread]:not([data-preview])");
    expect(document.activeElement).toBe(dialog.element);

    press("Escape");
    await flushPromises();
    expect(wrapper.find("[data-slot=comment-thread]:not([data-preview])").exists()).toBe(false);
    expect(document.activeElement).toBe(wrapper.get("[data-slot=comment-pin]").element);
  });

  it("does not take the focus back when the reader went elsewhere", async () => {
    const { wrapper } = await layer([thread(1)]);
    await wrapper.get("[data-slot=comment-pin]").trigger("click");
    await flushPromises();
    const other = document.createElement("input");
    document.body.append(other);
    other.focus();

    await wrapper.get("[aria-label=Close]").trigger("click");
    await flushPromises();
    expect(document.activeElement).toBe(other);
  });

  it("wires the mention list to the box with combobox attributes", async () => {
    const { wrapper } = await layer();
    await drop(wrapper);
    const field = textarea(wrapper);
    expect(field.attributes("aria-expanded")).toBeUndefined();

    await field.setValue("@b");
    await vi.waitFor(() => expect(wrapper.find("[data-slot=comment-composer-mentions]").exists()).toBe(true));
    await flushPromises();
    const list = wrapper.get("[data-slot=comment-composer-mentions]");
    const option = wrapper.get("[data-slot=comment-composer-mention]");
    expect(field.attributes()).toMatchObject({
      "aria-activedescendant": option.attributes("id"),
      "aria-autocomplete": "list",
      "aria-controls": list.attributes("id"),
      "aria-expanded": "true",
      role: "combobox",
    });

    await field.trigger("keydown", { key: "Escape" });
    await flushPromises();
    expect(field.attributes("aria-expanded")).toBe("false");
    expect(field.attributes("aria-controls")).toBeUndefined();
  });

  it("names a pin by its number, its author, and the start of the comment", async () => {
    const long = "word ".repeat(40);
    const { wrapper } = await layer([thread(3, { author: ben, messages: [{ ...thread(3).messages[0]!, author: ben, body: long }], status: "resolved" })], {});
    await wrapper.get("[data-slot=comment-toolbar-list]").trigger("click");
    await wrapper.findAll("[data-slot=comment-filter]").find((button) => button.text().startsWith("Resolved"))!.trigger("click");
    const label = wrapper.get("[data-slot=comment-pin]").attributes("aria-label")!;
    expect(label.startsWith("Comment 3 by Ben Soto: word word")).toBe(true);
    expect(label.endsWith("…, resolved")).toBe(true);
    expect(label.length).toBeLessThan(100);
  });
});

describe("links and layout", () => {
  it.each(["/a/..//evil.example/x", "/..//evil.example/x", "/a/%2e%2e//evil.example/x", "/%2e.//evil.example/x"])("keeps normalized links on the application origin: %s", async (id) => {
    const { client } = setup([thread(1, { subject: { id, kind: "page" } })]);
    const wrapper = mount(defineComponent({
      setup() {
        const comments = useComments({ client, subject: pricing, location: () => ({ href: "http://app.test/pricing", origin: "http://app.test", search: "" }) });
        comments.scope.value = "site";
        return () => h(CommentList, { comments });
      },
    }), { attachTo: document.body, global });
    mounted.push(wrapper);
    await vi.waitFor(() => expect(client.status).toBe("ready"));
    await flushPromises();
    const href = wrapper.find("[data-slot=comment-list-item]").attributes("href");
    expect(new URL(href!, "http://app.test").origin).toBe("http://app.test");
  });

  it("builds links from subjectUrl for subjects that are not pages", async () => {
    const doc = { id: "docs/intro", kind: "content" };
    const { client } = setup([thread(1, { subject: doc }), thread(2)]);
    const wrapper = mount(
      defineComponent({
        setup() {
          const comments = useComments({
            client,
            location: () => ({ href: "http://app.test/pricing", origin: "http://app.test", search: "" }),
            subject: pricing,
            subjectUrl: (subject) => (subject.kind === "content" ? `/docs/${subject.id.split("/")[1]}` : undefined),
          });
          comments.scope.value = "site";
          return () => h(CommentList, { comments });
        },
      }),
      { attachTo: document.body, global },
    );
    mounted.push(wrapper);
    await vi.waitFor(() => expect(client.status).toBe("ready"));
    await flushPromises();
    expect(wrapper.findAll("[data-slot=comment-list-item]").map((row) => row.attributes("href"))).toEqual(["/docs/intro?comment=1", "/pricing?comment=2"]);
  });

  it("opens the thread again when history navigation changes the comment parameter", async () => {
    let search = "";
    const { client } = setup([thread(1), thread(2)]);
    const wrapper = mount(
      defineComponent({
        setup() {
          const comments = useComments({
            client,
            location: () => ({ href: `http://app.test/pricing${search}`, origin: "http://app.test", search }),
            subject: pricing,
          });
          return () => h(CommentLayer, { comments });
        },
      }),
      { attachTo: document.body, global },
    );
    mounted.push(wrapper);
    await vi.waitFor(() => expect(client.status).toBe("ready"));
    await flushPromises();
    expect(wrapper.find("[data-slot=comment-thread]:not([data-preview])").exists()).toBe(false);

    search = "?comment=2";
    window.dispatchEvent(new Event("popstate"));
    await flushPromises();
    expect(wrapper.get("[data-slot=comment-thread]:not([data-preview])").attributes("aria-label")).toBe("Comment 2");
  });

  it("follows its element when a class or style change moves it", async () => {
    const { wrapper } = await layer([thread(1)]);
    expect(wrapper.get("[data-slot=comment-layer-item]").attributes("style")).toContain("left: 200px");

    rect.left = 300;
    target.setAttribute("class", "moved");
    await vi.waitFor(() => expect(wrapper.get("[data-slot=comment-layer-item]").attributes("style")).toContain("left: 400px"));
    rect.left = 100;
  });

  it("follows layout changes from attributes such as details.open", async () => {
    const details = document.createElement("details");
    document.querySelector("main")!.prepend(details);
    const { wrapper } = await layer([thread(1)]);
    rect.left = 300;
    try {
      details.setAttribute("open", "");
      await vi.waitFor(() => expect(wrapper.get("[data-slot=comment-layer-item]").attributes("style")).toContain("left: 400px"));
    } finally {
      rect.left = 100;
    }
  });

  it("follows mutations inside the configured shadow root", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = '<button id="cta">Buy</button>';
    target = root.querySelector("button")!;
    const { client } = setup([thread(1)]);
    const wrapper = mount(defineComponent({ setup() {
      const comments = useComments({ client, subject: pricing, root });
      return () => h(CommentLayer, { comments });
    } }), { attachTo: document.body, global });
    mounted.push(wrapper);
    await vi.waitFor(() => expect(client.status).toBe("ready"));
    await flushPromises();
    expect(wrapper.get("[data-slot=comment-layer-item]").attributes("style")).toContain("left: 200px");
    rect.left = 300;
    try {
      target.before(document.createElement("p"));
      await vi.waitFor(() => expect(wrapper.get("[data-slot=comment-layer-item]").attributes("style")).toContain("left: 400px"));
    } finally {
      rect.left = 100;
    }
  });

  it("reveals and observes a replacement element at the same position", async () => {
    const observe = vi.fn();
    const unobserve = vi.fn();
    vi.spyOn(globalThis, "ResizeObserver").mockImplementation(class {
      disconnect = vi.fn();
      observe = observe;
      unobserve = unobserve;
    });
    const { client } = setup([thread(1)]);
    let comments!: ReturnType<typeof useComments>;
    const wrapper = mount(defineComponent({
      setup() {
        comments = useComments({ client, subject: pricing });
        return () => h(CommentLayer, { comments });
      },
    }), { attachTo: document.body, global });
    mounted.push(wrapper);
    await vi.waitFor(() => expect(client.status).toBe("ready"));
    await flushPromises();
    const previous = target;
    expect(observe).toHaveBeenCalledWith(previous);

    target = document.createElement("button");
    target.id = "cta";
    target.textContent = "Buy";
    previous.replaceWith(target);
    const scroll = vi.spyOn(target, "scrollIntoView");
    comments.measure();
    await flushPromises();

    await wrapper.get("[data-slot=comment-toolbar-list]").trigger("click");
    await wrapper.get("[data-slot=comment-list-item]").trigger("click");
    expect(scroll).toHaveBeenCalledWith({ block: "center" });
    const position = comments.positions.value.get("thread-1");
    expect(position && !position.detached && position.element).toBe(target);
    expect(unobserve).toHaveBeenCalledWith(previous);
    expect(observe).toHaveBeenCalledWith(target);
  });

  it("hides the pin of an element that a scroll container clips", async () => {
    document.body.innerHTML = `<main><div id="list" style="overflow: auto"><button id="cta">Buy</button></div></main>`;
    target = document.getElementById("cta")!;
    const list = document.getElementById("list")!;
    const rects = new Map<Element, typeof rect>([[list, { height: 100, left: 0, top: 0, width: 400 }], [target, rect]]);
    vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
      const box = rects.get(this) ?? { height: 0, left: 0, top: 0, width: 0 };
      return { ...box, bottom: box.top + box.height, right: box.left + box.width, toJSON: () => box, x: box.left, y: box.top };
    });
    rects.set(target, { height: 40, left: 100, top: 60, width: 200 });
    const { wrapper } = await layer([thread(1)]);
    expect(wrapper.find("[data-slot=comment-pin]").exists()).toBe(true);

    rects.set(target, { height: 40, left: 100, top: 400, width: 200 });
    window.dispatchEvent(new Event("scroll"));
    await vi.waitFor(() => expect(wrapper.find("[data-slot=comment-pin]").exists()).toBe(false));
  });
});


describe("review regressions", () => {
  it("preserves new-comment text changed during a pending send and lets it be sent", async () => {
    const { wrapper, transport, client } = await layer();
    const gate = deferred<void>();
    const create = transport.create.bind(transport);
    vi.spyOn(transport, "create").mockImplementationOnce(async input => {
      await gate.promise;
      return create(input);
    });
    await drop(wrapper);
    await textarea(wrapper).setValue("First comment");
    await textarea(wrapper).trigger("keydown", { key: "Enter" });
    await textarea(wrapper).setValue("Second thought");
    gate.resolve();
    await flushPromises();
    expect(textarea(wrapper).element).toHaveProperty("value", "Second thought");
    expect(composer(wrapper).attributes("data-busy")).toBeUndefined();
    await textarea(wrapper).trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(client.threads.map(entry => entry.messages[0]?.body)).toEqual(["First comment", "Second thought"]);
  });

  it.each(["reply", "edit"])("protects an unsent %s when the active pin is clicked", async variant => {
    const { wrapper } = await layer([thread(1)]);
    const pin = wrapper.get("[data-slot=comment-pin]");
    await pin.trigger("click");
    if (variant === "edit") await wrapper.get("[aria-label=Edit]").trigger("click");
    const field = wrapper.get(variant === "edit" ? "[data-variant=edit] textarea" : "[data-slot=comment-thread] textarea");
    await field.setValue("Keep this text");
    await pin.trigger("click");
    expect(wrapper.find("[data-slot=comment-thread]").exists()).toBe(true);
    expect(field.element.isConnected).toBe(true);
    expect(field.element).toHaveProperty("value", "Keep this text");
  });

  it.each(["reply", "edit"])("keeps the %s composer mounted when its anchor clips and returns", async variant => {
    const main = document.querySelector("main")!;
    main.style.overflow = "auto";
    let clipped = false;
    vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
      const box = this === target ? rect : this === main ? { left: 0, top: 0, width: 400, height: clipped ? 50 : 200 } : { left: 0, top: 0, width: 0, height: 0 };
      return { ...box, bottom: box.top + box.height, right: box.left + box.width, toJSON: () => box, x: box.left, y: box.top };
    });
    const { wrapper } = await layer([thread(1)]);
    await wrapper.get("[data-slot=comment-pin]").trigger("click");
    if (variant === "edit") await wrapper.get("[aria-label=Edit]").trigger("click");
    const field = wrapper.get(variant === "edit" ? "[data-variant=edit] textarea" : "[data-slot=comment-thread] textarea");
    await field.setValue("Keep while scrolling");
    clipped = true;
    window.dispatchEvent(new Event("scroll"));
    await vi.waitFor(() => expect(wrapper.find("[data-floating=true]").exists()).toBe(true));
    expect(field.element.isConnected).toBe(true);
    expect(field.element).toHaveProperty("value", "Keep while scrolling");
    clipped = false;
    window.dispatchEvent(new Event("scroll"));
    await vi.waitFor(() => expect(wrapper.find("[data-floating=true]").exists()).toBe(false));
    expect(field.element.isConnected).toBe(true);
    expect(field.element).toHaveProperty("value", "Keep while scrolling");
  });

  it.each(["", "@be "])("discards a mention lookup after the query changes to %j", async value => {
    const { wrapper, transport, client } = await layer();
    const request = deferred<CommentUser[]>();
    vi.spyOn(transport, "users").mockReturnValue(request.promise);
    await drop(wrapper);
    const field = textarea(wrapper);
    await field.setValue("@be");
    await field.setValue(value);
    request.resolve([ben]);
    await flushPromises();
    expect(wrapper.find("[data-slot=comment-composer-mentions]").exists()).toBe(false);
    await field.setValue("Ready");
    await field.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(client.threads[0]?.messages[0]?.body).toBe("Ready");
  });

  it("closes deleted threads and restores focus to the toolbar", async () => {
    const { wrapper } = await layer([thread(1)]);
    await vi.waitFor(() => expect(wrapper.find("[data-slot=comment-pin]").exists()).toBe(true));
    await wrapper.get("[data-slot=comment-pin]").trigger("click");
    await wrapper.get("[aria-label=Delete]").trigger("click");
    await wrapper.get("[data-slot=comment-reply-confirm]").findAll("button").find(button => button.text() === "Delete thread")!.trigger("click");
    await flushPromises();
    expect(wrapper.find("[data-slot=comment-thread]:not([data-preview])").exists()).toBe(false);
    expect(document.activeElement).toBe(wrapper.get("[data-slot=comment-toolbar-mode]").element);
  });
});

describe("comment boundaries", () => {
  it.each(["reply", "thread"])("hides actions without persistence handlers in a %s", async kind => {
    const wrapper = kind === "reply"
      ? mount(CommentReply, { attachTo: document.body, global, props: { editable: true, message: thread(1).messages[0]! } })
      : mount(CommentThread, { attachTo: document.body, global, props: { thread: thread(1), user: ana } });
    mounted.push(wrapper);
    expect(wrapper.find("[aria-label=Edit]").exists()).toBe(false);
    expect(wrapper.find("[aria-label=Delete]").exists()).toBe(false);
  });

  it("preserves unresolved mentions on an unchanged thread edit", async () => {
    const item = thread(1);
    item.messages[0]!.body = "Ask @Cleo";
    item.messages[0]!.mentions = ["cleo"];
    const onEdit = vi.fn();
    const wrapper = mount(CommentThread, { attachTo: document.body, global, props: { thread: item, user: ana, onEdit } });
    mounted.push(wrapper);
    await wrapper.get("[aria-label=Edit]").trigger("click");
    await wrapper.get("[data-variant=edit] textarea").trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(onEdit).toHaveBeenCalledWith("message-1", "Ask @Cleo", ["cleo"]);
  });

  it.each(["keyboard", "pointer"])("closes the mention menu after a %s caret move", async kind => {
    const { wrapper } = await layer([], { users: async () => [ben] });
    await drop(wrapper);
    const field = textarea(wrapper);
    await field.setValue("@be");
    await vi.waitFor(() => expect(wrapper.find("[data-slot=comment-composer-mentions]").exists()).toBe(true));
    (field.element as HTMLTextAreaElement).setSelectionRange(2, 2);
    await field.trigger(kind === "keyboard" ? "keyup" : "click", { key: "ArrowLeft" });
    expect(wrapper.find("[data-slot=comment-composer-mentions]").exists()).toBe(false);
    expect(field.element).toHaveProperty("value", "@be");
  });

  it.each(["draft", "reply", "edit"])("protects an unsent %s before keyboard navigation to another page", async kind => {
    const navigate = vi.fn();
    const { wrapper } = await layer([thread(1), thread(2, { subject: about })], { navigate });
    await wrapper.get("[data-slot=comment-toolbar-list]").trigger("click");
    await wrapper.findAll("[data-slot=comment-list-scope]")[1]!.trigger("click");
    await flushPromises();
    if (kind === "draft") await drop(wrapper);
    else {
      await wrapper.get("[data-slot=comment-pin]").trigger("click");
      if (kind === "edit") await wrapper.get("[aria-label=Edit]").trigger("click");
    }
    const selector = kind === "edit" ? "[data-variant=edit] textarea" : "textarea";
    await wrapper.get(selector).setValue("Keep this text");
    const link = wrapper.findAll("[data-slot=comment-list-item]").find(row => row.attributes("href") === "/about?comment=2")!;
    (link.element as HTMLElement).focus();
    await link.trigger("click", { detail: 0 });
    await flushPromises();
    expect(navigate).not.toHaveBeenCalled();
    expect(wrapper.get(selector).element).toHaveProperty("value", "Keep this text");
    expect(document.activeElement).toBe(wrapper.get(selector).element);
    await wrapper.get(selector).setValue("");
    await link.trigger("click", { detail: 0 });
    expect(navigate).toHaveBeenCalledWith("/about?comment=2");
  });

  it("keeps a reply until a submit handler is available", async () => {
    const wrapper = mount(CommentThread, { attachTo: document.body, global, props: { thread: thread(1), user: ana } });
    mounted.push(wrapper);
    const field = wrapper.get("textarea");
    await field.setValue("Please answer");
    await field.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(field.element).toHaveProperty("value", "Please answer");
    const onReply = vi.fn().mockResolvedValue(undefined);
    await wrapper.setProps({ onReply });
    await field.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(onReply).toHaveBeenCalledWith("Please answer", [], []);
    expect(field.element).toHaveProperty("value", "");
  });

  it.each([
    { body: "Hi @Anna", mentions: [] },
    { body: "Hi @Ann_1", mentions: [] },
    { body: "Hi @Année", mentions: [] },
    { body: "Hi @Ann!", mentions: ["ann"] },
    { body: "(@Ann)", mentions: ["ann"] },
    { body: "Hi @Ann", mentions: ["ann"] },
  ])("matches complete mention tokens in $body", async ({ body, mentions }) => {
    const onEdit = vi.fn().mockResolvedValue(undefined);
    const message = { ...thread(1).messages[0]!, body: "Hi @Ann", mentions: ["ann"] };
    const wrapper = mount(CommentReply, {
      attachTo: document.body,
      global,
      props: { editable: true, message, onEdit, people: [{ id: "ann", name: "Ann" }] },
    });
    mounted.push(wrapper);
    await wrapper.get("[aria-label=Edit]").trigger("click");
    await wrapper.get("textarea").setValue(body);
    await flushPromises();
    await wrapper.get("textarea").trigger("keydown", { key: "Escape" });
    await wrapper.get("textarea").trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(onEdit).toHaveBeenCalledWith("message-1", body, mentions);
  });

  it("remeasures shadow-root mutations and follows a reactive root", async () => {
    const firstHost = document.createElement("section");
    const secondHost = document.createElement("section");
    document.body.append(firstHost, secondHost);
    const first = firstHost.attachShadow({ mode: "open" });
    const second = secondHost.attachShadow({ mode: "open" });
    first.innerHTML = '<button id="cta">Buy</button>';
    second.innerHTML = '<button id="cta">Buy</button>';
    target = first.querySelector("button")!;
    const root = ref<ParentNode>(first);
    const { client } = setup([thread(1)]);
    const wrapper = mount(defineComponent({
      setup() {
        const comments = useComments({ client, root, subject: pricing });
        return () => h(CommentLayer, { comments });
      },
    }), { attachTo: document.body, global });
    mounted.push(wrapper);
    try {
      await vi.waitFor(() => expect(client.status).toBe("ready"));
      await flushPromises();
      expect(wrapper.get("[data-slot=comment-layer-item]").attributes("style")).toContain("left: 200px");
      rect.left = 300;
      first.prepend(document.createElement("div"));
      await vi.waitFor(() => expect(wrapper.get("[data-slot=comment-layer-item]").attributes("style")).toContain("left: 400px"));
      target = second.querySelector("button")!;
      rect.left = 500;
      root.value = second;
      await vi.waitFor(() => expect(wrapper.get("[data-slot=comment-layer-item]").attributes("style")).toContain("left: 600px"));
      rect.left = 700;
      second.prepend(document.createElement("div"));
      await vi.waitFor(() => expect(wrapper.get("[data-slot=comment-layer-item]").attributes("style")).toContain("left: 800px"));
    } finally {
      rect.left = 100;
    }
  });
});


it("gates thread actions independently, including moderation and owner edits without replies", async () => {
  const item = thread(1)
  item.messages.push({ ...item.messages[0]!, id: "other", author: ben })
  const onResolve = vi.fn().mockRejectedValue(new Error("Policy changed"))
  const wrapper = mount(CommentThread, { attachTo: document.body, global, props: {
    thread: item, user: ana, onEdit: vi.fn(), onDelete: vi.fn(), onReply: vi.fn(), onResolve,
    can: (action, { message }) => action === "resolve" || (action === "edit" ? message?.id === "message-1" : action === "delete" && message?.id === "other"),
  } })
  mounted.push(wrapper)
  const messages = wrapper.findAll("[data-slot=comment-reply]")
  expect(wrapper.find("textarea").exists()).toBe(false)
  expect(messages[0]!.find("[aria-label=Edit]").exists()).toBe(true)
  expect(messages[0]!.find("[aria-label=Delete]").exists()).toBe(false)
  expect(messages[1]!.find("[aria-label=Edit]").exists()).toBe(false)
  expect(messages[1]!.find("[aria-label=Delete]").exists()).toBe(true)
  await wrapper.get("[aria-label=Resolve]").trigger("click")
  await flushPromises()
  expect(wrapper.get("[role=alert]").text()).toBe("Policy changed")
  await wrapper.setProps({ can: action => action === "reply" })
  expect(wrapper.find("[aria-label=Resolve]").exists()).toBe(false)
  expect(wrapper.find("textarea").exists()).toBe(true)
  expect(wrapper.find("[aria-label=Edit]").exists()).toBe(false)
  expect(wrapper.find("[aria-label=Delete]").exists()).toBe(false)
  await wrapper.setProps({ readOnly: true })
  expect(wrapper.find("textarea").exists()).toBe(false)
})

describe("margin placement", () => {
  const setWidth = (width: number) => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
    window.dispatchEvent(new Event("resize"));
  };
  afterEach(() => setWidth(1024));
  const inMargin = "[data-slot=comment-layer-popover][data-margin=true]";

  it("shows each thread as a card in the margin and opens it there, with the reply box, not beside the pin", async () => {
    setWidth(1280);
    const reply = { ...thread(1).messages[0]!, body: "A reply", id: "message-1b" };
    const { client, wrapper } = await layer([thread(1, { messages: [...thread(1).messages, reply] })], { placement: "margin" });
    const card = wrapper.get("[data-slot=comment-margin] button[data-slot=comment-margin-card]");
    expect(card.text()).toContain("Comment 1");
    expect(card.text()).toContain("1 reply");

    await wrapper.get("[data-slot=comment-pin]").trigger("pointerenter");
    expect(wrapper.find("[data-preview]").exists()).toBe(false);

    await card.trigger("click");
    await flushPromises();
    expect(wrapper.find("[data-slot=comment-margin-card]").exists()).toBe(false);
    const open = wrapper.get(inMargin);
    expect(open.get("[data-slot=comment-card]").attributes()).toHaveProperty("data-docked");
    expect((open.element as HTMLElement).style.top).toBe(card.attributes("style")!.match(/top: ([\d.]+px)/)![1]);

    const field = open.get("[data-variant=reply] textarea");
    await field.setValue("Thanks");
    await field.trigger("keydown", { key: "Enter" });
    await vi.waitFor(() => expect(client.threads[0]!.messages).toHaveLength(3));
    await flushPromises();
    expect(wrapper.get(inMargin).findAll("[data-slot=comment-reply]")).toHaveLength(3);
  });

  it("opens a thread in the column from the pin too, and stacks the cards so none covers another", async () => {
    setWidth(1280);
    const { wrapper } = await layer([thread(1), thread(2)], { placement: "margin" });
    const cards = wrapper.findAll("[data-slot=comment-margin-card]");
    expect(cards).toHaveLength(2);
    const tops = cards.map((card) => Number.parseFloat((card.element as HTMLElement).style.top));
    expect(tops[1]! - tops[0]!).toBeGreaterThanOrEqual(72 + 8);

    await wrapper.findAll("[data-slot=comment-pin]")[0]!.trigger("click");
    await flushPromises();
    expect(wrapper.find(`${inMargin} [data-slot=comment-thread]`).exists()).toBe(true);
  });

  it("keeps the open card inside the screen, so its reply box is never below it", async () => {
    setWidth(1280);
    vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
      const box = this === target ? { ...rect, top: window.innerHeight - 60 } : { height: 0, left: 0, top: 0, width: 0 };
      return { ...box, bottom: box.top + box.height, right: box.left + box.width, toJSON: () => box, x: box.left, y: box.top };
    });
    const { wrapper } = await layer([thread(1)], { placement: "margin" });
    await wrapper.get("[data-slot=comment-pin]").trigger("click");
    await flushPromises();
    const top = Number.parseFloat((wrapper.get(inMargin).element as HTMLElement).style.top);
    expect(top + 420).toBeLessThanOrEqual(window.innerHeight - 8);
  });

  it("keeps an unsent reply when the screen narrows and the thread moves beside its pin, and back", async () => {
    setWidth(1280);
    const { wrapper } = await layer([thread(1)], { placement: "margin" });
    await wrapper.get("[data-slot=comment-pin]").trigger("click");
    await flushPromises();
    const field = wrapper.get(`${inMargin} [data-variant=reply] textarea`);
    await field.setValue("Keep this text");
    setWidth(600);
    await flushPromises();
    expect(wrapper.find(inMargin).exists()).toBe(false);
    expect(field.element.isConnected).toBe(true);
    expect(field.element).toHaveProperty("value", "Keep this text");
    setWidth(1280);
    await flushPromises();
    expect(wrapper.find(inMargin).exists()).toBe(true);
    expect(field.element.isConnected).toBe(true);
    expect(field.element).toHaveProperty("value", "Keep this text");
  });

  it("writes a new comment in the margin", async () => {
    setWidth(1280);
    const { wrapper } = await layer([], { placement: "margin" });
    await drop(wrapper);
    expect(wrapper.find(`${inMargin} [data-slot=comment-card][data-docked] [data-slot=comment-card-composer]`).exists()).toBe(true);
    expect(wrapper.find("[data-slot=comment-pin][data-draft=true]").exists()).toBe(true);
  });

  it("renders the server layout first, then moves into the margin on a wide screen", async () => {
    setWidth(1280);
    const { client } = setup();
    const app = () => createSSRApp({ render: () => h(CommentLayer, { client, subject: pricing, placement: "margin" }) });
    vi.stubGlobal("window", undefined);
    let html: string;
    try {
      html = await renderToString(app());
    }
    finally {
      vi.unstubAllGlobals();
    }
    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.append(container);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const instance = app();
    instance.mount(container);
    await nextTick();
    const mismatches = [...warn.mock.calls, ...error.mock.calls].flat().map(String).filter(line => /hydration/i.test(line));
    const margin = container.querySelector("[data-slot=comment-margin]");
    instance.unmount();
    expect(html).not.toContain("comment-margin");
    expect(mismatches).toEqual([]);
    expect(margin).not.toBeNull();
  });

  it("puts threads beside their pins on a narrow screen", async () => {
    setWidth(600);
    const { wrapper } = await layer([thread(1)], { placement: "margin" });
    expect(wrapper.find("[data-slot=comment-margin]").exists()).toBe(false);
    await wrapper.get("[data-slot=comment-pin]").trigger("click");
    expect(wrapper.find("[data-slot=comment-card]:not([data-docked]) [data-slot=comment-thread]").exists()).toBe(true);
  });
});

describe("drawing an area", () => {
  it("shows the area's corners and size while the drag lasts", async () => {
    const { wrapper } = await layer();
    press("c");
    await flushPromises();
    const overlay = wrapper.get("[data-slot=comment-layer-overlay]");
    await overlay.trigger("pointerdown", { button: 0, clientX: 110, clientY: 105, pointerType: "mouse" });
    await overlay.trigger("pointermove", { clientX: 210, clientY: 135, pointerType: "mouse" });
    const area = wrapper.get("[data-slot=comment-layer-area]");
    expect(area.findAll("[data-slot=comment-layer-area-handle]")).toHaveLength(4);
    expect(area.get("[data-slot=comment-layer-area-size]").text()).toBe("100 × 30");
    await overlay.trigger("pointerup", { button: 0, clientX: 210, clientY: 135, pointerType: "mouse" });
    await flushPromises();
    expect(wrapper.find("[data-slot=comment-layer-area-size]").exists()).toBe(false);
  });
});

describe("visibility", () => {
  afterEach(() => vi.useRealTimers());

  async function hiddenLayer(threads: CommentThreadModel[]) {
    const { client } = setup(threads);
    let state!: CommentsState;
    const Host = defineComponent({
      setup() {
        state = useComments({ client, subject: pricing, visibility: "hidden" });
        return () => h(CommentLayer, { comments: state });
      },
    });
    const wrapper = mount(Host, { attachTo: document.body, global });
    mounted.push(wrapper);
    await vi.waitFor(() => expect(client.status).toBe("ready"));
    await flushPromises();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    return { client, state, wrapper };
  }
  const pins = (wrapper: Page) => wrapper.findAll("[data-slot=comment-layer-item]:not([data-draft])").filter((item) => item.find("[data-slot=comment-pin]").exists()).map((item) => ({
    label: item.get("[data-slot=comment-pin]").attributes("aria-label"),
    leaving: item.attributes("data-leaving") === "true",
  }));

  it("shows a comment just sent for 2.5 seconds, then pops it out, and keeps the others hidden", async () => {
    const { client, state, wrapper } = await hiddenLayer([thread(1)]);
    expect(pins(wrapper)).toEqual([]);

    await drop(wrapper);
    expect(wrapper.find("[data-slot=comment-pin][data-draft=true]").exists()).toBe(true);
    await textarea(wrapper).setValue("New one");
    await textarea(wrapper).trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(client.threads).toHaveLength(2);
    const sent = client.threads.find((entry) => entry.id !== "thread-1")!;
    expect(pins(wrapper)).toEqual([{ label: expect.stringContaining(`Comment ${sent.n}`), leaving: false }]);
    expect(state.visibility.value).toBe("hidden");

    vi.advanceTimersByTime(2499);
    await flushPromises();
    expect(pins(wrapper)).toEqual([{ label: expect.stringContaining(`Comment ${sent.n}`), leaving: false }]);
    vi.advanceTimersByTime(1);
    await flushPromises();
    expect(pins(wrapper)).toEqual([{ label: expect.stringContaining(`Comment ${sent.n}`), leaving: true }]);
    expect(wrapper.get("[data-leaving=true]").attributes()).toHaveProperty("inert");
    vi.advanceTimersByTime(commentLeaveMs);
    await flushPromises();
    expect(pins(wrapper)).toEqual([]);
    expect(state.visibility.value).toBe("hidden");
  });

  it("stops the 2.5 seconds while the reader points at or focuses the pin, as a toast does", async () => {
    const { client, wrapper } = await hiddenLayer([]);
    await drop(wrapper);
    await textarea(wrapper).setValue("New one");
    await textarea(wrapper).trigger("keydown", { key: "Enter" });
    await flushPromises();
    const sent = client.threads[0]!;
    const shown = [{ label: expect.stringContaining(`Comment ${sent.n}`), leaving: false }];

    vi.advanceTimersByTime(2000);
    await wrapper.get("[data-slot=comment-pin]").trigger("pointerenter");
    vi.advanceTimersByTime(5000);
    await flushPromises();
    expect(pins(wrapper)).toEqual(shown);

    await wrapper.get("[data-slot=comment-pin]").trigger("pointerleave");
    vi.advanceTimersByTime(499);
    await flushPromises();
    expect(pins(wrapper)).toEqual(shown);
    await wrapper.get("[data-slot=comment-pin]").trigger("focus");
    vi.advanceTimersByTime(5000);
    await flushPromises();
    expect(pins(wrapper)).toEqual(shown);
    await wrapper.get("[data-slot=comment-pin]").trigger("blur");
    vi.advanceTimersByTime(1);
    await flushPromises();
    expect(pins(wrapper)).toEqual([{ label: expect.stringContaining(`Comment ${sent.n}`), leaving: true }]);
  });

  it("keeps the time stopped while the pin still has the pointer or the focus", async () => {
    const { client, wrapper } = await hiddenLayer([]);
    await drop(wrapper);
    await textarea(wrapper).setValue("New one");
    await textarea(wrapper).trigger("keydown", { key: "Enter" });
    await flushPromises();
    const shown = [{ label: expect.stringContaining(`Comment ${client.threads[0]!.n}`), leaving: false }];
    const pin = () => wrapper.get("[data-slot=comment-pin]");

    await pin().trigger("pointerenter");
    await pin().trigger("focus");
    await pin().trigger("pointerleave");
    vi.advanceTimersByTime(5000);
    await flushPromises();
    expect(pins(wrapper)).toEqual(shown);

    await pin().trigger("pointerenter");
    await pin().trigger("blur");
    vi.advanceTimersByTime(5000);
    await flushPromises();
    expect(pins(wrapper)).toEqual(shown);

    await pin().trigger("pointerleave");
    vi.advanceTimersByTime(2500);
    await flushPromises();
    expect(pins(wrapper).map(entry => entry.leaving)).toEqual([true]);
  });

  it("shows only the open thread, such as one opened from the list, and pops it out when it closes", async () => {
    const { state, wrapper } = await hiddenLayer([thread(1), thread(2)]);
    state.open("thread-2");
    await flushPromises();
    expect(pins(wrapper)).toEqual([{ label: expect.stringContaining("Comment 2"), leaving: false }]);
    expect([...state.shown.value]).toEqual(["thread-2"]);

    state.close();
    await flushPromises();
    expect(pins(wrapper)).toEqual([{ label: expect.stringContaining("Comment 2"), leaving: true }]);
    vi.advanceTimersByTime(commentLeaveMs);
    await flushPromises();
    expect(pins(wrapper)).toEqual([]);
    expect(state.visibility.value).toBe("hidden");
  });

  it("shows a thread replied to for a moment after it closes, and every thread again when all show", async () => {
    const { state, wrapper } = await hiddenLayer([thread(1), thread(2)]);
    state.open("thread-1");
    await state.reply("thread-1", "A reply");
    state.close();
    await flushPromises();
    expect([...state.shown.value]).toEqual(["thread-1"]);
    vi.advanceTimersByTime(2500);
    await flushPromises();
    expect([...state.shown.value]).toEqual([]);
    expect([...state.leaving.value]).toEqual(["thread-1"]);

    state.visibility.value = "all";
    await flushPromises();
    expect(pins(wrapper).map((pin) => pin.leaving)).toEqual([false, false]);
    expect(state.isShown("thread-2")).toBe(true);
  });

  it("gives the same list from the plain helper, for marks drawn elsewhere", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const visibility = createCommentVisibility({ visibility: "hidden" });
    const changes = vi.fn();
    visibility.subscribe(changes);
    visibility.open("open");
    visibility.flash("sent");
    expect(visibility.only).toEqual(["open", "sent"]);
    expect(visibility.isShown("other")).toBe(false);
    vi.advanceTimersByTime(2000);
    visibility.flash("sent");
    vi.advanceTimersByTime(2000);
    expect(visibility.only).toEqual(["open", "sent"]);
    vi.advanceTimersByTime(500);
    expect(visibility.only).toEqual(["open"]);
    expect(visibility.leaving).toEqual(["sent"]);
    vi.advanceTimersByTime(commentLeaveMs);
    expect(visibility.leaving).toEqual([]);
    expect(changes).toHaveBeenCalled();

    visibility.flash("held");
    vi.advanceTimersByTime(1000);
    visibility.hover("held");
    vi.advanceTimersByTime(10_000);
    expect(visibility.only).toEqual(["open", "held"]);
    visibility.flash("held");
    visibility.hover(null);
    vi.advanceTimersByTime(2499);
    expect(visibility.only).toEqual(["open", "held"]);
    vi.advanceTimersByTime(1);
    expect(visibility.only).toEqual(["open"]);

    visibility.set("all");
    expect(visibility.only).toEqual([]);
    expect(visibility.isShown("other")).toBe(true);
    visibility.flash("ignored");
    expect(visibility.only).toEqual([]);
    visibility.stop();
  });
});
