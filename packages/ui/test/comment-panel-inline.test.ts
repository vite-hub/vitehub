// @vitest-environment happy-dom

import { createCommentsClient, type CommentThread as CommentThreadModel } from "@vite-hub/comments/client";
import { createMemoryTransport } from "@vite-hub/comments/testing";
import { flushPromises } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import { defineComponent, h, shallowRef } from "vue";
import { CommentPanel, type CommentSource, useComments } from "../src/index.ts";
import { commentAuthor as ana, commentGlobal as global, commentSubject as pricing, makeCommentThread as thread } from "./support/comments.ts";
import { mountTest, useBodyCleanup } from "./support/dom.ts";

async function panel(props: Record<string, unknown> = {}) {
  useBodyCleanup();
  const comments = createCommentsClient({ transport: createMemoryTransport({ threads: [thread(1), thread(2), thread(3)], user: ana, users: [ana] }), user: ana });
  const wrapper = mountTest(CommentPanel, { attachTo: document.body, global, props: { client: comments, subject: pricing, ...props } });
  await vi.waitFor(() => expect(comments.status).toBe("ready"));
  await flushPromises();
  return { comments, wrapper };
}

describe("CommentPanel inline", () => {
  it("expands a thread in its row, keeps the other rows, and collapses it again", async () => {
    const { wrapper } = await panel({ inline: true });
    const items = () => wrapper.findAll("[data-slot=comment-panel-items] > li");
    const rows = () => wrapper.findAll("[data-slot=comment-panel-item]").map(row => row.attributes("data-thread-id"));
    const row = (id: string) => wrapper.get(`[data-slot=comment-panel-item][data-thread-id="${id}"]`);
    expect(rows()).toEqual(["thread-1", "thread-2", "thread-3"]);

    await row("thread-2").trigger("click");
    await flushPromises();
    expect(wrapper.get("[data-slot=comment-panel]").attributes("data-view")).toBe("list");
    expect(wrapper.emitted("update:thread")).toEqual([["thread-2"]]);
    expect(items()).toHaveLength(3);
    expect(items()[1]!.find("[data-slot=comment-thread]").exists()).toBe(true);
    expect(wrapper.findAll("[data-slot=comment-thread]")).toHaveLength(1);
    expect(rows()).toEqual(["thread-1", "thread-3"]);
    expect(wrapper.find("[aria-label='Back to comments']").exists()).toBe(false);
    expect(wrapper.find("[data-slot=comment-panel-composer]").exists()).toBe(true);

    await row("thread-3").trigger("click");
    await flushPromises();
    expect(rows()).toEqual(["thread-1", "thread-2"]);
    expect(items()[2]!.find("[data-slot=comment-thread]").exists()).toBe(true);

    await wrapper.get("[data-slot=comment-thread] [aria-label=Close]").trigger("click");
    await flushPromises();
    expect(wrapper.find("[data-slot=comment-thread]").exists()).toBe(false);
    expect(rows()).toEqual(["thread-1", "thread-2", "thread-3"]);
    expect(wrapper.emitted("update:thread")?.at(-1)).toEqual([null]);
    expect(document.activeElement?.getAttribute("data-thread-id")).toBe("thread-3");
  });

  it("keeps the thread id on every list item, so an app can scroll to the open one", async () => {
    const { wrapper } = await panel({ inline: true, thread: "thread-2" });
    const items = () => wrapper.findAll("[data-slot=comment-panel-items] > li").map(item => item.attributes("data-thread-id"));
    expect(items()).toEqual(["thread-1", "thread-2", "thread-3"]);
    expect(wrapper.get('li[data-thread-id="thread-2"]').find("[data-slot=comment-thread]").exists()).toBe(true);
  });

  it("leaves the list items without a thread id when not inline", async () => {
    const { wrapper } = await panel();
    expect(wrapper.findAll("[data-slot=comment-panel-items] > li").map(item => item.attributes("data-thread-id"))).toEqual([undefined, undefined, undefined]);
  });

  it("keeps a resolved thread open in its row until it is closed", async () => {
    const { comments, wrapper } = await panel({ inline: true });
    await wrapper.get('[data-slot=comment-panel-item][data-thread-id="thread-1"]').trigger("click");
    await flushPromises();
    await wrapper.get("[data-slot=comment-thread] [aria-label=Resolve]").trigger("click");
    await vi.waitFor(() => expect(comments.threads.find(item => item.id === "thread-1")?.status).toBe("resolved"));
    await flushPromises();
    expect(wrapper.get("[data-slot=comment-panel-items] > li:first-child").find("[data-slot=comment-thread]").exists()).toBe(true);
    expect(wrapper.emitted("update:thread")).toEqual([["thread-1"]]);

    await wrapper.get("[data-slot=comment-thread] [aria-label=Close]").trigger("click");
    await flushPromises();
    expect(wrapper.findAll("[data-slot=comment-panel-item]").map(row => row.attributes("data-thread-id"))).toEqual(["thread-2", "thread-3"]);
    expect(document.activeElement?.getAttribute("data-thread-id")).toBe("thread-2");
  });

  it("shows a thread that is open although its status is not the filter", async () => {
    const { wrapper } = await panel({ inline: true, status: "resolved", thread: "thread-1" });
    expect(wrapper.get("[data-slot=comment-panel-items] > li").find("[data-slot=comment-thread]").exists()).toBe(true);
  });

  it("closes the open thread when the filter changes, and keeps it when a draft is unsent", async () => {
    const { wrapper } = await panel({ inline: true });
    const resolvedFilter = () => wrapper.findAll("button").find(button => button.text().startsWith("Resolved"))!;
    await wrapper.get('[data-slot=comment-panel-item][data-thread-id="thread-1"]').trigger("click");
    await flushPromises();
    await wrapper.get("[data-slot=comment-thread] [data-variant=reply] textarea").setValue("Not sent yet");
    await flushPromises();
    await resolvedFilter().trigger("click");
    await flushPromises();
    expect(wrapper.emitted("update:status")).toBeUndefined();
    expect(wrapper.find("[data-slot=comment-thread]").exists()).toBe(true);

    await wrapper.get("[data-slot=comment-thread] [data-variant=reply] textarea").setValue("");
    await flushPromises();
    await resolvedFilter().trigger("click");
    await flushPromises();
    expect(wrapper.emitted("update:status")).toEqual([["resolved"]]);
    expect(wrapper.emitted("update:thread")?.at(-1)).toEqual([null]);
    expect(wrapper.find("[data-slot=comment-thread]").exists()).toBe(false);
    expect(wrapper.find("[data-slot=comment-panel-empty]").exists()).toBe(true);
  });

  it("keeps the open thread when another row is clicked while a reply is unsent", async () => {
    const { wrapper } = await panel({ inline: true });
    await wrapper.get('[data-slot=comment-panel-item][data-thread-id="thread-1"]').trigger("click");
    await flushPromises();
    await wrapper.get("[data-slot=comment-thread] [data-variant=reply] textarea").setValue("Not sent yet");
    await flushPromises();
    await wrapper.get('[data-slot=comment-panel-item][data-thread-id="thread-2"]').trigger("click");
    await flushPromises();
    expect(wrapper.emitted("select")).toHaveLength(1);
    expect(wrapper.get("[data-slot=comment-panel-items] > li:first-child").find("[data-slot=comment-thread]").exists()).toBe(true);
  });

  it("replies and resolves from the inline thread", async () => {
    const { comments, wrapper } = await panel({ inline: true, thread: "thread-1" });
    const open = () => wrapper.get("[data-slot=comment-panel-items] > li:first-child [data-slot=comment-thread]");
    await open().get("[data-variant=reply] textarea").setValue("A reply");
    await open().get("[data-variant=reply] textarea").trigger("keydown", { key: "Enter" });
    await vi.waitFor(() => expect(comments.threads.find(item => item.id === "thread-1")?.messages.map(message => message.body)).toEqual(["Comment 1", "A reply"]));
    expect(wrapper.findAll("[data-slot=comment-panel-item]")).toHaveLength(2);
    await vi.waitFor(() => expect((open().get("[data-variant=reply] textarea").element as HTMLTextAreaElement).value).toBe(""));

    await open().get("[aria-label=Resolve]").trigger("click");
    await vi.waitFor(() => expect(comments.threads.find(item => item.id === "thread-1")?.status).toBe("resolved"));
    expect(wrapper.findAll("[data-slot=comment-panel-item]").map(row => row.attributes("data-thread-id"))).toEqual(["thread-2", "thread-3"]);
  });

  it("marks the rows as collapsed only when inline", async () => {
    const { wrapper } = await panel({ inline: true });
    expect(wrapper.findAll("[data-slot=comment-panel-item]").map(row => row.attributes("aria-expanded"))).toEqual(["false", "false", "false"]);
    await wrapper.setProps({ inline: false });
    expect(wrapper.findAll("[data-slot=comment-panel-item]").map(row => row.attributes("aria-expanded"))).toEqual([undefined, undefined, undefined]);
  });

  it("closes the open thread when it goes away, and focuses the row that took its place", async () => {
    const { comments, wrapper } = await panel({ inline: true });
    await wrapper.get('[data-slot=comment-panel-item][data-thread-id="thread-2"]').trigger("click");
    await flushPromises();
    expect(wrapper.get("[data-slot=comment-thread]").element).toBe(document.activeElement);
    await comments.delete({ threadId: "thread-2" });
    await flushPromises();
    expect(wrapper.find("[data-slot=comment-thread]").exists()).toBe(false);
    expect(wrapper.emitted("update:thread")?.at(-1)).toEqual([null]);
    expect(document.activeElement?.getAttribute("data-thread-id")).toBe("thread-3");
  });

  it("focuses the checked filter when closing a thread empties the list", async () => {
    const { comments, wrapper } = await panel({ inline: true, status: "resolved", thread: "thread-1", "onUpdate:thread": (id: string | null) => wrapper.setProps({ thread: id }) });
    expect(comments.threads.filter(item => item.status === "resolved")).toHaveLength(0);
    await wrapper.get("[data-slot=comment-thread] [aria-label=Close]").trigger("click");
    await flushPromises();
    expect(wrapper.find("[data-slot=comment-panel-empty]").exists()).toBe(true);
    expect(document.activeElement?.textContent).toMatch(/^Resolved/);
  });

  it("keeps the unsent reply when the open thread gets its server id", async () => {
    const list = shallowRef<CommentThreadModel[]>([{ ...thread(1), id: "local-1", requestId: "r1" }, thread(2)]);
    const client = createCommentsClient({ transport: createMemoryTransport({ threads: [], user: ana, users: [ana] }), user: ana });
    const Host = defineComponent({
      setup() {
        const state = useComments({ client, hotkey: false, subject: pricing });
        return () => h(CommentPanel, { comments: { ...state, threads: list }, inline: true });
      },
    });
    useBodyCleanup();
    const wrapper = mountTest(Host, { attachTo: document.body, global });
    await flushPromises();
    await wrapper.get('[data-slot=comment-panel-item][data-thread-id="local-1"]').trigger("click");
    await flushPromises();
    const reply = () => wrapper.get("[data-slot=comment-thread] [data-variant=reply] textarea");
    await reply().setValue("Not sent yet");
    const before = reply().element;
    list.value = [{ ...thread(1), requestId: "r1" }, thread(2)];
    await flushPromises();
    expect(reply().element).toBe(before);
    expect((reply().element as HTMLTextAreaElement).value).toBe("Not sent yet");
  });

  it("keeps the source chips as they are while the open thread has an unsent reply", async () => {
    const sources: CommentSource[] = [{ id: "github", label: "GitHub" }, { id: "drop", label: "Drop" }];
    const { wrapper } = await panel({ inline: true, sources });
    await wrapper.get('[data-slot=comment-panel-item][data-thread-id="thread-1"]').trigger("click");
    await flushPromises();
    await wrapper.get("[data-slot=comment-thread] [data-variant=reply] textarea").setValue("Not sent yet");
    await flushPromises();
    await wrapper.get("[data-slot=comment-panel-source]").trigger("click");
    expect(wrapper.emitted("update:activeSources")).toBeUndefined();
    await wrapper.get("[data-slot=comment-thread] [data-variant=reply] textarea").setValue("");
    await flushPromises();
    await wrapper.get("[data-slot=comment-panel-source]").trigger("click");
    expect(wrapper.emitted("update:activeSources")).toEqual([[["drop"]]]);
  });

  it("opens the thread in place of the list without inline", async () => {
    const { wrapper } = await panel({ thread: "thread-1" });
    expect(wrapper.get("[data-slot=comment-panel]").attributes("data-view")).toBe("thread");
    expect(wrapper.find("[data-slot=comment-panel-items]").exists()).toBe(false);
  });
});

describe("CommentPanel unnumbered", () => {
  it("shows the number of each row unless unnumbered is set", async () => {
    const { wrapper } = await panel();
    expect(wrapper.findAll("[data-slot=comment-list-number]").map(number => number.text())).toEqual(["1", "2", "3"]);
    await wrapper.setProps({ unnumbered: true });
    expect(wrapper.find("[data-slot=comment-list-number]").exists()).toBe(false);
  });
});

describe("CommentPanel sources", () => {
  const sources: CommentSource[] = [
    { id: "github", label: "GitHub", icon: "i-lucide-github" },
    { id: "drop", label: "Drop", icon: defineComponent({ setup: () => () => h("svg", { "data-test": "mark" }) }) },
  ];

  it("renders no chips without sources", async () => {
    const { wrapper } = await panel();
    expect(wrapper.find("[data-slot=comment-panel-sources]").exists()).toBe(false);
  });

  it("renders a pressed chip for each source and toggles it", async () => {
    const { wrapper } = await panel({ sources });
    const chips = () => wrapper.findAll("[data-slot=comment-panel-source]");
    expect(wrapper.get("[data-slot=comment-panel-sources]").attributes("role")).toBe("group");
    expect(chips().map(chip => [chip.text(), chip.attributes("aria-pressed")])).toEqual([["GitHub", "true"], ["Drop", "true"]]);
    expect(chips()[0]!.attributes("icon")).toBe("i-lucide-github");
    expect(chips()[1]!.find("[data-test=mark]").exists()).toBe(true);

    await chips()[0]!.trigger("click");
    expect(wrapper.emitted("update:activeSources")).toEqual([[["drop"]]]);
    expect(chips().map(chip => chip.attributes("aria-pressed"))).toEqual(["false", "true"]);
    await chips()[0]!.trigger("click");
    expect(wrapper.emitted("update:activeSources")?.at(-1)).toEqual([["github", "drop"]]);
    expect(wrapper.findAll("[data-slot=comment-panel-item]")).toHaveLength(3);
  });

  it("starts from defaultActiveSources", async () => {
    const { wrapper } = await panel({ defaultActiveSources: ["github"], sources });
    expect(wrapper.findAll("[data-slot=comment-panel-source]").map(chip => chip.attributes("aria-pressed"))).toEqual(["true", "false"]);
  });

  it("follows v-model:active-sources", async () => {
    const { wrapper } = await panel({ activeSources: ["drop"], sources });
    const pressed = () => wrapper.findAll("[data-slot=comment-panel-source]").map(chip => chip.attributes("aria-pressed"));
    expect(pressed()).toEqual(["false", "true"]);
    await wrapper.findAll("[data-slot=comment-panel-source]")[1]!.trigger("click");
    expect(wrapper.emitted("update:activeSources")).toEqual([[[]]]);
    expect(pressed()).toEqual(["false", "true"]);
  });

  it("isolates panel composer keystrokes from list row renders and resets draft on subject switch", async () => {
    useBodyCleanup();
    const subject = shallowRef(pricing);
    const other = { kind: "page" as const, id: "/other" };
    const comments = createCommentsClient({
      transport: createMemoryTransport({ threads: [thread(1), thread(2), thread(3)], user: ana, users: [ana] }),
      user: ana,
    });
    let rowRenders = 0;
    const wrapper = mountTest(defineComponent({
      setup() {
        const state = useComments({ client: comments, subject: () => subject.value, user: () => ana });
        return () => h(CommentPanel, { comments: state }, {
          row: ({ thread: item }: { thread: CommentThreadModel }) => {
            rowRenders++;
            return h("span", item.id);
          },
        });
      },
    }), { attachTo: document.body, global });
    await vi.waitFor(() => expect(comments.status).toBe("ready"));
    await flushPromises();
    rowRenders = 0;

    const field = wrapper.get<HTMLTextAreaElement>("[data-slot=comment-panel-composer] textarea");
    await field.setValue("H");
    await field.setValue("Hello");
    await field.setValue("Hello world");
    expect(rowRenders).toBe(0);
    expect(field.element.value).toBe("Hello world");

    await wrapper.get("[data-slot=comment-panel-item]").trigger("click");
    await flushPromises();
    expect(wrapper.find("[data-slot=comment-panel-composer]").exists()).toBe(false);
    await wrapper.get("[aria-label='Back to comments']").trigger("click");
    await flushPromises();
    expect(wrapper.get<HTMLTextAreaElement>("[data-slot=comment-panel-composer] textarea").element.value).toBe("Hello world");

    subject.value = other;
    await flushPromises();
    expect(wrapper.get<HTMLTextAreaElement>("[data-slot=comment-panel-composer] textarea").element.value).toBe("");
  });
});
