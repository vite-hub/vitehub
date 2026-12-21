// @vitest-environment happy-dom

import {
  createCommentsClient,
  type CommentMessage,
  type CommentThread as CommentThreadModel,
  type CommentUser,
} from "@vite-hub/comments/client";
import { createMemoryTransport } from "@vite-hub/comments/testing";
import { createRpcTransport } from "@vite-hub/comments/rpc";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { defineComponent, h, ref, Teleport, type Component } from "vue";
import {
  CommentCardComposer,
  CommentComposer,
  CommentLayer,
  CommentPanel,
  CommentReply,
  CommentThread,
  CommentToolbar,
  CommentTrigger,
  commentIconPath,
  createViteHubUI,
  provideComments,
  useComments,
  type CommentRowSlotScope,
} from "../src/index.ts";
import { mentionQuery, rankPeople } from "../src/internal/comment-mentions.ts";
import { operationRpcRequest, operationRpcResponse } from "../../internal/test-utils/operation-rpc.ts"

const ana: CommentUser = { id: "ana", name: "Ana Ruiz" };
const ben: CommentUser = { id: "ben", name: "Ben Soto" };
const jose: CommentUser = { id: "jose", name: "José Ávila" };
const sofia: CommentUser = { id: "sofia", name: "Sofía Benítez" };
const pricing = { id: "/pricing", kind: "page" };

const ButtonStub = defineComponent({
  setup(_props, { attrs, slots }) {
    return () => h("button", { ...attrs, type: "button" }, slots.default?.() ?? (typeof attrs.label === "string" ? attrs.label : undefined));
  },
});
const ModalStub = defineComponent({ setup: (_props, { slots }) => () => slots.default?.() });
const global = { stubs: { ViteHubButton: ButtonStub, ViteHubIcon: defineComponent({ setup: () => () => h("span") }), ViteHubModal: ModalStub } };

const mounted: VueWrapper[] = [];

beforeEach(() => {
  let next = 0;
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:test/${++next}`);
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
});

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function message(id: string, patch: Partial<CommentMessage> = {}): CommentMessage {
  return { attachments: [], author: ana, body: "Comment", createdAt: 1_000, id, mentions: [], threadId: "thread-1", ...patch };
}

function thread(n: number, patch: Partial<CommentThreadModel> = {}): CommentThreadModel {
  const id = `thread-${n}`;
  return {
    anchor: { kind: "page" },
    author: ana,
    createdAt: 1_000,
    id,
    messages: [message(`message-${n}`, { body: `Comment ${n}`, threadId: id })],
    n,
    scope: "site",
    status: "open",
    subject: pricing,
    updatedAt: 1_000,
    ...patch,
  };
}

function client(threads: CommentThreadModel[] = []) {
  return createCommentsClient({ transport: createMemoryTransport({ threads, user: ana, users: [ana, ben, jose, sofia] }), user: ana });
}

function keep<T extends VueWrapper>(wrapper: T): T {
  mounted.push(wrapper);
  return wrapper;
}

function paste(field: Element, text: string, extra?: (data: DataTransfer) => void) {
  const data = new DataTransfer();
  data.setData("text/plain", text);
  extra?.(data);
  const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data });
  field.dispatchEvent(event);
  return event.defaultPrevented;
}

describe("comment paste", () => {
  it("leaves a paste handled by the host alone", async () => {
    const wrapper = keep(mount(CommentCardComposer, {
      attachTo: document.body,
      global,
      attrs: { onPasteCapture: (event: ClipboardEvent) => event.preventDefault() },
    }));
    paste(wrapper.get("textarea").element, "Already sent");
    await flushPromises();
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();
    expect(wrapper.emitted("submit")).toBeUndefined();
  });

  it("keeps edits and busy drafts manual", async () => {
    const wrapper = keep(mount(CommentComposer, { attachTo: document.body, global, props: { variant: "edit" } }));
    expect(paste(wrapper.get("textarea").element, "Revision")).toBe(false);
    await wrapper.setProps({ variant: "reply", busy: true });
    expect(paste(wrapper.get("textarea").element, "Another reply")).toBe(false);
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();
  });

  it("sends a relative file path but leaves a link next to it in the draft", async () => {
    const wrapper = keep(mount(CommentCardComposer, { attachTo: document.body, global }));
    const field = wrapper.get("textarea").element;
    expect(paste(field, "Check ./README.md and example.org/help")).toBe(false);
    expect(paste(field, "Check ../docs/README.md")).toBe(true);
    await flushPromises();
    expect(wrapper.emitted("submit")).toHaveLength(1);
  });

  it("hides a pasted reply during the save and restores it on failure", async () => {
    const save = Promise.withResolvers<void>();
    const onReply = vi.fn(() => save.promise);
    const wrapper = keep(mount(CommentThread, { attachTo: document.body, global, props: { onReply, thread: thread(1), user: ana } }));
    const field = wrapper.get("[data-variant=reply] textarea").element as HTMLTextAreaElement;
    const reply = "This reply wraps onto a second line";
    Object.assign(field.style, { lineHeight: "21px", paddingBottom: "0px", paddingTop: "0px" });
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(() => field.value ? 42 : 21);
    const composer = wrapper.get("[data-variant=reply]");
    expect(paste(field, reply)).toBe(true);
    await flushPromises();
    expect(field.readOnly).toBe(true);
    expect(field.value).toBe("");
    expect(composer.attributes("data-multiline")).toBeUndefined();
    expect(paste(field, "Another")).toBe(false);
    save.reject(new Error("Cannot save"));
    await flushPromises();
    expect(field.readOnly).toBe(false);
    expect(field.value).toBe(reply);
    expect(composer.attributes("data-multiline")).toBe("true");
    expect(onReply).toHaveBeenCalledTimes(1);
  });

  it("leaves links in the draft and submits replacement text without stale mentions", async () => {
    const wrapper = keep(mount(CommentCardComposer, {
      attachTo: document.body,
      global,
      props: { defaultValue: "@Ana Ruiz", defaultMentions: [ana.id], people: [ana] },
    }));
    const field = wrapper.get("textarea").element;
    field.select();
    expect(paste(field, "mailto:help@example.org")).toBe(false);
    expect(paste(field, "[See the guide](/docs/guide)")).toBe(false);
    expect(wrapper.emitted("submit")).toBeUndefined();
    expect(paste(field, " Fix the typo in index.ts ")).toBe(true);
    await flushPromises();
    expect(wrapper.emitted("submit")).toEqual([[{ body: "Fix the typo in index.ts", files: [], mentions: [] }]]);
  });
});

function withState(child: () => ReturnType<typeof h>, comments = client()) {
  return defineComponent({
    setup() {
      provideComments(useComments({ client: comments, subject: pricing }));
      return child;
    },
  });
}

function addFiles(wrapper: Pick<VueWrapper, "get">, files: File[]) {
  const input = wrapper.get("input[type=file]");
  Object.defineProperty(input.element, "files", { configurable: true, value: files });
  void input.trigger("change");
}

describe("mention ranking", () => {
  const people = [sofia, ben, jose, ana];

  it("puts names that start with the query first, then names with a later word that does", () => {
    expect(rankPeople(people, "be").map(person => person.id)).toEqual(["ben", "sofia"]);
  });

  it("ignores accents and case", () => {
    expect(rankPeople(people, "JOSE").map(person => person.id)).toEqual(["jose"]);
    expect(rankPeople(people, "avi").map(person => person.id)).toEqual(["jose"]);
  });

  it("uses the same case folding on Turkish hosts", () => {
    const lower = String.prototype.toLocaleLowerCase;
    vi.spyOn(String.prototype, "toLocaleLowerCase").mockImplementation(function (this: string) {
      return lower.call(this, "tr");
    });
    expect(rankPeople([{ id: "ibrahim", name: "İbrahim" }], "i").map(person => person.id)).toEqual(["ibrahim"]);
  });

  it("puts people of the conversation first in each group and leaves out the signed-in user", () => {
    expect(rankPeople(people, "", { participants: ["jose"], exclude: "ana" }).map(person => person.id)).toEqual(["jose", "sofia", "ben"]);
  });

  it("leaves out a finished mention, so the menu does not open again after a pick", () => {
    expect(rankPeople(people, "Ben Soto ")).toEqual([]);
  });

  it("reads a query with spaces, because names have them", () => {
    expect(mentionQuery("Hi @Ben S", 9)).toEqual({ query: "Ben S", start: 3 });
    expect(mentionQuery("mail@ben", 8)).toBeUndefined();
    expect(mentionQuery("Hi @Ben\nnext", 12)).toBeUndefined();
  });
});

describe("composer mentions", () => {
  it("shows names, usernames and agent identity and submits only the selected account", async () => {
    const people = [
      { id: "person", name: "River", username: "river" },
      { id: "bot", kind: "agent" as const, name: "River", username: "review-2" },
    ];
    const wrapper = keep(mount(CommentCardComposer, { attachTo: document.body, global, props: { people } }));
    const field = wrapper.get("textarea");
    await field.setValue("@riv");
    await flushPromises();
    expect(wrapper.findAll("[data-slot=comment-composer-mention-username]").map(item => item.text())).toEqual(["@river", "@review-2"]);
    expect(wrapper.findAll("[role=option]")[1]!.text()).toContain("Agent");
    await field.setValue("@rev");
    await flushPromises();
    expect(wrapper.get("[role=option]").text()).toContain("@review-2");
    await field.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(field.element).toHaveProperty("value", "@review-2 ");
    await field.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(wrapper.emitted("submit")).toEqual([[{ body: "@review-2", files: [], mentions: ["bot"] }]]);
  });

  it("finds people through the comments state when no users or people are given", async () => {
    const text = ref("");
    const wrapper = keep(mount(withState(() => h(CommentComposer, {
      autofocus: false,
      guard: false,
      modelValue: text.value,
      "onUpdate:modelValue": (value: string) => (text.value = value),
    })), { attachTo: document.body, global }));
    const field = wrapper.get("textarea");
    await field.setValue("Hi @be");
    await vi.waitFor(() => expect(wrapper.findAll("[data-slot=comment-composer-mention-name]").map(item => item.text())).toEqual(["Ben Soto", "Sofía Benítez"]));
    const listbox = wrapper.get("[role=listbox]");
    expect(field.attributes("aria-controls")).toBe(listbox.attributes("id"));
    expect(field.attributes("aria-activedescendant")).toBe(wrapper.findAll("[role=option]")[0]!.attributes("id"));

    await field.trigger("keydown", { key: "ArrowDown" });
    expect(field.attributes("aria-activedescendant")).toBe(wrapper.findAll("[role=option]")[1]!.attributes("id"));
    await field.trigger("keydown", { key: "Tab" });
    await flushPromises();
    expect(field.element).toHaveProperty("value", "Hi @Sofía Benítez ");
    expect(wrapper.findComponent(CommentComposer).emitted("update:mentions")?.at(-1)).toEqual([["sofia"]]);
  });

  it.each([
    ["@fp", "F.P. Silva"],
    ["@fp", "F. P. Silva"],
    ["@p.", "F. P. Silva"],
    ["@fp", "Dr. F. P. Silva"],
  ])("completes %s as %s and submits the selected id", async (query, name) => {
    const reviewer = { id: "reviewer", name };
    const wrapper = keep(mount(CommentCardComposer, { attachTo: document.body, global, props: { users: async () => [reviewer] } }));
    const field = wrapper.get("textarea");
    await field.setValue(query);
    await flushPromises();
    expect(wrapper.get("[role=option]").text()).toContain(name);
    await field.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(field.element).toHaveProperty("value", `@${name} `);
    expect(wrapper.emitted("submit")).toBeUndefined();
    await field.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(wrapper.emitted("submit")).toEqual([[{ body: `@${name}`, files: [], mentions: ["reviewer"] }]]);
  });

  it("never suggests the signed-in user", async () => {
    const wrapper = keep(mount(withState(() => h(CommentComposer, { autofocus: false, guard: false })), { attachTo: document.body, global }));
    await wrapper.get("textarea").setValue("@an");
    await vi.waitFor(() => expect(wrapper.find("[data-slot=comment-composer-mention-empty]").exists()).toBe(true));
    expect(wrapper.find("[role=option]").exists()).toBe(false);
  });

  it("lets a users prop win over the comments state", async () => {
    const users = vi.fn(async () => [jose]);
    const wrapper = keep(mount(withState(() => h(CommentComposer, { autofocus: false, guard: false, users })), { attachTo: document.body, global }));
    await wrapper.get("textarea").setValue("@j");
    await vi.waitFor(() => expect(wrapper.findAll("[data-slot=comment-composer-mention-name]").map(item => item.text())).toEqual(["José Ávila"]));
    expect(users).toHaveBeenCalledWith("j");
  });

  it("closes only the menu on Esc, keeps the text, and leaves it closed for that mention", async () => {
    const wrapper = keep(mount(CommentComposer, { attachTo: document.body, global, props: { autofocus: false, guard: false, people: [ben] } }));
    const field = wrapper.get("textarea");
    await field.setValue("@b");
    await vi.waitFor(() => expect(wrapper.find("[role=listbox]").exists()).toBe(true));
    await field.trigger("keydown", { key: "Escape" });
    expect(wrapper.find("[role=listbox]").exists()).toBe(false);
    expect(wrapper.emitted("cancel")).toBeUndefined();
    await field.setValue("@be");
    await flushPromises();
    expect(wrapper.find("[role=listbox]").exists()).toBe(false);
    expect(field.element).toHaveProperty("value", "@be");
  });

  it("lets a parent keep a draft on Escape and add an action after the row controls", async () => {
    const wrapper = keep(mount(CommentComposer, {
      props: {
        attachLabel: "Add images", autofocus: false, bubbleEscape: true, label: "Page note", layout: "row",
        maxlength: 4000, modelValue: "Keep me", submitLabel: "Send note", submitTitle: "Send note (Enter)",
      },
      slots: { actions: () => h("button", { "aria-label": "Close", type: "button" }) },
    }));
    expect(wrapper.get("[data-slot=prompt-input-toolbar]").findAll("button, textarea").map((el) => el.attributes("aria-label"))).toEqual(["Add images", "Page note", "Send note", "Close"]);
    expect(wrapper.get("[data-slot=prompt-input-attach] svg path").attributes("d")).toMatch(/^M13 13v6/);
    expect(wrapper.get("[data-slot=prompt-input-submit] svg path").attributes("d")).toMatch(/^m11 6.757/);
    expect(wrapper.get("textarea").attributes("maxlength")).toBe("4000");
    expect(wrapper.get("[data-slot=prompt-input-submit]").attributes("title")).toBe("Send note (Enter)");
    const escape = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Escape" });
    wrapper.get("textarea").element.dispatchEvent(escape);
    await flushPromises();
    expect(escape.defaultPrevented).toBe(false);
    expect(wrapper.get("[data-slot=comment-composer-status]").text()).toBe("");
    expect(wrapper.emitted("cancel")).toBeUndefined();
  });

  it("warns again on Esc after the files change, and discards only on an Esc right after a warning", async () => {
    const file = new File(["png"], "shot.png", { type: "image/png" });
    const wrapper = keep(mount(CommentComposer, { attachTo: document.body, global, props: { autofocus: false, attachments: true, files: [], modelValue: "Half a thought" } }));
    const field = wrapper.get("textarea");
    const status = () => wrapper.get("[data-slot=comment-composer-status]").text();
    await field.trigger("keydown", { key: "Escape" });
    expect(status()).toBe("Press Esc again to discard.");
    await wrapper.setProps({ files: [file] });
    expect(status()).toBe("");
    await field.trigger("keydown", { key: "Escape" });
    await flushPromises();
    expect(wrapper.emitted("cancel")).toBeUndefined();
    await field.trigger("keydown", { key: "Escape" });
    await flushPromises();
    expect(wrapper.emitted("cancel")).toHaveLength(1);
  });

  it("keeps the text unchanged while a send runs, and shows Send as loading", async () => {
    const wrapper = keep(mount(CommentComposer, { attachTo: document.body, global, props: { autofocus: false, busy: true, layout: "row", modelValue: "On its way" } }));
    const field = wrapper.get("textarea");
    expect(field.attributes("readonly")).toBeDefined();
    expect(field.attributes("aria-busy")).toBe("true");
    const send = wrapper.findAll("button").at(-1)!;
    expect(send.attributes("disabled")).toBeDefined();
    await field.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(wrapper.emitted("submit")).toBeUndefined();
    await wrapper.setProps({ busy: false });
    expect(wrapper.get("textarea").attributes("readonly")).toBeUndefined();
  });

  it("keeps the text while Esc is held down", async () => {
    const wrapper = keep(mount(CommentComposer, { attachTo: document.body, global, props: { autofocus: false, modelValue: "Half a thought" } }));
    const field = wrapper.get("textarea");
    await field.trigger("keydown", { key: "Escape" });
    await field.trigger("keydown", { key: "Escape", repeat: true });
    await field.trigger("keydown", { key: "Escape", repeat: true });
    await flushPromises();
    expect(wrapper.emitted("cancel")).toBeUndefined();
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();
    await field.trigger("keydown", { key: "Escape" });
    await flushPromises();
    expect(wrapper.emitted("cancel")).toHaveLength(1);
  });

  it("forgets the first Esc after two seconds, so a late Esc shakes again", async () => {
    vi.useFakeTimers();
    try {
      const wrapper = keep(mount(CommentComposer, { attachTo: document.body, global, props: { autofocus: false, modelValue: "Half a thought" } }));
      const field = wrapper.get("textarea");
      await field.trigger("keydown", { key: "Escape" });
      expect(wrapper.get("[data-slot=comment-composer-status]").text()).toBe("Press Esc again to discard.");
      await vi.advanceTimersByTimeAsync(2100);
      expect(wrapper.get("[data-slot=comment-composer-status]").text()).toBe("");
      await field.trigger("keydown", { key: "Escape" });
      await vi.advanceTimersByTimeAsync(0);
      expect(wrapper.emitted("cancel")).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders a mention-item slot with the person and whether it is active", async () => {
    const wrapper = keep(mount(CommentComposer, {
      attachTo: document.body,
      global,
      props: { autofocus: false, guard: false, people: [ben, sofia] },
      slots: { "mention-item": ({ person, active }: { person: CommentUser; active: boolean }) => h("b", `${person.name}${active ? " *" : ""}`) },
    }));
    await wrapper.get("textarea").setValue("@be");
    await vi.waitFor(() => expect(wrapper.findAll("[role=option] b").map(item => item.text())).toEqual(["Ben Soto *", "Sofía Benítez"]));
  });

  it.each([
    { failed: true, line: "Couldn’t load people.", users: async () => { throw new Error("401") } },
    { failed: false, line: "No matches. You can still send as text.", users: async () => [ben] },
  ])("shows a line that is not an option when the lookup has no one to show (failed: $failed)", async ({ failed, line, users }) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const wrapper: VueWrapper = keep(mount(CommentComposer, {
      attachTo: document.body,
      global,
      props: { autofocus: false, guard: false, users, "onUpdate:modelValue": (value: string) => wrapper.setProps({ modelValue: value }) },
    }));
    const field = wrapper.get("textarea");
    await field.setValue("@zo");
    await vi.waitFor(() => expect(wrapper.find("[data-slot=comment-composer-mention-empty]").exists()).toBe(true));
    expect(wrapper.get("[data-slot=comment-composer-mentions]").attributes()).toMatchObject({ "data-state": failed ? "error" : "empty", role: "status" });
    expect(wrapper.get("[data-slot=comment-composer-mention-empty]").text()).toBe(line);
    expect(wrapper.find("[role=listbox]").exists()).toBe(false);
    expect(wrapper.find("[role=option]").exists()).toBe(false);
    expect(field.attributes("aria-expanded")).toBe("false");
    expect(field.attributes("aria-controls")).toBeUndefined();
    expect(field.attributes("aria-activedescendant")).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(failed ? 1 : 0);

    await field.trigger("keydown", { key: "ArrowDown" });
    await field.trigger("keydown", { key: "Tab" });
    await field.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(field.element).toHaveProperty("value", "@zo");
    expect(wrapper.emitted("update:mentions")).toBeUndefined();
    expect(wrapper.emitted("submit")).toEqual([[{ body: "@zo", files: [], mentions: [] }]]);

    await field.trigger("keydown", { key: "Escape" });
    expect(wrapper.find("[data-slot=comment-composer-mentions]").exists()).toBe(false);
    expect(wrapper.emitted("cancel")).toBeUndefined();
  });

  it.each(["@z", "@zo b"])("keeps the menu closed when %j finds no one, as the text is too short or after a space", async (value) => {
    const users = vi.fn(async () => []);
    const wrapper = keep(mount(CommentComposer, { attachTo: document.body, global, props: { autofocus: false, guard: false, users } }));
    await wrapper.get("textarea").setValue(value);
    await vi.waitFor(() => expect(users).toHaveBeenCalled());
    await flushPromises();
    expect(wrapper.find("[data-slot=comment-composer-mentions]").exists()).toBe(false);
  });

  it("explains an empty directory on @ and still lets Enter send the text", async () => {
    const wrapper = keep(mount(CommentCardComposer, { attachTo: document.body, global, props: { users: async () => [] } }));
    const field = wrapper.get("textarea");
    await field.setValue("@");
    await flushPromises();
    expect(wrapper.get("[role=status]").text()).toBe("No one here to mention yet.");
    await field.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(wrapper.emitted("submit")).toEqual([[{ body: "@", files: [], mentions: [] }]]);
  });

  it("retries a failed lookup without losing the draft or sending the comment", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const users = vi.fn(async () => [ben]).mockRejectedValueOnce(new Error("offline"));
    const wrapper = keep(mount(CommentCardComposer, { attachTo: document.body, global, props: { users } }));
    const field = wrapper.get("textarea");
    await field.setValue("See @be");
    await flushPromises();
    const retry = wrapper.get("[role=status] button");
    expect(retry.text()).toBe("Retry");
    await retry.trigger("click");
    await flushPromises();
    expect(users.mock.calls).toEqual([["be"], ["be"]]);
    expect(document.activeElement).toBe(field.element);
    expect(field.element).toHaveProperty("value", "See @be");
    expect(wrapper.get("[role=option]").text()).toContain("Ben Soto");
    expect(wrapper.emitted("submit")).toBeUndefined();
  });

  it("renders a mention-empty slot with the query and whether the lookup failed", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const wrapper = keep(mount(CommentComposer, {
      attachTo: document.body,
      global,
      props: { autofocus: false, guard: false, users: async () => { throw new Error("offline") } },
      slots: { "mention-empty": ({ query, failed }: { query: string; failed: boolean }) => h("b", `${query} ${failed}`) },
    }));
    await wrapper.get("textarea").setValue("@zoe");
    await vi.waitFor(() => expect(wrapper.find("[data-slot=comment-composer-mention-empty] b").exists()).toBe(true));
    expect(wrapper.get("[data-slot=comment-composer-mention-empty] b").text()).toBe("zoe true");
  });

  it("renders the extra slot above the text field", () => {
    const wrapper = keep(mount(CommentComposer, { global, props: { autofocus: false, guard: false }, slots: { extra: () => h("input", { name: "suggestion" }) } }));
    const box = wrapper.get("[data-slot=comment-composer-box]").element;
    expect(box.firstElementChild?.getAttribute("data-slot")).toBe("comment-composer-extra");
    expect(wrapper.find("[data-slot=comment-composer-extra] input[name=suggestion]").exists()).toBe(true);
  });
});

describe("composer attachments", () => {
  it("opens a picture with the parent viewer from the shared stack", async () => {
    const previewImage = vi.fn();
    const files = [new File(["png"], "photo.png", { type: "image/png" })];
    const wrapper = keep(mount(CommentComposer, { global, props: { autofocus: false, files, previewImage } }));
    const preview = wrapper.get('[aria-label="Preview photo.png"]');
    await preview.trigger("click");
    expect(previewImage).toHaveBeenCalledWith(preview.get("img").element, "photo.png");
  });

  const shot = new File(["png"], "shot.png", { type: "image/png" });
  const notes = new File(["text"], "notes.txt", { type: "text/plain" });

  it("keeps each removed preview for its own grace period and clears pending previews on unmount", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => { vi.useRealTimers(); });
    const files = ref([shot, notes]);
    const wrapper = keep(mount(defineComponent({ setup: () => () => h(CommentComposer, { autofocus: false, files: files.value }) }), { global }));
    await flushPromises();
    expect(URL.createObjectURL).toHaveBeenCalledTimes(2);
    files.value.splice(0, 1);
    await flushPromises();
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    vi.advanceTimersByTime(500);
    files.value = [];
    await flushPromises();
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    vi.advanceTimersByTime(500);
    expect(vi.mocked(URL.revokeObjectURL).mock.calls).toEqual([["blob:test/1"]]);
    files.value = [shot];
    await flushPromises();
    expect(URL.createObjectURL).toHaveBeenCalledTimes(3);
    wrapper.unmount();
    expect(vi.mocked(URL.revokeObjectURL).mock.calls).toEqual([["blob:test/1"], ["blob:test/2"], ["blob:test/3"]]);
    vi.advanceTimersByTime(1000);
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(3);
  });

  it("sends the picked files with the text", async () => {
    const wrapper = keep(mount(CommentComposer, { attachTo: document.body, global, props: { autofocus: false, guard: false, modelValue: "See this" } }));
    addFiles(wrapper, [shot]);
    await flushPromises();
    expect(wrapper.emitted("update:files")?.at(-1)).toEqual([[shot]]);
    expect(wrapper.get("[data-slot=comment-composer]").attributes("data-dirty")).toBe("true");
    await wrapper.get("form").trigger("submit");
    expect(wrapper.emitted("submit")?.at(-1)).toEqual([{ body: "See this", files: [shot], mentions: [] }]);
  });

  it("takes only the files that match accept", async () => {
    const wrapper = keep(mount(CommentComposer, { attachTo: document.body, global, props: { accept: "image/*", autofocus: false, guard: false } }));
    addFiles(wrapper, [shot, notes]);
    await flushPromises();
    expect(wrapper.emitted("update:files")?.at(-1)).toEqual([[shot]]);
  });

  it("drops files on the box", async () => {
    const wrapper = keep(mount(CommentComposer, { attachTo: document.body, global, props: { autofocus: false, guard: false } }));
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(drop, "dataTransfer", { value: { files: [shot], types: ["Files"] } });
    wrapper.get("[data-slot=comment-composer]").element.dispatchEvent(drop);
    await flushPromises();
    expect(drop.defaultPrevented).toBe(true);
    expect(wrapper.emitted("update:files")?.at(-1)).toEqual([[shot]]);
  });

  it("does not send files without text in a new comment unless allowEmpty is on", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.now());
    const wrapper = keep(mount(CommentComposer, { attachTo: document.body, global, props: { autofocus: false, guard: false } }));
    addFiles(wrapper, [shot]);
    await flushPromises();
    await wrapper.get("form").trigger("submit");
    expect(wrapper.emitted("submit")).toBeUndefined();
    expect(wrapper.get("[role=alert]").text()).toBe("Write a comment to send with the files.");

    await wrapper.setProps({ allowEmpty: true });
    await wrapper.get("form").trigger("submit");
    expect(wrapper.emitted("submit")?.at(-1)).toEqual([{ body: "", files: [shot], mentions: [] }]);
  });

  it("sends files without text in a reply", async () => {
    const wrapper = keep(mount(CommentComposer, { attachTo: document.body, global, props: { autofocus: false, guard: false, variant: "reply" } }));
    addFiles(wrapper, [shot]);
    await flushPromises();
    await wrapper.get("form").trigger("submit");
    expect(wrapper.emitted("submit")?.at(-1)).toEqual([{ body: "", files: [shot], mentions: [] }]);
  });

  it("puts pictures in one stack beside the text, named for a screen reader, and keeps other files as chips", async () => {
    const other = new File(["png"], "other.png", { type: "image/png" });
    const wrapper = keep(mount(CommentComposer, { global, props: { autofocus: false, files: [shot, notes, other] } }));
    await flushPromises();
    const stack = wrapper.get("[data-slot=comment-image-stack]");
    expect(stack.attributes("aria-label")).toBe("Attached 2 pictures");
    expect(stack.findAll("[data-slot=comment-image-stack-card] img").map((image) => image.attributes("alt"))).toEqual(["shot.png", "other.png"]);
    expect(stack.get("[data-slot=comment-image-stack-count]").text()).toBe("2");
    const toggle = stack.get("[data-slot=comment-image-stack-toggle]");
    expect(toggle.attributes()).toMatchObject({ "aria-expanded": "false", "aria-label": "Show 2 pictures" });
    expect(stack.get("[data-slot=comment-image-stack-card]").attributes("inert")).toBeDefined();
    await toggle.trigger("click");
    expect(stack.attributes("data-fanned")).toBe("true");
    expect(stack.get("[data-slot=comment-image-stack-card]").attributes("inert")).toBeUndefined();
    const chips = wrapper.findAll("[data-slot=prompt-input-attachments] [data-slot=attachment]");
    expect(chips.map((chip) => chip.get("[data-slot=attachment-title]").text())).toEqual(["notes.txt"]);
  });

  it("removes a picture from the stack", async () => {
    const wrapper = keep(mount(CommentComposer, { global, props: { autofocus: false, files: [shot, notes] } }));
    await flushPromises();
    await wrapper.get("[data-slot=comment-image-stack-toggle]").trigger("click");
    await wrapper.get("button[aria-label='Remove shot.png']").trigger("click");
    expect(wrapper.emitted("update:files")?.at(-1)).toEqual([[notes]]);
  });

  it("renders the stack's Remove button with the attribute that the stylesheet selects", async () => {
    const wrapper = keep(mount(CommentComposer, { attachTo: document.body, props: { autofocus: false, files: [shot, notes] } }));
    await vi.waitFor(() => expect(wrapper.find("button[aria-label='Remove shot.png']").exists()).toBe(true));
    const remove = wrapper.get("button[aria-label='Remove shot.png']").element;
    expect(remove.getAttribute("data-slot")).toBe("button");
    expect(remove.getAttribute("data-part")).toBe("comment-image-stack-remove");
    const css = readFileSync(resolve(import.meta.dirname, "../registry/comments/comments.css"), "utf8");
    const hidden = /& (:is\([^{]*\[data-part="comment-image-stack-remove"\][^{]*\)) \{[^}]*visibility: hidden;/.exec(css)?.[1];
    expect(hidden).toBeDefined();
    expect(remove.matches(hidden!)).toBe(true);
  });

  it("has no file button when attachments is off, or while editing", () => {
    expect(keep(mount(CommentComposer, { global, props: { attachments: false, autofocus: false } })).find("input[type=file]").exists()).toBe(false);
    expect(keep(mount(CommentComposer, { global, props: { autofocus: false, variant: "edit" } })).find("input[type=file]").exists()).toBe(false);
  });
});

describe("posted messages", () => {
  it("shows each mentioned person as a chip, marks the signed-in user, and keeps other Markdown", async () => {
    const wrapper = keep(mount(CommentReply, {
      global,
      props: {
        message: message("m1", { body: "**Look** @Ben Soto and @Ana Ruiz, not `@Ben Soto` or @Ana", mentions: ["ben", "ana"] }),
        people: [ana, { ...ben, username: "ben-soto" }],
        user: ana,
      },
    }));
    await vi.waitFor(() => expect(wrapper.findAll("[data-slot=comment-mention]")).toHaveLength(2));
    const chips = wrapper.findAll("[data-slot=comment-mention]");
    expect(chips.map(chip => chip.text())).toEqual(["@Ben Soto", "@Ana Ruiz"]);
    expect(chips.map(chip => chip.attributes("data-self"))).toEqual([undefined, "true"]);
    expect(wrapper.get("strong").text()).toBe("Look");
    expect(wrapper.get("code").text()).toBe("@Ben Soto");
  });

  it("does not mark a name that the message does not mention", async () => {
    const wrapper = keep(mount(CommentReply, {
      global,
      props: { message: message("m1", { body: "Hi @Ben Soto :comment-mention{user=\"ana\" label=\"Ana Ruiz\"}", mentions: [] }), people: [ana, ben] },
    }));
    await vi.waitFor(() => expect(wrapper.text()).toContain("Hi @Ben Soto"));
    expect(wrapper.find("[data-slot=comment-mention]").exists()).toBe(false);
  });

  it("marks a queued reply's username when the directory loads after the message", async () => {
    const wrapper = keep(mount(CommentReply, {
      global,
      props: {
        message: message("m1", {
          body: "Hi @ana-review and @Ana Ruiz",
          delivery: { files: [], requestId: "draft", status: "pending" },
          mentions: ["ana"],
        }),
      },
    }));
    await vi.waitFor(() => expect(wrapper.text()).toContain("Hi @ana-review"));
    await wrapper.setProps({ people: [{ ...ana, username: "ana-review" }] });
    await vi.waitFor(() => expect(wrapper.findAll("[data-slot=comment-mention]").map(chip => chip.text())).toEqual(["@ana-review"]));
  });

  it("keeps the original recipient through a rename and ignores longer handles with the same prefix", async () => {
    const onEdit = vi.fn();
    const wrapper = keep(mount(CommentReply, {
      attachTo: document.body,
      global,
      props: {
        editable: true,
        message: message("m1", { body: "Hi @river and @river-2", mentions: ["ben"], mentionNames: { ben: "river" } }),
        onEdit,
        people: [{ ...ben, username: "renamed" }, { ...ana, username: "river" }],
      },
    }));
    await vi.waitFor(() => expect(wrapper.findAll("[data-slot=comment-mention]").map(chip => chip.text())).toEqual(["@river"]));
    await wrapper.get("[aria-label=Edit]").trigger("click");
    const editor = wrapper.get("textarea");
    await editor.setValue("Thanks @river!");
    await editor.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(onEdit).toHaveBeenCalledWith("m1", "Thanks @river!", ["ben"]);
  });

  it("names a mention from the comments state when no people are given", async () => {
    const wrapper = keep(mount(withState(() => h(CommentReply, { message: message("m1", { author: ben, body: "Ping @Ana Ruiz", mentions: ["ana"] }) })), { global }));
    await vi.waitFor(() => expect(wrapper.find("[data-slot=comment-mention]").exists()).toBe(true));
    expect(wrapper.get("[data-slot=comment-mention]").attributes("data-self")).toBe("true");
  });

  it("shows image attachments as tiles that open full size, and other files as chips with links", async () => {
    const wrapper = keep(mount(CommentReply, {
      global,
      props: {
        attachmentUrl: (key: string) => `https://files.test/${key}`,
        message: message("m1", { attachments: ["shots/a.png", "docs/spec.pdf"] }),
      },
    }));
    const images = wrapper.get("[data-slot=comment-reply-images]");
    expect(images.get("button[data-slot=comment-reply-image]").attributes("aria-label")).toBe("Preview a.png");
    expect(images.get("img").attributes("src")).toBe("https://files.test/shots/a.png");
    expect(images.find("[data-slot=attachment]").exists()).toBe(false);
    const chips = wrapper.get("[data-slot=comment-reply-attachments]");
    expect(chips.find("img").exists()).toBe(false);
    expect(chips.get("a").attributes("href")).toBe("https://files.test/docs/spec.pdf");
    expect(chips.get("a").text()).toBe("spec.pdf");
  });

  it("shows four tiles of six pictures, the last with how many more, and lays them out by count", () => {
    const keys = ["a.png", "b.png", "c.png", "d.png", "e.png", "f.png"];
    const wrapper = keep(mount(CommentReply, { global, props: { attachmentUrl: (key: string) => `/files/${key}`, message: message("m1", { attachments: keys }) } }));
    const images = wrapper.get("[data-slot=comment-reply-images]");
    expect(images.attributes("data-count")).toBe("4");
    const tiles = images.findAll("[data-slot=comment-reply-image]");
    expect(tiles.map((tile) => tile.attributes("aria-label"))).toEqual(["Preview a.png", "Preview b.png", "Preview c.png", "Preview d.png"]);
    expect(tiles[3]!.get("[data-slot=comment-reply-image-more]").text()).toBe("+3");
    expect(tiles.slice(0, 3).some((tile) => tile.find("[data-slot=comment-reply-image-more]").exists())).toBe(false);
  });

  it("takes the name and media type of an attachment from attachmentUrl", () => {
    const files: Record<string, { name: string; type: string }> = { drop1: { name: "shot.webp", type: "image/webp" }, drop2: { name: "notes", type: "text/plain" } };
    const wrapper = keep(mount(CommentReply, {
      global,
      props: {
        attachmentUrl: (key: string) => ({ url: `/files/${key}`, ...files[key] }),
        message: message("m1", { attachments: ["drop1", "drop2"] }),
      },
    }));
    expect(wrapper.get("[data-slot=comment-reply-image]").attributes("aria-label")).toBe("Preview shot.webp");
    expect(wrapper.get("[data-slot=comment-reply-image] img").attributes("src")).toBe("/files/drop1");
    expect(wrapper.get("[data-slot=comment-reply-attachments] a").text()).toBe("notes");
  });

  it("retries both the thumbnail and the open preview when the image URL changes", async () => {
    const modal = defineComponent({ props: { open: Boolean }, setup: (props, { slots }) => () => props.open ? slots.content?.() : null });
    const wrapper = keep(mount(CommentReply, {
      global: { stubs: { ...global.stubs, ViteHubModal: modal } },
      props: { attachmentUrl: () => "/broken.png", message: message("m1", { attachments: ["shot.png"] }) },
    }));
    const tile = wrapper.get("[data-slot=comment-reply-image]");
    await tile.trigger("click");
    await wrapper.get(".vh-image-dialog__image").trigger("error");
    expect(tile.text()).toContain("Image unavailable");
    expect(wrapper.get(".vh-image-dialog__error").text()).toContain("Image unavailable");
    await wrapper.setProps({ attachmentUrl: () => "/working.png" });
    expect(tile.get("img").attributes("src")).toBe("/working.png");
    expect(wrapper.get(".vh-image-dialog__image").attributes("src")).toBe("/working.png");
  });

  it("treats gallery controls teleported by a thread as inside that thread", async () => {
    const modal = defineComponent({
      props: { open: Boolean },
      setup: (props, { slots }) => () => props.open ? h(Teleport, { to: "body" }, slots.content?.() ?? []) : null,
    });
    const wrapper = keep(mount(CommentThread, {
      attachTo: document.body,
      global: { stubs: { ...global.stubs, ViteHubModal: modal } },
      props: { attachmentUrl: (key: string) => `/files/${key}`, thread: thread(1, { messages: [message("m1", { attachments: ["a.png", "b.png"] })] }) },
    }));
    await wrapper.get("[data-slot=comment-reply-image]").trigger("click");
    const next = document.querySelector<HTMLButtonElement>('button[aria-label="Next picture"]')!;
    next.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    expect(wrapper.emitted("close")).toBeUndefined();
    next.click();
    await flushPromises();
    expect(document.querySelector(".vh-image-dialog__name")?.textContent).toBe("b.png");
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    expect(wrapper.emitted("close")).toHaveLength(1);
  });

  it("puts the avatar, the name, and the time on one row above the text", () => {
    const wrapper = keep(mount(CommentReply, { global, props: { message: message("m1") } }));
    const header = wrapper.get("[data-slot=comment-reply-header]");
    expect(header.findAll(":scope > [data-slot]").map(part => part.attributes("data-slot"))).toEqual(["avatar-stack", "comment-reply-author", "comment-reply-time"]);
    expect(wrapper.findAll("[data-slot=comment-reply] > [data-slot=avatar-stack]")).toHaveLength(0);
  });

  it("names the client an agent came through after the writer, with a link to its session", () => {
    const actor = { id: "claude-code", name: "Claude Code", url: "https://claude.ai/code/session-1", via: "Executor" };
    const wrapper = keep(mount(CommentThread, { global, props: { thread: thread(1, { messages: [message("m1", { actor })] }) } }));
    const header = wrapper.get("[data-slot=comment-reply-header]");
    expect(header.findAll(":scope > [data-slot]").map(part => part.attributes("data-slot"))).toEqual(["avatar-stack", "comment-reply-author", "comment-reply-via", "comment-reply-time"]);
    expect(header.get("[data-slot=comment-reply-author]").text()).toBe("Claude Code (Ana Ruiz)");
    const link = header.get("[data-slot=comment-reply-via] > a");
    expect(link.text()).toBe("via Executor");
    expect(link.attributes("href")).toBe("https://claude.ai/code/session-1");
  });

  it("shows the client as plain text when the session link is not http or https", () => {
    const actor = { id: "claude-code", url: "javascript:alert(1)", via: "Executor" };
    const wrapper = keep(mount(CommentReply, { global, props: { message: message("m1", { actor }) } }));
    const via = wrapper.get("[data-slot=comment-reply-via]");
    expect(via.text()).toBe("via Executor");
    expect(via.find("a").exists()).toBe(false);
  });

  it("shows the client as plain text in a pin preview even with a session URL", () => {
    const actor = { id: "claude-code", url: "https://claude.ai/code/session-1", via: "Executor" };
    const wrapper = keep(mount(CommentThread, { global, props: { preview: true, thread: thread(1, { messages: [message("m1", { actor })] }) } }));
    const via = wrapper.get("[data-slot=comment-reply-via]");
    expect(via.text()).toBe("via Executor");
    expect(via.find("a").exists()).toBe(false);
  });

  it("names files without a link when there is no attachmentUrl", () => {
    const wrapper = keep(mount(CommentReply, { global, props: { message: message("m1", { attachments: ["shots/a.png"] }) } }));
    expect(wrapper.find("[data-slot=comment-reply-images]").exists()).toBe(false);
    expect(wrapper.get("[data-slot=comment-reply-attachments]").text()).toBe("a.png");
  });

  it("replaces the body and the attachments through slots", () => {
    const wrapper = keep(mount(CommentReply, {
      global,
      props: { message: message("m1", { attachments: ["a.png"], body: "Hidden" }) },
      slots: {
        attachments: ({ message: item }: { message: CommentMessage }) => h("i", item.attachments.join(",")),
        body: ({ message: item }: { message: CommentMessage }) => h("p", { class: "own" }, item.id),
      },
    }));
    expect(wrapper.get(".own").text()).toBe("m1");
    expect(wrapper.get("i").text()).toBe("a.png");
    expect(wrapper.find("[data-slot=comment-reply-body]").exists()).toBe(false);
  });

  it("renders the footer below the message, but not in a preview", () => {
    const footer = ({ message: item }: { message: CommentMessage }) => h("button", { class: "fix" }, item.id);
    const wrapper = keep(mount(CommentReply, { global, props: { message: message("m1") }, slots: { footer } }));
    const content = wrapper.get("[data-slot=comment-reply-content]").element;
    expect(content.lastElementChild?.getAttribute("data-slot")).toBe("comment-reply-footer");
    expect(wrapper.get("[data-slot=comment-reply-footer] .fix").text()).toBe("m1");
    const preview = keep(mount(CommentReply, { global, props: { compact: true, message: message("m1") }, slots: { footer } }));
    expect(preview.find("[data-slot=comment-reply-footer]").exists()).toBe(false);
  });
});

describe("thread slots", () => {
  it("renders actions, anchor, and after with the thread, and forwards the reply and composer slots", () => {
    const quoted = thread(4, { anchor: { exact: "Pricing", kind: "text", prefix: "", selector: "h1", suffix: "" } });
    const scope = (name: string) => ({ thread: item }: { thread: CommentThreadModel }) => h("span", { class: name }, String(item.n));
    const wrapper = keep(mount(CommentThread, {
      global,
      props: { thread: quoted, user: ana },
      slots: {
        actions: scope("action"),
        after: scope("after"),
        anchor: scope("anchor"),
        body: ({ message: item }: { message: CommentMessage }) => h("p", { class: "body" }, item.body),
        extra: () => h("span", { class: "extra" }),
        footer: ({ message: item }: { message: CommentMessage }) => h("span", { class: "footer" }, item.id),
      },
    }));
    expect(wrapper.get("[data-slot=comment-thread-actions] .action").text()).toBe("4");
    expect(wrapper.findAll("[data-slot=comment-reply-footer] .footer").length).toBe(quoted.messages.length);
    expect(wrapper.get(".anchor").text()).toBe("4");
    expect(wrapper.find("[data-slot=comment-thread-quote]").exists()).toBe(false);
    expect(wrapper.get("[data-slot=comment-thread-after] .after").text()).toBe("4");
    expect(wrapper.get(".body").text()).toBe("Comment 4");
    expect(wrapper.find("[data-slot=comment-composer] .extra").exists()).toBe(true);
    const header = wrapper.get("[data-slot=comment-thread-header]").element;
    const actions = header.querySelector("[data-slot=comment-thread-actions]")!;
    expect(actions.nextElementSibling?.getAttribute("aria-label")).toBe("Resolve");
  });

  it("sends the reply files to onReply", async () => {
    const onReply = vi.fn().mockResolvedValue(undefined);
    const shot = new File(["png"], "shot.png", { type: "image/png" });
    const wrapper = keep(mount(CommentThread, { attachTo: document.body, global, props: { onReply, thread: thread(1), user: ana } }));
    addFiles(wrapper, [shot]);
    await flushPromises();
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(onReply).toHaveBeenCalledWith("", [], [shot]);
    expect(wrapper.find("[data-slot=prompt-input-attachments]").exists()).toBe(false);
  });
});

describe("CommentPanel", () => {
  it.each(["open", "resolved"] as const)("reveals %s panel selections without opening a page popover and preserves flashes on release", async (status) => {
    const selected = client([thread(1, { status }), thread(2, { status })]);
    let state!: ReturnType<typeof useComments>;
    const visible = ref(true);
    const selection = ref<string | null | undefined>(undefined);
    const wrapper = keep(mount(defineComponent({
      setup() {
        state = useComments({ client: selected, subject: pricing, visibility: "hidden", hotkey: false });
        return () => visible.value ? h(CommentPanel, { comments: state, status, thread: selection.value }) : null;
      },
    }), { attachTo: document.body, global }));
    await vi.waitFor(() => expect(selected.status).toBe("ready"));
    expect([...state.shown.value]).toEqual([]);
    await wrapper.get('[data-thread-id="thread-1"]').trigger("click");
    expect(state.isShown("thread-1")).toBe(true);
    expect(state.openId.value).toBe(null);
    expect(state.opened.value).toBeUndefined();
    expect(state.visibility.value).toBe("hidden");
    await wrapper.get("[aria-label='Back to comments']").trigger("click");
    expect(state.isShown("thread-1")).toBe(false);
    await wrapper.get('[data-thread-id="thread-1"]').trigger("click");
    selection.value = "thread-2";
    await flushPromises();
    expect(state.isShown("thread-1")).toBe(false);
    expect(state.isShown("thread-2")).toBe(true);
    vi.useFakeTimers();
    try {
      state.flash("thread-2");
      visible.value = false;
      await flushPromises();
      expect(state.isShown("thread-2")).toBe(true);
      await vi.advanceTimersByTimeAsync(2500);
      expect(state.isShown("thread-2")).toBe(false);
      expect(state.visibility.value).toBe("hidden");
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([false, true])("provides its explicit state to children with ancestor=%s", async (ancestor) => {
    const selected = client([thread(1, { messages: [message("m1", { body: "Hello @Ben Soto", mentions: ["ben"], author: ben })] })]);
    const wrapper = keep(mount(defineComponent({
      setup() {
        if (ancestor) provideComments(useComments({ client: createCommentsClient({ transport: createMemoryTransport({ user: ana, users: [ana, jose] }), user: ana }), subject: pricing }));
        const comments = useComments({ client: selected, subject: pricing });
        return () => h(CommentPanel, { comments });
      },
    }), { attachTo: document.body, global }));
    await vi.waitFor(() => expect(selected.status).toBe("ready"));
    await wrapper.get("textarea").setValue("@be");
    await vi.waitFor(() => expect(wrapper.findAll("[data-slot=comment-composer-mention-name]").map(item => item.text())).toEqual(["Ben Soto", "Sofía Benítez"]));
    await wrapper.get("[data-slot=comment-panel-item]").trigger("click");
    await vi.waitFor(() => expect(wrapper.find("[data-slot=comment-mention]").text()).toBe("@Ben Soto"));
  });

  async function panel(threads: CommentThreadModel[], props: Record<string, unknown> = {}) {
    const comments = client(threads);
    const wrapper = keep(mount(CommentPanel, { attachTo: document.body, global, props: { client: comments, subject: pricing, ...props } }));
    await vi.waitFor(() => expect(comments.status).toBe("ready"));
    await flushPromises();
    return { comments, wrapper };
  }

  it("lists open threads, switches to resolved ones, opens a thread, and goes back", async () => {
    const { wrapper } = await panel([thread(1), thread(2, { status: "resolved" })]);
    const rows = () => wrapper.findAll("[data-slot=comment-panel-item]");
    expect(rows().map(row => row.attributes("data-thread-id"))).toEqual(["thread-1"]);
    expect(wrapper.findAll("[data-slot=comment-panel-filter]").map(button => button.text())).toEqual(["Open 1", "Resolved 1"]);

    await wrapper.findAll("[data-slot=comment-panel-filter]")[1]!.trigger("click");
    expect(rows().map(row => row.attributes("data-thread-id"))).toEqual(["thread-2"]);
    expect(wrapper.emitted("update:status")).toEqual([["resolved"]]);

    await rows()[0]!.trigger("click");
    await flushPromises();
    expect(wrapper.get("[data-slot=comment-panel]").attributes("data-view")).toBe("thread");
    expect(wrapper.emitted("update:thread")?.at(-1)).toEqual(["thread-2"]);
    expect(wrapper.find("[aria-label=Close]").exists()).toBe(false);

    await wrapper.get("[aria-label='Back to comments']").trigger("click");
    await flushPromises();
    expect(wrapper.get("[data-slot=comment-panel]").attributes("data-view")).toBe("list");
    expect(document.activeElement?.getAttribute("data-thread-id")).toBe("thread-2");
  });

  it("makes Open and Resolved a radio group that arrow keys move", async () => {
    const { wrapper } = await panel([thread(1), thread(2, { status: "resolved" })]);
    expect(wrapper.get("[data-slot=comment-panel-filters]").attributes("role")).toBe("radiogroup");
    const filters = () => wrapper.findAll("[data-slot=comment-panel-filter]");
    expect(filters().map(filter => [filter.attributes("role"), filter.attributes("aria-checked"), filter.attributes("tabindex")])).toEqual([["radio", "true", "0"], ["radio", "false", "-1"]]);

    await filters()[0]!.trigger("keydown", { key: "ArrowRight" });
    await flushPromises();
    expect(filters().map(filter => filter.attributes("aria-checked"))).toEqual(["false", "true"]);
    expect(document.activeElement).toBe(filters()[1]!.element);
    expect(wrapper.findAll("[data-slot=comment-panel-item]").map(row => row.attributes("data-thread-id"))).toEqual(["thread-2"]);
  });

  it("stays open on a click outside, as a side panel does", async () => {
    const { wrapper } = await panel([thread(1)], { thread: "thread-1" });
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    await flushPromises();
    expect(wrapper.emitted("update:thread")).toBeUndefined();
    expect(wrapper.find("[data-slot=comment-thread]").exists()).toBe(true);
  });

  it("only opens threads in the current page scope, including after a subject change", async () => {
    const about = { id: "/about", kind: "page" };
    const { comments, wrapper } = await panel([thread(1), thread(2, { subject: about })], { thread: "thread-1" });
    expect(wrapper.find("[data-slot=comment-thread]").exists()).toBe(true);
    let finish!: (threads: CommentThreadModel[]) => void;
    vi.spyOn(comments.transport, "list").mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));

    await wrapper.setProps({ subject: about });
    await flushPromises();
    expect(wrapper.find("[data-slot=comment-thread]").exists()).toBe(false);

    finish([thread(2, { subject: about })]);
    await flushPromises();
    expect(wrapper.findAll("[data-slot=comment-panel-item]").map(row => row.attributes("data-thread-id"))).toEqual(["thread-2"]);

    await wrapper.setProps({ thread: "thread-2" });
    expect(wrapper.find("[data-slot=comment-thread]").exists()).toBe(true);
  });

  it("sends a page comment and a reply once each on paste", async () => {
    const { comments, wrapper } = await panel([]);
    const field = wrapper.get("textarea");
    await field.setValue("Before after");
    field.element.setSelectionRange(6, 7);
    expect(paste(field.element, " and ")).toBe(true);
    await vi.waitFor(() => expect(comments.threads).toHaveLength(1));
    expect(comments.threads[0]!.messages[0]!.body).toBe("Before and after");
    await wrapper.get("[data-slot=comment-panel-item]").trigger("click");
    expect(paste(wrapper.get("[data-variant=reply] textarea").element, "Reply")).toBe(true);
    await vi.waitFor(() => expect(comments.threads[0]!.messages.map(message => message.body)).toEqual(["Before and after", "Reply"]));
  });

  it("keeps images, links and whitespace in the page draft", async () => {
    const { comments, wrapper } = await panel([], { upload: async () => ["uploads/picture.png"] });
    const field = wrapper.get("textarea").element;
    expect(paste(field, "  ")).toBe(false);
    expect(paste(field, "See https://example.org")).toBe(false);
    expect(paste(field, "example.org/help")).toBe(false);
    expect(paste(field, "See (example.org)")).toBe(false);
    expect(paste(field, "See example.org.")).toBe(false);
    expect(paste(field, "Docs", data => data.setData("text/uri-list", "https://example.org"))).toBe(false);
    expect(paste(field, "Docs", data => data.setData("text/html", '<a href="/docs">Docs</a>'))).toBe(false);
    paste(field, "Caption", data => data.items.add(new File(["png"], "picture.png", { type: "image/png" })));
    await flushPromises();
    expect(comments.threads).toHaveLength(0);
    expect(wrapper.getComponent(CommentComposer).emitted("update:files")).toHaveLength(1);
  });

  it("comments on the whole page from the box at the bottom and clears it", async () => {
    const { comments, wrapper } = await panel([]);
    expect(wrapper.get("[data-slot=comment-panel-empty]").text()).toBe("No open comments.");
    const field = wrapper.get("[data-slot=comment-panel-composer] textarea");
    await field.setValue("The whole page is great");
    await field.trigger("keydown", { key: "Enter" });
    await vi.waitFor(() => expect(comments.threads).toHaveLength(1));
    expect(comments.threads[0]).toMatchObject({ anchor: { kind: "page" }, subject: pricing });
    await flushPromises();
    expect(field.element).toHaveProperty("value", "");
    expect(wrapper.findAll("[data-slot=comment-panel-item]")).toHaveLength(1);
  });

  it("uploads files and sends their keys, and takes no files without upload", async () => {
    const plain = await panel([]);
    expect(plain.wrapper.find("input[type=file]").exists()).toBe(false);

    const upload = vi.fn(async (files: File[]) => files.map(file => `uploads/${file.name}`));
    const { comments, wrapper } = await panel([thread(1)], { thread: "thread-1", upload });
    addFiles(wrapper, [new File(["png"], "shot.png", { type: "image/png" })]);
    await wrapper.get("textarea").setValue("Here is the shot");
    await flushPromises();
    await wrapper.get("form").trigger("submit");
    await vi.waitFor(() => expect(comments.threads[0]!.messages).toHaveLength(2));
    expect(upload).toHaveBeenCalledTimes(1);
    expect(comments.threads[0]!.messages[1]!.attachments).toEqual(["uploads/shot.png"]);
  });

  it("forwards the thread slots", async () => {
    const comments = client([thread(1)]);
    const wrapper = keep(mount(CommentPanel, {
      global,
      props: { client: comments, subject: pricing, thread: "thread-1" },
      slots: { actions: ({ thread: item }: { thread: CommentThreadModel }) => h("span", { class: "own-action" }, String(item.n)) },
    }));
    await vi.waitFor(() => expect(wrapper.find(".own-action").exists()).toBe(true));
    expect(wrapper.get(".own-action").text()).toBe("1");
  });

  it("puts list-actions on the list's top row, and not on a thread's", async () => {
    const comments = client([thread(1)]);
    const wrapper = keep(mount(CommentPanel, {
      global,
      props: { client: comments, subject: pricing },
      slots: { "list-actions": () => h("button", { class: "close-panel" }, "Close") },
    }));
    await vi.waitFor(() => expect(comments.status).toBe("ready"));
    await flushPromises();
    expect(wrapper.find("[data-slot=comment-panel-header] [data-slot=comment-panel-actions] .close-panel").exists()).toBe(true);
    expect(wrapper.find("[data-slot=comment-panel-composer] [data-slot=avatar-stack]").exists()).toBe(false);

    await wrapper.get("[data-slot=comment-panel-item]").trigger("click");
    await flushPromises();
    expect(wrapper.find(".close-panel").exists()).toBe(false);
  });
});

describe("layer draft uploads", () => {
  it.each([false, true])("guards an upload and ignores a replaced draft=%s", async (replace) => {
    let finish!: (keys: string[]) => void;
    const upload = vi.fn(() => new Promise<string[]>(resolve => { finish = resolve; }));
    const comments = client();
    const create = vi.spyOn(comments.transport, "create");
    let state!: ReturnType<typeof useComments>;
    const wrapper = keep(mount(defineComponent({
      setup() {
        state = useComments({ client: comments, subject: pricing });
        return () => h(CommentLayer, { comments: state, upload });
      },
    }), { attachTo: document.body, global }));
    await vi.waitFor(() => expect(comments.status).toBe("ready"));
    state.startDraft("page");
    await flushPromises();
    addFiles(wrapper, [new File(["png"], "shot.png", { type: "image/png" })]);
    await wrapper.get("textarea").setValue("Uploaded shot");
    await wrapper.get("form").trigger("submit");
    await wrapper.get("form").trigger("submit");
    expect(upload).toHaveBeenCalledTimes(1);
    if (replace) {
      state.cancelDraft();
      await flushPromises();
      state.startDraft("page");
      state.draft.value!.body = "Replacement draft";
    }
    finish(["uploads/shot.png"]);
    await flushPromises();
    expect(create).toHaveBeenCalledTimes(replace ? 0 : 1);
    if (replace) expect(state.draft.value).toMatchObject({ attachments: [], body: "Replacement draft" });
    else expect(comments.threads[0]!.messages[0]!.attachments).toEqual(["uploads/shot.png"]);
  });
});

describe("RPC attachments", () => {
  it.each<Component>([CommentPanel, CommentLayer])("uploads files in $name through the shipped RPC transport", async Component => {
    const fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const { operation, input } = operationRpcRequest(url, init?.body) as { operation: string, input: { attachments: string[], body: string } };
      return operationRpcResponse(url, { ok: true, output: operation === "comments.list" ? [] : thread(1, {
        messages: [message("message-1", { attachments: input.attachments, body: input.body })],
      }) });
    });
    const transport = createRpcTransport({ fetch });
    const comments = createCommentsClient({ transport, user: ana });
    const upload = vi.fn(async () => ["uploads/shot.png"]);
    let state!: ReturnType<typeof useComments>;
    const wrapper = keep(mount(defineComponent({
      setup() {
        state = useComments({ client: comments, subject: pricing });
        return () => h(Component, { comments: state, upload });
      },
    }), { attachTo: document.body, global }));
    await vi.waitFor(() => expect(comments.status).toBe("ready"));
    if (Component === CommentLayer) {
      state.startDraft("page");
      await flushPromises();
    }
    addFiles(wrapper, [new File(["png"], "shot.png", { type: "image/png" })]);
    await wrapper.get("textarea").setValue("Uploaded shot");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(upload).toHaveBeenCalledOnce();
    expect(comments.threads[0]!.messages[0]!.attachments).toEqual(["uploads/shot.png"]);
  });

  it.each<Component>([CommentPanel, CommentLayer])("disables uploads in $name when the transport opts out", async Component => {
    const transport = createRpcTransport({ fetch: async url => operationRpcResponse(url, { ok: true, output: [] }) });
    transport.supportsAttachments = false;
    const comments = createCommentsClient({ transport, user: ana });
    const upload = vi.fn(async () => ["uploads/shot.png"]);
    let state!: ReturnType<typeof useComments>;
    const wrapper = keep(mount(defineComponent({
      setup() {
        state = useComments({ client: comments, subject: pricing });
        return () => h(Component, { comments: state, upload });
      },
    }), { attachTo: document.body, global }));
    await vi.waitFor(() => expect(comments.status).toBe("ready"));
    if (Component === CommentLayer) {
      state.startDraft("page");
      await flushPromises();
    }
    expect(wrapper.find("input[type=file]").exists()).toBe(false);
    expect(upload).not.toHaveBeenCalled();
  });
});

describe("CommentPanel rows", () => {
  async function panel(threads: CommentThreadModel[], props: Record<string, unknown> = {}, slots: Record<string, unknown> = {}) {
    const comments = client(threads);
    const wrapper = keep(mount(CommentPanel, { attachTo: document.body, global, props: { client: comments, subject: pricing, ...props }, slots }));
    await vi.waitFor(() => expect(comments.status).toBe("ready"));
    await flushPromises();
    return wrapper;
  }

  it("previews a message as plain text and keeps mention names", async () => {
    const wrapper = await panel([thread(1, { messages: [message("m1", { body: "**Pro** plan for `@Ben Soto`, see [docs](https://x.test)", mentions: ["ben"] })] })]);
    expect(wrapper.get("[data-slot=comment-list-text]").text()).toBe("Pro plan for @Ben Soto, see docs");
  });

  it("previews the quoted text when the first message has no text", async () => {
    const wrapper = await panel([thread(1, { anchor: { exact: "Pricing table", kind: "text" } as CommentThreadModel["anchor"], messages: [message("m1", { body: "" })] })]);
    expect(wrapper.get("[data-slot=comment-list-text]").text()).toBe("Pricing table");
  });

  it("takes a preview and a row slot with the thread", async () => {
    const preview = await panel([thread(1)], {}, { preview: ({ thread: item }: { thread: CommentThreadModel }) => h("em", `Note ${item.n}`) });
    expect(preview.get("[data-slot=comment-list-text]").html()).toContain("<em>Note 1</em>");
    const row = await panel([thread(1)], {}, { row: ({ thread: item }: { thread: CommentThreadModel }) => h("span", { class: "own" }, `Row ${item.n}`) });
    expect(row.get("[data-slot=comment-panel-item]").text()).toBe("Row 1");
    expect(row.find("[data-slot=comment-list-number]").exists()).toBe(false);
  });

  it("gives the row slots the default text, so a preview slot keeps it for the rows it does not change", async () => {
    const suggestion = thread(2, { messages: [message("m2", { body: "" })], metadata: { suggestion: "Starter" } });
    const wrapper = await panel([thread(1, { messages: [message("m1", { body: "**Pro** plan" })] }), suggestion], {}, {
      preview: ({ thread: item, text }: CommentRowSlotScope) => (item.metadata?.suggestion ? h("ins", String(item.metadata.suggestion)) : text),
    });
    const texts = Object.fromEntries(wrapper.findAll("[data-slot=comment-panel-item]").map((row) => [row.attributes("data-thread-id"), row.get("[data-slot=comment-list-text]").html()]));
    expect(texts["thread-1"]).toContain(">Pro plan<");
    expect(texts["thread-2"]).toContain("<ins>Starter</ins>");
  });

  it("groups rows under headings after the threads without a group", async () => {
    const group = (item: CommentThreadModel) => (item.n < 3 ? "From earlier versions" : undefined);
    const wrapper = await panel([thread(1), thread(2), thread(3)], { group });
    const sections = wrapper.findAll("[data-slot=comment-panel-groups] > *");
    expect(sections.map(section => section.attributes("data-slot"))).toEqual(["comment-panel-items", "comment-panel-group"]);
    expect(sections[0]!.findAll("[data-slot=comment-panel-item]").map(row => row.attributes("data-thread-id"))).toEqual(["thread-3"]);
    expect(wrapper.get("[data-slot=comment-panel-group-header]").text()).toBe("From earlier versions");
    expect(sections[1]!.findAll("[data-slot=comment-panel-item]")).toHaveLength(2);

    const custom = await panel([thread(1)], { group }, { "group-header": ({ group: label, threads }: { group: string; threads: CommentThreadModel[] }) => h("span", `${label} (${threads.length})`) });
    expect(custom.get("[data-slot=comment-panel-group-header]").text()).toBe("From earlier versions (1)");
  });
});

describe("sizes", () => {
  const sizes = (wrapper: VueWrapper) => wrapper.findAll("[data-size]")
    .filter(element => element.attributes("data-slot")?.startsWith("comment-"))
    .map(element => `${element.attributes("data-slot")}: ${element.attributes("data-size")}`);

  it("is md by default", () => {
    const wrapper = keep(mount(CommentThread, { global, props: { thread: thread(1), user: ana } }));
    expect(sizes(wrapper)).toEqual(["comment-thread: md", "comment-reply: md", "comment-composer: md"]);
  });

  it("gives a small thread's size to its messages, its reply box, and its edit box", async () => {
    const own = thread(1, { messages: [message("m1", { author: ana }), message("m2", { author: ben, threadId: "thread-1" })] });
    const wrapper = keep(mount(CommentThread, { global, props: { onEdit: () => {}, size: "sm", thread: own, user: ana } }));
    expect(sizes(wrapper)).toEqual(["comment-thread: sm", "comment-reply: sm", "comment-reply: sm", "comment-composer: sm"]);
    await wrapper.get("button[aria-label=Edit]").trigger("click");
    expect(wrapper.get("[data-slot=comment-reply] [data-slot=comment-composer]").attributes("data-size")).toBe("sm");
  });

  it("gives the size to the hover card", () => {
    const wrapper = keep(mount(CommentThread, { global, props: { preview: true, size: "sm", thread: thread(1) } }));
    expect(sizes(wrapper)).toEqual(["comment-thread: sm", "comment-reply: sm"]);
  });
});

describe("icons", () => {
  const IconStub = defineComponent({ setup: (_props, { attrs }) => () => h("span", { "data-icon": attrs.name }) });
  const icons = (wrapper: VueWrapper) => [
    ...wrapper.findAll("button[aria-label]").map(button => `${button.attributes("aria-label")}: ${button.attributes("icon") ?? button.element.querySelector("[data-icon]")?.getAttribute("data-icon")}`),
    ...wrapper.findAll("[data-icon]").map(icon => `icon: ${icon.attributes("data-icon")}`),
  ];

  it("takes each icon from the app's icon config and follows its changes", async () => {
    const names = ref<Record<string, string>>({ arrowUp: "i-ph-arrow-up", check: "i-ph-check", close: "i-ph-x", delete: "i-ph-trash", edit: "i-ph-pencil", file: "i-ph-file", plus: "i-ph-plus" });
    const wrapper = keep(mount(CommentThread, {
      global: { ...global, stubs: { ...global.stubs, ViteHubIcon: IconStub }, plugins: [createViteHubUI({ icons: names })] },
      props: { attachmentUrl: () => "/spec.pdf", onDelete: () => {}, onEdit: () => {}, thread: thread(1, { messages: [message("m1", { attachments: ["spec.pdf"] })] }), user: ana },
    }));
    expect(icons(wrapper)).toEqual(expect.arrayContaining([
      "Resolve: i-ph-check",
      "Close: i-ph-x",
      "Edit: i-ph-pencil",
      "Delete: i-ph-trash",
      "Add attachment: i-ph-plus",
      "Reply: i-ph-arrow-up",
      "icon: i-ph-file",
    ]));
    names.value = { ...names.value, edit: "i-ph-pencil-simple" };
    await flushPromises();
    expect(icons(wrapper)).toContain("Edit: i-ph-pencil-simple");
  });

  it("uses the same bubble for links, page tabs and mode buttons and keeps each action accessible", async () => {
    const active = ref(false);
    const trigger = keep(mount(() => h(CommentTrigger, {
      active: active.value,
      count: 3,
      unseen: 2,
      onClick: () => { active.value = !active.value; },
    })));
    const path = () => trigger.get("svg path").attributes("d");
    expect(path()).toBe(commentIconPath());
    expect(trigger.attributes("aria-label")).toBe("Comments, 3 open, 2 new since you last looked");
    expect(trigger.get("[data-unseen]").text()).toBe("2 new");
    await trigger.trigger("click");
    expect(trigger.attributes("aria-pressed")).toBe("true");
    expect(path()).toBe(commentIconPath(true));
    expect(trigger.find("[data-unseen]").exists()).toBe(false);
    expect(trigger.get("[data-slot=comment-count]").text()).toBe("3");

    const link = keep(mount(CommentTrigger, { props: { href: "/?vitehub=comments", iconOnly: true }, attrs: { "aria-label": "Comment on site" } }));
    expect(link.element.tagName).toBe("A");
    expect(link.attributes("aria-label")).toBe("Comment on site");
    expect(link.attributes("aria-pressed")).toBeUndefined();
    expect(link.text()).toBe("");
    expect(link.get("svg path").attributes("d")).toBe(commentIconPath());

    const tab = keep(mount(CommentTrigger, { attrs: { "aria-expanded": false }, slots: { default: () => "Page" } }));
    expect(tab.attributes("aria-expanded")).toBe("false");
    expect(tab.attributes("aria-pressed")).toBeUndefined();
    expect(tab.text()).toBe("Page");
    expect(tab.get("svg path").attributes("d")).toBe(commentIconPath());
  });

  it("replaces the toolbar icons through slots", () => {
    const Toolbar = defineComponent({
      setup: () => {
        const comments = useComments({ client: client(), subject: pricing });
        return () => h(CommentToolbar, { comments }, {
          "mode-icon": () => h("i", { "data-icon": "chat" }),
          "list-icon": () => h("i", { "data-icon": "list" }),
          "page-icon": () => h("i", { "data-icon": "note" }),
        });
      },
    });
    const wrapper = keep(mount(Toolbar, { global }));
    expect(wrapper.findAll("button").map(button => `${button.attributes("aria-label")}: ${button.find("[data-icon]").attributes("data-icon")}`))
      .toEqual(["Comment mode: chat", "Comment list, 0 on this page: list", "Comment on page: note"]);
    expect(wrapper.find("[data-slot=comment-icon]").exists()).toBe(false);
  });
});

describe("thread permissions", () => {
  const own = thread(1, { messages: [message("m1", { author: ana }), message("m2", { author: ben, threadId: "thread-1" })] });
  const labels = (wrapper: VueWrapper) => wrapper.findAll("button[aria-label]").map(button => button.attributes("aria-label"));

  it("shows no controls to a reader without a user", () => {
    const wrapper = keep(mount(CommentThread, { global, props: { onDelete: () => {}, onEdit: () => {}, thread: own } }));
    expect(labels(wrapper)).not.toContain("Resolve");
    expect(wrapper.find("[data-slot=comment-reply-actions]").exists()).toBe(false);
    expect(wrapper.find("[data-slot=comment-composer]").exists()).toBe(false);
  });

  it("takes can from useComments() inside a layer or panel", async () => {
    const comments = createCommentsClient({ transport: createMemoryTransport({ threads: [own], user: ben, users: [ana, ben] }), user: ben });
    const wrapper = keep(mount(defineComponent({
      setup() {
        const state = useComments({ can: (action, { thread: item }) => (action === "resolve" ? item.author.id === ben.id : action !== "delete"), client: comments, subject: pricing });
        return () => h(CommentPanel, { comments: state, thread: "thread-1" });
      },
    }), { attachTo: document.body, global }));
    await vi.waitFor(() => expect(wrapper.find("[data-slot=comment-thread]").exists()).toBe(true));
    expect(labels(wrapper)).not.toContain("Resolve");
    expect(labels(wrapper)).toContain("Edit");
    expect(labels(wrapper)).not.toContain("Delete");
    expect(wrapper.find("[data-slot=comment-thread] [data-slot=comment-composer]").exists()).toBe(true);
  });
});

describe("review fixes", () => {
  it.each(["https://files.test/notes.txt", "/files/notes.txt", "blob:https://files.test/notes"])("keeps a supported attachment URL: %s", (url) => {
    const wrapper = keep(mount(CommentReply, {
      global,
      props: { attachmentUrl: () => url, message: message("m1", { attachments: ["notes.txt"] }) },
    }));
    expect(wrapper.get("[data-slot=comment-reply-attachments] a").attributes("href")).toBe(url);
  });

  it.each(["javascript:alert(1)", "java\nscript:alert(1)", "data:text/html,<script>alert(1)</script>"])("renders an unsafe attachment URL as a file name: %s", (url) => {
    const wrapper = keep(mount(CommentReply, {
      global,
      props: { attachmentUrl: () => ({ name: "notes.txt", url }), message: message("m1", { attachments: ["notes"] }) },
    }));
    expect(wrapper.find("[data-slot=comment-reply-attachments] a").exists()).toBe(false);
    expect(wrapper.get("[data-slot=comment-reply-attachments]").text()).toBe("notes.txt");
  });

  it("keeps the submitted files fixed while a layer comment is being created", async () => {
    const comments = client();
    const create = comments.transport.create.bind(comments.transport);
    let finish!: () => void;
    vi.spyOn(comments.transport, "create").mockImplementation(async (input) => {
      await new Promise<void>(resolve => { finish = resolve; });
      return create(input);
    });
    let state!: ReturnType<typeof useComments>;
    const wrapper = keep(mount(defineComponent({
      setup() {
        state = useComments({ client: comments, subject: pricing });
        return () => h(CommentLayer, { comments: state, upload: async () => ["uploads/shot.png"] });
      },
    }), { attachTo: document.body, global }));
    await vi.waitFor(() => expect(comments.status).toBe("ready"));
    state.startDraft("page");
    await flushPromises();
    const shot = new File(["png"], "shot.png", { type: "image/png" });
    addFiles(wrapper, [shot]);
    await wrapper.get("textarea").setValue("Uploaded shot");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(wrapper.get("input[type=file]").attributes("disabled")).toBeDefined();
    expect(wrapper.get("[aria-label='Remove shot.png']").attributes("disabled")).toBeDefined();
    addFiles(wrapper, [new File(["text"], "new.txt")]);
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(drop, "dataTransfer", { value: { files: [new File(["text"], "dropped.txt")], types: ["Files"] } });
    wrapper.get("[data-slot=comment-composer]").element.dispatchEvent(drop);
    await flushPromises();
    expect(wrapper.getComponent(CommentComposer).props("files")).toEqual([shot]);
    finish();
    await flushPromises();
    expect(state.draft.value).toBeNull();
    expect(comments.threads[0]!.messages[0]!.attachments).toEqual(["uploads/shot.png"]);
  });

  it("marks a mention whose name changed case after it was picked", async () => {
    const wrapper = keep(mount(CommentReply, { global, props: { message: message("m1", { body: "Hi @ben soto", mentions: ["ben"] }), people: [ben] } }));
    await vi.waitFor(() => expect(wrapper.find("[data-slot=comment-mention]").exists()).toBe(true));
    expect(wrapper.get("[data-slot=comment-mention]").text()).toBe("@Ben Soto");
  });

  it("keeps the menu closed when a lookup that Esc overtook comes back", async () => {
    let finish!: (people: CommentUser[]) => void;
    const users = vi.fn((query: string) => (query === "b" ? Promise.resolve([ben]) : new Promise<CommentUser[]>(resolve => { finish = resolve; })));
    const wrapper = keep(mount(CommentComposer, { attachTo: document.body, global, props: { autofocus: false, guard: false, users } }));
    const field = wrapper.get("textarea");
    await field.setValue("@b");
    await vi.waitFor(() => expect(wrapper.find("[role=listbox]").exists()).toBe(true));
    await field.setValue("@be");
    await field.trigger("keydown", { key: "Escape" });
    finish([ben]);
    await flushPromises();
    expect(wrapper.find("[role=listbox]").exists()).toBe(false);
  });

  it("does not send a layer draft that changed during its upload", async () => {
    let finish!: (keys: string[]) => void;
    const upload = vi.fn(() => new Promise<string[]>(resolve => { finish = resolve; }));
    const comments = client();
    const create = vi.spyOn(comments.transport, "create");
    let state!: ReturnType<typeof useComments>;
    const wrapper = keep(mount(defineComponent({
      setup() {
        state = useComments({ client: comments, subject: pricing });
        return () => h(CommentLayer, { comments: state, upload });
      },
    }), { attachTo: document.body, global }));
    await vi.waitFor(() => expect(comments.status).toBe("ready"));
    state.startDraft("page");
    await flushPromises();
    addFiles(wrapper, [new File(["png"], "shot.png", { type: "image/png" })]);
    await wrapper.get("textarea").setValue("First text");
    await wrapper.get("form").trigger("submit");
    await wrapper.get("textarea").setValue("Second text");
    finish(["uploads/shot.png"]);
    await flushPromises();
    expect(create).not.toHaveBeenCalled();
    expect(state.draft.value).toMatchObject({ body: "Second text" });
  });

  it("does not post a panel comment to the next subject, and empties the box for it", async () => {
    let finish!: (keys: string[]) => void;
    const upload = vi.fn(() => new Promise<string[]>(resolve => { finish = resolve; }));
    const comments = client();
    const create = vi.spyOn(comments.transport, "create");
    const subject = ref(pricing);
    const wrapper = keep(mount(defineComponent({
      setup: () => () => h(CommentPanel, { client: comments, subject: subject.value, upload }),
    }), { attachTo: document.body, global }));
    await vi.waitFor(() => expect(comments.status).toBe("ready"));
    addFiles(wrapper, [new File(["png"], "shot.png", { type: "image/png" })]);
    await wrapper.get("textarea").setValue("About pricing");
    await wrapper.get("form").trigger("submit");
    subject.value = { id: "/about", kind: "page" };
    await flushPromises();
    finish(["uploads/shot.png"]);
    await flushPromises();
    expect(create).not.toHaveBeenCalled();
    expect(wrapper.get("textarea").element).toHaveProperty("value", "");
  });

  it("lets the next subject send while an upload for the old one never settles", async () => {
    const upload = vi.fn((files: File[]) => (files[0]!.name === "stuck.png" ? new Promise<string[]>(() => {}) : Promise.resolve(files.map(file => `uploads/${file.name}`))));
    const comments = client();
    const subject = ref(pricing);
    const wrapper = keep(mount(defineComponent({
      setup: () => () => h(CommentPanel, { client: comments, subject: subject.value, upload }),
    }), { attachTo: document.body, global }));
    await vi.waitFor(() => expect(comments.status).toBe("ready"));
    addFiles(wrapper, [new File(["png"], "stuck.png", { type: "image/png" })]);
    await wrapper.get("textarea").setValue("About pricing");
    await wrapper.get("form").trigger("submit");
    subject.value = { id: "/about", kind: "page" };
    await flushPromises();
    await wrapper.get("textarea").setValue("About us");
    await wrapper.get("form").trigger("submit");
    await vi.waitFor(() => expect(comments.threads.map(item => item.messages[0]!.body)).toEqual(["About us"]));
    expect(comments.threads[0]!.subject).toEqual({ id: "/about", kind: "page" });
  });

  it("sends a reply of files alone through a client", async () => {
    const comments = client([thread(1)]);
    await comments.start();
    await comments.reply({ attachments: ["uploads/shot.png"], body: "", threadId: "thread-1" });
    expect(comments.threads[0]!.messages.at(-1)).toMatchObject({ attachments: ["uploads/shot.png"], body: "" });
  });
});

describe("agent messages and replies since resolved", () => {
  const claude = { id: "claude-code", image: "/agents/claude.svg", name: "Claude" };
  const resolvedBy = { status: "resolved" as const, resolvedAt: 2_000, resolvedBy: ana };

  it("shows an agent's message as the agent with the person beside it, and its logo", () => {
    const wrapper = keep(mount(CommentThread, {
      attachTo: document.body,
      global,
      props: { thread: thread(1, { messages: [message("m1"), message("m2", { actor: claude, createdAt: 1_500 })] }), user: ana },
    }));
    const authors = wrapper.findAll("[data-slot=comment-reply-author]");
    expect(authors.map(author => author.text())).toEqual(["Ana Ruiz", "Claude (Ana Ruiz)"]);
    expect(authors[1]!.attributes("data-agent")).toBe("true");
    const images = wrapper.findAll("[data-slot=comment-reply] [data-slot=avatar-stack-image]");
    expect(images.map(image => image.attributes("src"))).toEqual(["/agents/claude.svg"]);
  });

  it("puts a reply since the thread was resolved below the Resolved line, and keeps the thread resolved", async () => {
    const onReopen = vi.fn().mockResolvedValue(undefined);
    const later = thread(1, { ...resolvedBy, messages: [message("m1"), message("m2", { actor: claude, createdAt: 3_000 })] });
    const wrapper = keep(mount(CommentThread, { attachTo: document.body, global, props: { onReopen, thread: later, user: ana } }));
    const messages = wrapper.get("[data-slot=comment-thread-messages]").element;
    expect([...messages.children].map(child => child.getAttribute("data-slot"))).toEqual(["comment-reply", "marker", "comment-reply"]);
    expect(messages.children[1]!.textContent).toBe("Resolved by Ana Ruiz");
    expect(wrapper.find("[aria-label=Resolve]").exists()).toBe(false);
    await wrapper.get("[aria-label=Reopen]").trigger("click");
    expect(onReopen).toHaveBeenCalledOnce();

    const quiet = thread(2, { ...resolvedBy, messages: [message("m3"), message("m4", { createdAt: 1_500 })] });
    const done = keep(mount(CommentThread, { attachTo: document.body, global, props: { thread: quiet, user: ana } }));
    expect(done.find("[aria-label=Reopen]").exists()).toBe(true);
    expect([...done.get("[data-slot=comment-thread-messages]").element.children].at(-1)?.textContent).toContain("Resolved by Ana Ruiz");
  });

  it("lists a resolved thread with a later reply under Resolved only", async () => {
    const comments = client([
      thread(1),
      thread(2, { ...resolvedBy, messages: [message("m2"), message("m3", { actor: claude, createdAt: 3_000 })] }),
      thread(3, { ...resolvedBy }),
    ]);
    const wrapper = keep(mount(CommentPanel, { attachTo: document.body, global, props: { client: comments, subject: pricing } }));
    await vi.waitFor(() => expect(comments.status).toBe("ready"));
    await flushPromises();
    expect(wrapper.findAll("[data-slot=comment-panel-filter]").map(button => button.text())).toEqual(["Open 1", "Resolved 2"]);
    expect(wrapper.findAll("[data-slot=comment-panel-item]").map(row => row.attributes("data-thread-id"))).toEqual(["thread-1"]);
    expect(wrapper.find("[data-slot=comment-panel-group-header]").exists()).toBe(false);

    await wrapper.findAll("[data-slot=comment-panel-filter]")[1]!.trigger("click");
    expect(wrapper.findAll("[data-slot=comment-panel-item]").map(row => row.attributes("data-thread-id"))).toEqual(["thread-2", "thread-3"]);
    expect(wrapper.find("[data-slot=comment-panel-group-header]").exists()).toBe(false);
  });
});

describe("composer layout", () => {
  async function draftLayer() {
    const comments = client();
    let state!: ReturnType<typeof useComments>;
    const wrapper = keep(mount(defineComponent({
      setup() {
        state = useComments({ client: comments, subject: pricing });
        return () => h(CommentLayer, { comments: state });
      },
    }), { attachTo: document.body, global }));
    await vi.waitFor(() => expect(comments.status).toBe("ready"));
    return { state, wrapper };
  }

  it("puts the reply box of a thread and the box of a panel on one row, and leaves a standalone box bordered", async () => {
    const reply = keep(mount(CommentThread, { attachTo: document.body, global, props: { thread: thread(1), user: ana } }));
    expect(reply.get("[data-slot=comment-thread] > [data-slot=comment-composer]").attributes("data-layout")).toBe("row");

    const comments = client([thread(1)]);
    const panel = keep(mount(CommentPanel, { attachTo: document.body, global, props: { client: comments, subject: pricing } }));
    await vi.waitFor(() => expect(comments.status).toBe("ready"));
    await flushPromises();
    expect(panel.get("[data-slot=comment-panel-composer] > [data-slot=comment-composer]").attributes("data-layout")).toBe("row");

    const box = (layout?: "row") =>
      keep(mount(withState(() => h(CommentComposer, { autofocus: false, guard: false, layout })), { attachTo: document.body, global }))
        .get("[data-slot=comment-composer]").attributes("data-layout");
    expect(box()).toBe("box");
    expect(box("row")).toBe("row");
  });

  it("opens a new comment on the layer in the compact card composer", async () => {
    const { state, wrapper } = await draftLayer();
    const target = document.createElement("div");
    document.body.append(target);
    state.startDraft(target, { point: { x: 100, y: 100 } });
    await flushPromises();
    const card = wrapper.get("[data-slot=comment-card][data-kind=composer]");
    expect(card.get("textarea").attributes("placeholder")).toBe("Comment, ↵ to send");
    expect(card.find("input[type=file]").exists()).toBe(false);
    expect(card.get("[data-slot=comment-card-composer] > [data-slot=comment-composer]").attributes())
      .toMatchObject({ "data-frame": "none", "data-layout": "row", "data-size": "sm" });
  });

  it("frames a box itself unless told that its parent does", () => {
    const frame = (value?: "none") =>
      keep(mount(CommentComposer, { global, props: { autofocus: false, frame: value } })).get("[data-slot=comment-composer]").attributes("data-frame");
    expect(frame()).toBe("field");
    expect(frame("none")).toBe("none");
  });

  it("moves attach and send under the text of a row box once it wraps, and back once it fits beside them", async () => {
    const composerOf = (element: Element) => element.closest("[data-slot=comment-composer]");
    const wide = (element: Element) => composerOf(element)?.getAttribute("data-multiline") === "true";
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.getAttribute("data-slot") === "prompt-input-group" ? 288 : 0;
    });
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute("data-slot") !== "prompt-input-textarea") return 0;
      return wide(this) ? 288 : 224;
    });
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) {
      if (!(this instanceof HTMLTextAreaElement)) return 0;
      const width = this.style.maxWidth ? Number.parseFloat(this.style.maxWidth) : wide(this) ? 288 : 224;
      return Math.max(1, Math.ceil((this.value.length * 10) / width)) * 21 + 7;
    });
    const wrapper = keep(mount(CommentComposer, { attachTo: document.body, global, props: { autofocus: false, guard: false, layout: "row", size: "sm" } }));
    const field = wrapper.get("textarea").element;
    Object.assign(field.style, { lineHeight: "21px", paddingBottom: "3.5px", paddingTop: "3.5px" });
    const controls = () => wrapper.get("[data-slot=prompt-input-toolbar]").findAll("button, textarea").map((control) => control.attributes("data-slot"));
    const oneLine = ["prompt-input-attach", "prompt-input-textarea", "prompt-input-submit"];
    const multiline = async (length: number) => {
      await wrapper.setProps({ modelValue: "a".repeat(length) });
      return wrapper.get("[data-slot=comment-composer]").attributes("data-multiline") === "true";
    };

    expect(await multiline(20)).toBe(false);
    expect(controls()).toEqual(oneLine);
    field.focus();
    expect(await multiline(25)).toBe(true);
    expect(controls()).toEqual(["prompt-input-textarea", "prompt-input-attach", "prompt-input-submit"]);
    expect(wrapper.get("textarea").element).toBe(field);
    expect(document.activeElement).toBe(field);
    expect(await multiline(24)).toBe(true);
    wrapper.get<HTMLButtonElement>("[data-slot=prompt-input-attach]").element.focus();
    expect(await multiline(22)).toBe(false);
    await flushPromises();
    expect(controls()).toEqual(oneLine);
    expect(document.activeElement).toBe(wrapper.get("[data-slot=prompt-input-attach]").element);
    expect(await multiline(0)).toBe(false);
    await wrapper.setProps({ layout: "box", modelValue: "a".repeat(80) });
    expect(wrapper.get("[data-slot=comment-composer]").attributes("data-multiline")).toBeUndefined();
  });

  it.each([
    { viewport: 375, x: 40, left: 76, top: 72, width: 288 },
    { viewport: 375, x: 100, left: 79, top: 108, width: 288 },
    { viewport: 375, x: 350, left: 79, top: 108, width: 288 },
    { viewport: 240, x: 100, left: 8, top: 108, width: 224 },
  ])("fits a draft around the rendered pin at x=$x in a $viewport px viewport", async ({ viewport, x, left, top, width }) => {
    vi.spyOn(window, "innerWidth", "get").mockReturnValue(viewport);
    const { state, wrapper } = await draftLayer();
    const target = document.createElement("div");
    document.body.append(target);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return this.matches("[data-slot=comment-pin]") ? new DOMRect(x, 72, 28, 28) : new DOMRect();
    });
    state.startDraft(target, { point: { x, y: 100 } });
    await flushPromises();
    const card = wrapper.get<HTMLElement>("[data-slot=comment-card]").element;
    expect(card.style.left).toBe(`${left}px`);
    expect(card.style.top).toBe(`${top}px`);
    expect(card.style.width).toBe(`${width}px`);
  });

  it("draws attach as a ghost icon in a row box and as an outlined button in a bordered one", () => {
    const attach = (layout?: "row") =>
      keep(mount(withState(() => h(CommentComposer, { autofocus: false, guard: false, layout })), { attachTo: document.body, global }))
        .get('button[aria-label="Add attachment"]').attributes("data-variant");
    expect(attach()).toBe("outline");
    expect(attach("row")).toBe("ghost");
  });
});

describe("page island", () => {
  async function islandLayer(threads: CommentThreadModel[] = [], props: { readOnly?: boolean } = {}) {
    const comments = client(threads);
    let state!: ReturnType<typeof useComments>;
    const wrapper = keep(mount(defineComponent({
      setup() {
        state = useComments({ client: comments, subject: pricing });
        return () => h(CommentLayer, { comments: state, ...props });
      },
    }), { attachTo: document.body, global }));
    await vi.waitFor(() => expect(comments.status).toBe("ready"));
    await flushPromises();
    const island = () => wrapper.get("[data-slot=comment-page-island]");
    return { comments, island, state, wrapper };
  }

  it("opens a focused page composer on entry and restores the thread count on exit", async () => {
    const empty = await islandLayer();
    expect(empty.island().attributes("data-state")).toBe("none");
    empty.state.enter();
    await flushPromises();
    expect(empty.island().attributes("data-state")).toBe("compose");
    expect(empty.island().find("button[data-slot=comment-page-island-trigger]").exists()).toBe(false);
    expect(document.activeElement).toBe(empty.island().get("textarea").element);
    expect(empty.state.draft.value).toBeNull();
    empty.state.exit();
    await flushPromises();
    expect(empty.island().find("[data-slot=comment-page-island-card]").exists()).toBe(false);

    const target = { anchor: { kind: "element", selector: "#hero", x: 0, y: 0 } } as const;
    const { island, state } = await islandLayer([thread(1), thread(2, { author: ben }), thread(3, { status: "resolved" }), thread(4, target)]);
    expect(island().attributes("data-state")).toBe("count");
    expect(island().get("[data-slot=comment-page-island-label]").text()).toBe("2");
    expect(island().findAll("[data-slot=comment-page-island-faces] [data-slot=avatar-stack-item]")).toHaveLength(2);
    expect(island().get("[data-slot=comment-page-island-trigger]").attributes("aria-label")).toBe("2 comments on the whole page");
    expect(island().get("[data-slot=comment-page-island-card]").attributes("data-motion-appear"), "it does not play on page load").toBeUndefined();
    state.enter();
    await flushPromises();
    expect(island().find("[data-slot=comment-page-island-trigger]").exists()).toBe(false);
    expect(island().find("[data-slot=comment-page-island-item]").exists()).toBe(false);
    state.exit();
    await flushPromises();
    expect(island().get("[data-slot=comment-page-island-label]").text()).toBe("2");
  });

  it("hides the composer for readers and keeps it available when pins are hidden", async () => {
    const reader = await islandLayer([], { readOnly: true });
    reader.state.enter();
    await flushPromises();
    expect(reader.island().attributes("data-state")).toBe("none");

    const { island, state } = await islandLayer([thread(1)]);
    state.visibility.value = "hidden";
    await flushPromises();
    expect(island().attributes("data-state")).toBe("none");
    state.enter();
    await flushPromises();
    expect(island().attributes("data-state")).toBe("compose");
    expect(island().find("[data-slot=comment-page-island-faces]").exists()).toBe(false);
    expect(state.draft.value).toBeNull();
    expect(island().find("[data-slot=comment-page-island-item]").exists()).toBe(false);
  });

  it("starts and sends the whole-page draft on the first paste", async () => {
    const { island, state } = await islandLayer();
    state.enter();
    await flushPromises();
    expect(paste(island().get("textarea").element, "Whole page")).toBe(true);
    await vi.waitFor(() => expect(state.pageThreads.value).toMatchObject([{ messages: [{ body: "Whole page" }] }]));
  });

  it("opens the island with a focused box for a whole-page comment, with no pin on the page", async () => {
    const { island, state, wrapper } = await islandLayer();
    state.enter();
    await flushPromises();
    expect(state.draft.value).toBeNull();
    expect(island().attributes("data-state")).toBe("compose");
    const box = island().get("[data-slot=comment-page-island-composer] > [data-slot=comment-composer]");
    expect(box.attributes()).toMatchObject({ "data-frame": "none", "data-layout": "row" });
    await vi.waitFor(() => expect(document.activeElement).toBe(box.get("textarea").element));
    expect(wrapper.find("[data-slot=comment-pin]").exists()).toBe(false);
    expect(wrapper.find("[data-slot=comment-card]").exists()).toBe(false);

    await box.get("textarea").setValue("About the whole page");
    expect(state.draft.value?.anchor.kind).toBe("page");
    await box.get("form").trigger("submit");
    await vi.waitFor(() => expect(state.pageThreads.value).toHaveLength(1));
    expect(state.pageThreads.value[0]).toMatchObject({ anchor: { kind: "page" }, messages: [{ body: "About the whole page" }] });
    expect(wrapper.find("[data-slot=comment-pin]").exists()).toBe(false);
  });

  it("lists the whole-page threads in the open island and opens one in place", async () => {
    const { island, state, wrapper } = await islandLayer([thread(1), thread(2, { author: ben })]);
    await island().get("[data-slot=comment-page-island-trigger]").trigger("click");
    await flushPromises();
    expect(island().attributes("data-state")).toBe("open");
    const rows = island().findAll("[data-slot=comment-page-island-item]");
    expect(rows.map(row => row.attributes("data-thread-id"))).toEqual(["thread-1", "thread-2"]);
    await rows[0]!.trigger("click");
    await flushPromises();
    expect(state.opened.value?.id).toBe("thread-1");
    expect(island().find("[data-slot=comment-thread]").exists()).toBe(true);
    expect(wrapper.findAll("[data-slot=comment-thread]")).toHaveLength(1);
  });

  it("opens a whole-page thread named by the link in the island, not in a card on the page", async () => {
    const { island, state, wrapper } = await islandLayer([thread(1)]);
    state.open(state.pageThreads.value[0]!);
    await flushPromises();
    expect(island().attributes("data-state")).toBe("open");
    expect(island().get("[data-slot=comment-thread]").text()).toContain("Comment 1");
    expect(wrapper.findAll("[data-slot=comment-thread]")).toHaveLength(1);
  });

  it("closes with Esc when the box is empty, and keeps a typed comment", async () => {
    const { island, state } = await islandLayer();
    state.enter();
    await flushPromises();
    await island().get("textarea").setValue("Draft");
    await island().get("textarea").trigger("keydown", { key: "Escape" });
    await flushPromises();
    expect(island().attributes("data-state")).toBe("compose");
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
    await flushPromises();
    expect(island().attributes("data-state")).toBe("compose");

    await island().get("textarea").setValue("");
    await island().get("textarea").trigger("keydown", { key: "Escape" });
    await flushPromises();
    expect(state.draft.value).toBeNull();
    expect(island().attributes("data-state")).toBe("none");
  });
});
