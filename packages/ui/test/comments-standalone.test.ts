// @vitest-environment happy-dom

import { createCommentsClient, type CommentUser } from "@vite-hub/comments/client";
import { createMemoryTransport } from "@vite-hub/comments/testing";
import { flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h, shallowRef } from "vue";
import { CommentThread } from "../src/components/comment-thread.ts";
import { ViteHubButton, ViteHubDropdownMenu, ViteHubModal } from "../src/standalone/parts.ts";
import { type useComments } from "../src/headless/comments.ts";
import { mentionPlugin, splitMentions } from "../src/internal/comment-mentions.ts";
import { Markdown } from "../src/standalone/markdown.ts";
import { RelativeTime } from "../src/standalone/relative-time.ts";
import { provideRelativeNow } from "../src/headless/relative-time.ts";
import { commentAuthor as ana, makeCommentThread, mountCommentsState } from "./support/comments.ts";
import { mountTest } from "./support/dom.ts";

const sofia: CommentUser = { id: "sofia", name: "Sofía Benítez" };

afterEach(() => {
  document.body.innerHTML = "";
  getSelection()?.removeAllRanges();
});

describe("splitMentions", () => {
  it("cuts text at whole names, with the rule of the Markdown mention plugin", () => {
    const people = [{ id: "ana", name: "Ana" }, { id: "ana-ruiz", name: "Ana Ruiz" }, { id: "sofia", name: "Sofía Benítez" }];
    expect(splitMentions("@Ana Ruiz and (@Sofía Benítez), not mail@Ana or @Anabel", people)).toEqual([
      { id: "ana-ruiz", name: "Ana Ruiz" },
      " and (",
      { id: "sofia", name: "Sofía Benítez" },
      "), not mail@Ana or @Anabel",
    ]);
    expect(splitMentions("No people", [])).toEqual(["No people"]);
  });
});

describe("the standalone Markdown", () => {
  it("renders the mention chips of the comment parts, and keeps `@` in code", () => {
    const Chip = defineComponent({
      props: { label: { default: "", type: String }, user: { default: "", type: String } },
      setup: props => () => h("span", { "data-slot": "comment-mention", "data-user": props.user }, `@${props.label}`),
    });
    const wrapper = mountTest(Markdown, {
      props: {
        components: { "comment-mention": Chip },
        plugins: [mentionPlugin([{ id: "sofia", name: "Sofía Benítez" }])],
        value: "**@Sofía Benítez** look at `@Sofía Benítez`\n\nSee https://vitehub.dev",
      },
    });
    const chips = wrapper.findAll('[data-slot="comment-mention"]');
    expect(chips.map(chip => [chip.text(), chip.attributes("data-user")])).toEqual([["@Sofía Benítez", "sofia"]]);
    expect(wrapper.find("strong [data-slot='comment-mention']").exists()).toBe(true);
    expect(wrapper.find("code").text()).toBe("@Sofía Benítez");
    expect(wrapper.find("a").attributes()).toMatchObject({ href: "https://vitehub.dev", rel: "noopener noreferrer" });
    expect(wrapper.findAll("p")).toHaveLength(2);
  });
});

describe("the standalone RelativeTime", () => {
  it("renders a native title once mounted, respects plain, and keeps custom attrs", async () => {
    const now = Date.parse("2026-11-04T12:00:00Z");
    const wrapper = mountTest(defineComponent({
      setup() {
        provideRelativeNow(shallowRef(now));
        return () => h("div", [
          h(RelativeTime, { at: "2026-11-02T09:30:00Z", "data-slot": "comment-reply-time" }),
          h(RelativeTime, { at: "2026-11-02T09:30:00Z", plain: true }),
          h(RelativeTime, { at: "unknown" }),
        ]);
      },
    }));
    await flushPromises();
    const times = wrapper.findAll("time");
    expect(times).toHaveLength(3);
    expect(times[0]!.attributes("data-slot")).toBe("comment-reply-time");
    expect(times[0]!.attributes("datetime")).toBe("2026-11-02T09:30:00Z");
    expect(times[0]!.text()).toBe("2 days ago");
    expect(times[0]!.attributes("title")).toContain("2026");
    expect(times[1]!.attributes("title")).toBeUndefined();
    expect(times[2]!.text()).toBe("unknown");
  });
});

it("navigates More actions in a shadow root and confirms deletion there", async () => {
  const shadow = document.body.appendChild(document.createElement("div")).attachShadow({ mode: "open" });
  const onSelect = vi.fn();
  const onDeleteThread = vi.fn();
  const wrapper = mountTest(CommentThread, {
    attachTo: shadow.appendChild(document.createElement("div")),
    global: { stubs: { Markdown, ViteHubButton, ViteHubDropdownMenu, ViteHubModal } },
    props: {
      menu: [{ label: "Open in app", onSelect }],
      onCopyLink: vi.fn(),
      onDeleteThread,
      thread: makeCommentThread(1, { id: "a", createdAt: 1, updatedAt: 1, messages: [{ attachments: [], author: ana, body: "Hello", createdAt: 1, id: "m", mentions: [], threadId: "a" }] }),
      user: ana,
    },
  });
  const more = wrapper.get<HTMLButtonElement>('[aria-label="More actions"]');
  const menu = wrapper.get<HTMLElement>('[role="menu"][popover="auto"]').element;
  expect(more.attributes("popovertarget")).toBe(menu.id);
  const toggle = (newState: string) => menu.dispatchEvent(Object.assign(new Event("toggle"), { newState }));
  menu.showPopover = () => { toggle("open"); };
  menu.hidePopover = () => { toggle("closed"); };
  const key = (key: string) => shadow.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key }));
  more.element.focus();
  key("ArrowDown");
  expect(shadow.activeElement?.textContent).toBe("Copy link");
  key("End");
  expect(shadow.activeElement?.textContent).toBe("Delete thread");
  key("Home");
  key("ArrowDown");
  expect(shadow.activeElement?.textContent).toBe("Open in app");
  shadow.activeElement!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  expect(onSelect).toHaveBeenCalledOnce();
  expect(shadow.activeElement).toBe(more.element);
  key("ArrowUp");
  key("Escape");
  expect(shadow.activeElement).toBe(more.element);
  key("ArrowDown");
  key("ArrowUp");
  shadow.activeElement!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  await flushPromises();
  const nativeDialog = () => shadow.querySelector<HTMLDialogElement>('dialog[open][aria-label="Delete this thread?"]');
  const cancel = new Event("cancel", { cancelable: true });
  nativeDialog()!.dispatchEvent(cancel);
  await flushPromises();
  expect(cancel.defaultPrevented).toBe(true);
  expect(nativeDialog()).toBeNull();
  expect(onDeleteThread).not.toHaveBeenCalled();
  key("ArrowDown");
  key("ArrowUp");
  shadow.activeElement!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  await flushPromises();
  const dialog = nativeDialog()!;
  expect(onDeleteThread).not.toHaveBeenCalled();
  const confirm = [...dialog.querySelectorAll("button")].find(button => button.textContent === "Delete thread")!;
  confirm.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, composed: true }));
  confirm.click();
  await flushPromises();
  expect(onDeleteThread).toHaveBeenCalledOnce();
  expect(wrapper.emitted("close")).toBeUndefined();
  expect(dialog.open).toBe(false);
  expect(shadow.activeElement).toBe(more.element);
});

describe("useComments", () => {
  function withState(options: Partial<Parameters<typeof useComments>[0]> = {}) {
    const client = createCommentsClient({ transport: createMemoryTransport({ threads: [], user: ana, users: [ana] }), user: ana });
    return mountCommentsState(client, () => h("div"), { hotkey: false, ...options }).state();
  }

  it("knows the people that the app passes, so their mentions get names", () => {
    const known = shallowRef<CommentUser[]>([]);
    const state = withState({ people: known });
    expect(state.people.value.map(person => person.id)).toEqual(["ana"]);
    known.value = [sofia];
    expect(state.people.value.map(person => person.id)).toEqual(["sofia", "ana"]);
  });

  it("enters comment mode when the selection is no longer on the page", () => {
    const state = withState();
    const paragraph = document.createElement("p");
    paragraph.textContent = "Removed by a router";
    document.body.append(paragraph);
    getSelection()!.selectAllChildren(paragraph);
    paragraph.remove();
    expect(() => state.enter()).not.toThrow();
    expect(state.active.value).toBe(true);
    expect(state.draft.value).toBeNull();
  });
});
