// @vitest-environment happy-dom

import type { CommentUser } from "@vite-hub/comments/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  commentComposerLabels,
  commentComposerPlaceholders,
  commentComposerSendLabels,
  createCommentComposerCore,
  pastedFiles,
  type CommentComposerHost,
  type CommentComposerSubmit,
  type CommentComposerView,
} from "../src/internal/comment-composer-core.ts";
import { shakeEventName } from "../src/internal/comments-core.ts";

const ben: CommentUser = { id: "ben", name: "Ben Soto" };
const sofia: CommentUser = { id: "sofia", name: "Sofía Benítez" };
const shot = (name = "shot.png", type = "image/png") => new File(["x"], name, { type });

let made = 0;
let revoked: string[] = [];

beforeEach(() => {
  made = 0;
  revoked = [];
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:test/${++made}`);
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => void revoked.push(url));
  document.body.innerHTML = `<div id="box"><form><div data-slot="prompt-input-group"><button type="button" data-slot="prompt-input-attach"></button><textarea data-slot="prompt-input-textarea"></textarea></div></form></div>`;
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function setup(given: Partial<CommentComposerHost> & { text?: string; controlled?: boolean } = {}) {
  const box = document.getElementById("box")!;
  const field = box.querySelector("textarea")!;
  const view: CommentComposerView = { dragging: false, escaped: false, hint: undefined, localFiles: [], menu: null, multiline: false, pastedReply: undefined, shaking: null };
  const state = { busy: false, files: given.controlled ? [] as File[] : undefined, mentions: [] as string[], value: given.text ?? "" };
  const sent: CommentComposerSubmit[] = [];
  const cancel = vi.fn();
  const picked = new Map<string, string>();
  field.value = state.value;
  const host: CommentComposerHost = {
    accept: () => undefined,
    allowEmpty: () => undefined,
    attachments: () => true,
    bubbleEscape: () => false,
    busy: () => state.busy,
    cancel,
    files: () => state.files,
    guard: () => true,
    layout: () => "box",
    mentions: () => state.mentions,
    menuId: "m",
    personOf: (id) => (id === ben.id ? ben : undefined),
    participants: () => [],
    picked,
    root: () => box,
    search: () => async () => [ben, sofia],
    self: () => undefined,
    setFiles: (next) => {
      if (state.files) state.files = next;
    },
    setMentions: (ids) => (state.mentions = ids),
    setValue: (value) => {
      state.value = value;
      field.value = value;
    },
    settled: () => Promise.resolve(),
    submit: (payload) => void sent.push(payload),
    value: () => state.value,
    variant: () => "comment",
    view,
    ...given,
  };
  const core = createCommentComposerCore(host);
  const type = async (text: string) => {
    state.value = text;
    field.value = text;
    field.setSelectionRange(text.length, text.length);
    core.on.inputCapture({ target: field } as unknown as Event);
    await vi.waitFor(() => expect(view.menu).not.toBeNull());
  };
  const key = (name: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: name, ...init });
    Object.defineProperty(event, "target", { value: field });
    core.on.keydownCapture(event);
    return event;
  };
  return { box, cancel, core, field, key, sent, state, type, view };
}

describe("composer labels", () => {
  it("names the field, its placeholder and its send button for each variant", () => {
    expect(commentComposerLabels).toEqual({ comment: "Comment", edit: "Edit comment", reply: "Reply" });
    expect(commentComposerPlaceholders).toEqual({ comment: "Add a comment", edit: "Edit your comment", reply: "Reply" });
    expect(commentComposerSendLabels).toEqual({ comment: "Comment", edit: "Save", reply: "Reply" });
  });
});

describe("pastedFiles", () => {
  const clipboard = (text: string, files: File[]) => ({ files, getData: () => text }) as unknown as DataTransfer;

  it("takes every file of a paste without text, and only the pictures of a paste with text", () => {
    const files = [shot(), shot("notes.pdf", "application/pdf")];
    expect(pastedFiles(clipboard("", files))).toEqual(files);
    expect(pastedFiles(clipboard("some text", files))).toEqual([files[0]]);
  });
});

describe("composer core: mentions", () => {
  it("opens the menu for the text after @, moves with the arrows, and describes the list on the field", async () => {
    const { core, field, key, type, view } = setup();
    core.connect();
    await type("Hi @be");
    expect(view.menu).toMatchObject({ before: "Hi @be", failed: false, index: 0, query: "be", start: 3 });
    expect(view.menu?.items.map((person) => person.id)).toEqual(["ben", "sofia"]);
    expect(field.getAttribute("role")).toBe("combobox");
    expect(field.getAttribute("aria-expanded")).toBe("true");
    expect(field.getAttribute("aria-controls")).toBe("m-list");
    expect(field.getAttribute("aria-activedescendant")).toBe(core.optionId(0));
    expect(key("ArrowDown").defaultPrevented).toBe(true);
    expect(view.menu?.index).toBe(1);
    expect(field.getAttribute("aria-activedescendant")).toBe("m-option-1");
    key("ArrowDown");
    expect(view.menu?.index).toBe(0);
  });

  it("writes the chosen name over the token, keeps the id, and puts the caret after it", async () => {
    const { field, key, state, type, view } = setup();
    await type("Hi @be");
    key("ArrowDown");
    key("Enter");
    expect(state.value).toBe("Hi @Sofía Benítez ");
    expect(state.mentions).toEqual(["sofia"]);
    expect(view.menu).toBeNull();
    expect(field.getAttribute("aria-expanded")).toBe("false");
    expect(field.hasAttribute("aria-activedescendant")).toBe(false);
    await Promise.resolve();
    expect(field.selectionStart).toBe("Hi @Sofía Benítez ".length);
  });

  it("closes the menu on Escape and keeps it closed for that token", async () => {
    const { cancel, core, field, key, state, type, view } = setup();
    await type("@be");
    const event = key("Escape");
    expect(event.defaultPrevented).toBe(true);
    expect(view.menu).toBeNull();
    expect(view.escaped).toBe(false);
    state.value = field.value = "@ben";
    field.setSelectionRange(4, 4);
    core.on.inputCapture({ target: field } as unknown as Event);
    await new Promise((resolve) => setTimeout(resolve));
    expect(view.menu).toBeNull();
    expect(cancel).not.toHaveBeenCalled();
  });

  it("closes the menu when the caret leaves the token", async () => {
    const { core, field, type, view } = setup();
    await type("Hi @be");
    field.setSelectionRange(1, 1);
    core.on.select();
    expect(view.menu).toBeNull();
  });

  it("ignores a mention lookup from a previous connection", async () => {
    const pending = Promise.withResolvers<CommentUser[]>();
    const { core, field, view } = setup({ search: () => () => pending.promise });
    const stop = core.connect();
    field.value = "@be";
    field.setSelectionRange(3, 3);
    core.retryLookup();
    stop();
    const disconnect = core.connect();
    pending.resolve([ben]);
    await pending.promise;
    expect(view.menu).toBeNull();
    disconnect();
  });

  it("shows a failed lookup, and looks again on retry", async () => {
    const find = vi.fn<(query: string) => Promise<CommentUser[]>>().mockRejectedValueOnce(new Error("offline")).mockResolvedValue([ben]);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { core, type, view } = setup({ search: () => find });
    await type("@be");
    expect(view.menu).toMatchObject({ failed: true, items: [] });
    core.retryLookup();
    await vi.waitFor(() => expect(view.menu?.items).toEqual([ben]));
    expect(view.menu?.failed).toBe(false);
  });
});

describe("composer core: mention names", () => {
  const box = `<div id="box"><div data-slot="comment-composer-box"><form><div data-slot="prompt-input-group"><textarea data-slot="prompt-input-textarea"></textarea></div></form></div></div>`;
  const colored = () => [...document.querySelectorAll("[data-slot=comment-composer-mirror-mention]")].map((name) => name.textContent);

  it("writes the name of a person with a username, and the username only when the names are the same", async () => {
    const marta = { id: "marta", name: "Marta Ruiz", username: "marta" };
    const namesake = { id: "other", name: "Marta Ruiz", username: "marta-2" };
    const alone = setup({ search: () => async () => [marta] });
    await alone.type("@mar");
    alone.key("Enter");
    expect(alone.state.value).toBe("@Marta Ruiz ");
    const both = setup({ search: () => async () => [marta, namesake] });
    await both.type("@mar");
    both.key("Enter");
    expect(both.state.value).toBe("@marta ");
  });

  it("gives a reused label to the newly selected recipient", async () => {
    const people = [{ id: "agent", name: "River", username: "review" }, { id: "user", name: "River", username: "person" }];
    const { core, type, key, state, sent } = setup({ search: () => async () => people });
    await type("@rev");
    key("Enter");
    await Promise.resolve();
    await type("@per");
    key("Enter");
    expect(state.value).toBe("@River ");
    core.submit({ text: state.value });
    expect(sent[0]?.mentions).toEqual(["user"]);
  });

  it("rewrites an earlier display name when the next username is the same label", async () => {
    const people = [{ id: "agent", name: "River", username: "review-2" }, { id: "user", name: "River", username: "river" }];
    const { core, type, key, state, sent } = setup({ search: () => async () => people });
    await type("@rev");
    key("Enter");
    expect(state.value).toBe("@River ");
    await Promise.resolve();
    await type("@River @riv");
    key("ArrowDown");
    key("Enter");
    expect(state.value).toBe("@review-2 @river ");
    core.submit({ text: state.value });
    expect(sent[0]?.mentions).toEqual(["agent", "user"]);
  });

  it("drops a removed mention even if another name starts with it", () => {
    const { core, sent, state } = setup({ personOf: (id) => ({ id, name: id === "short" ? "Ana" : "Ana Ruiz" }) });
    state.mentions = ["short", "long"];
    core.submit({ text: "Hi @Ana Ruiz" });
    expect(sent[0]?.mentions).toEqual(["long"]);
  });

  it("sends the mention of a restored draft that holds the name or the username", () => {
    for (const text of ["Hi @Marta Ruiz", "Hi @marta"]) {
      const { core, sent, state } = setup({ personOf: () => ({ id: "marta", name: "Marta Ruiz", username: "marta" }) });
      state.mentions = ["marta"];
      core.submit({ text });
      expect(sent[0]?.mentions).toEqual(["marta"]);
    }
  });

  it("colors the chosen names while the text is written, and only those", async () => {
    document.body.innerHTML = box;
    const { core, field, key, state, type } = setup();
    const disconnect = core.connect();
    await type("Hi @be");
    expect(colored()).toEqual([]);
    key("Enter");
    await Promise.resolve();
    core.sync.lines();
    expect(colored()).toEqual(["@Ben Soto"]);
    await type(`${state.value}and @Sofía Benítez @`);
    expect(colored()).toEqual(["@Ben Soto"]);
    expect(document.querySelector("[data-slot=comment-composer-mirror]")?.textContent).toBe(`${field.value}\u200b`);
    await type("Hi @");
    expect(colored()).toEqual([]);
    expect(document.querySelector("[data-slot=comment-composer-mirror]")).toBeNull();
    disconnect();
  });
});

describe("composer core: submit", () => {
  it("sends the text, the files, and only the mentions whose name is still in the text", async () => {
    const { core, key, sent, state, type } = setup();
    await type("@be");
    key("Enter");
    await Promise.resolve();
    await type("@Ben Soto and @so");
    key("Enter");
    expect(state.mentions).toEqual(["ben", "sofia"]);
    state.mentions = [...state.mentions, "someone unknown"];
    const file = shot();
    core.addFiles([file]);
    core.submit({ text: "@Sofía Benítez look, not @Ben Sotomayor" });
    expect(sent).toEqual([{ body: "@Sofía Benítez look, not @Ben Sotomayor", files: [file], mentions: ["sofia"] }]);
  });

  it("does not send files without text in a new comment, and says why; a reply sends them", () => {
    const comment = setup();
    comment.core.addFiles([shot()]);
    comment.core.submit({ text: "" });
    expect(comment.sent).toEqual([]);
    expect(comment.view.hint).toBe("Write a comment to send with the files.");
    comment.core.addFiles([shot("two.png")]);
    expect(comment.view.hint).toBeUndefined();

    const reply = setup({ variant: () => "reply" });
    reply.core.addFiles([shot()]);
    reply.core.submit({ text: "" });
    expect(reply.sent).toHaveLength(1);

    const empty = setup({ variant: () => "reply" });
    empty.core.submit({ text: "" });
    expect(empty.sent).toEqual([]);
    expect(empty.view.hint).toBeUndefined();
  });

  it("sends nothing and takes no file while busy", () => {
    const { core, sent, state, view } = setup({ text: "Hello" });
    state.busy = true;
    core.submit({ text: "Hello" });
    expect(core.addFiles([shot()])).toHaveLength(1);
    expect(sent).toEqual([]);
    expect(view.localFiles).toEqual([]);
  });
});

describe("composer core: files", () => {
  it("takes the files that match accept, and none in an edit", () => {
    const picky = setup({ accept: () => "image/*" });
    expect(picky.core.addFiles([shot(), shot("notes.pdf", "application/pdf")]).map((file) => file.name)).toEqual(["shot.png"]);
    expect(picky.view.localFiles.map((file) => file.name)).toEqual(["shot.png"]);
    const edit = setup({ variant: () => "edit" });
    expect(edit.core.attachmentsOn()).toBe(false);
    expect(edit.core.addFiles([shot()])).toEqual([]);
  });

  it("reads the parent's list when there is one", () => {
    const { core, state } = setup({ controlled: true });
    const file = shot();
    core.addFiles([file]);
    expect(state.files).toEqual([file]);
    expect(core.files()).toBe(state.files);
  });

  it("removes one occurrence of a repeated controlled file", () => {
    const { core, state } = setup({ controlled: true });
    const file = shot();
    core.addFiles([file, file]);
    core.keepParts([core.partOf(file)]);
    expect(state.files).toEqual([file]);
  });

  it("gives each file one preview, and revokes it a second after the file leaves", () => {
    vi.useFakeTimers();
    const { core, view } = setup();
    core.connect();
    const [one, two] = [shot("one.png"), shot("two.png")];
    core.addFiles([one, two]);
    const parts = core.files().map(core.partOf);
    expect(parts.map((part) => part.url)).toEqual(["blob:test/1", "blob:test/2"]);
    expect(core.partOf(one)).toBe(parts[0]);
    core.keepParts([parts[1]!]);
    expect(view.localFiles).toEqual([two]);
    core.sync.files([two], [one, two]);
    vi.advanceTimersByTime(999);
    expect(revoked).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(revoked).toEqual(["blob:test/1"]);
  });

  it("sets the dragging flag only for a drag of files, and takes them on drop", () => {
    const { core, view } = setup();
    const file = shot();
    const drag = (types: string[]) => ({ dataTransfer: { files: [file], types }, preventDefault: vi.fn(), relatedTarget: null }) as unknown as DragEvent;
    core.on.dragover(drag(["text/plain"]));
    expect(view.dragging).toBe(false);
    core.on.dragover(drag(["Files"]));
    expect(view.dragging).toBe(true);
    core.on.dragleave(drag(["Files"]));
    expect(view.dragging).toBe(false);
    core.on.dragover(drag(["Files"]));
    core.on.drop(drag(["Files"]));
    expect(view.dragging).toBe(false);
    expect(view.localFiles).toEqual([file]);
    expect(core.takeOrigin()).toBe(document.querySelector("[data-slot=prompt-input-group]"));
    expect(core.takeOrigin()).toBeUndefined();
  });
});

describe("composer core: Escape and the shake", () => {
  it("shakes on the first Escape over content, forgets it after two seconds, and discards on the second", async () => {
    vi.useFakeTimers();
    const { cancel, core, key, state, view } = setup({ text: "Half a thought" });
    core.connect();
    key("Escape");
    expect(view.escaped).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(view.shaking).not.toBeNull();
    await vi.advanceTimersByTimeAsync(450);
    expect(view.shaking).toBeNull();
    await vi.advanceTimersByTimeAsync(1550);
    expect(view.escaped).toBe(false);
    key("Escape");
    key("Escape");
    await vi.advanceTimersByTimeAsync(0);
    expect(state.value).toBe("");
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("requires a fresh discard confirmation after reconnecting", async () => {
    vi.useFakeTimers();
    const { core, key, state, view } = setup({ text: "Draft" });
    const stop = core.connect();
    key("Escape");
    await vi.advanceTimersByTimeAsync(0);
    stop();
    await vi.advanceTimersByTimeAsync(2500);
    const disconnect = core.connect();
    key("Escape");
    expect(state.value).toBe("Draft");
    expect(view.escaped).toBe(true);
    expect(view.shaking).toBeNull();
    disconnect();
    await vi.advanceTimersByTimeAsync(0);
    expect(view.shaking).toBeNull();
  });

  it("cancels an empty box at once, and leaves Escape to the parent when asked", async () => {
    const plain = setup();
    plain.key("Escape");
    await Promise.resolve();
    expect(plain.cancel).toHaveBeenCalledOnce();
    const bubbling = setup({ bubbleEscape: () => true });
    expect(bubbling.key("Escape").defaultPrevented).toBe(false);
    expect(bubbling.cancel).not.toHaveBeenCalled();
  });

  it("forgets the first Escape when the content changes", () => {
    const { core, key, view } = setup({ text: "Half" });
    core.connect();
    key("Escape");
    core.sync.content();
    expect(view.escaped).toBe(false);
  });

  it("keeps the content while busy", async () => {
    const { cancel, key, state, view } = setup({ text: "On its way" });
    view.escaped = true;
    state.busy = true;
    key("Escape");
    await Promise.resolve();
    expect(state.value).toBe("On its way");
    expect(cancel).not.toHaveBeenCalled();
  });
});

describe("composer core: connect", () => {
  const press = () => document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));

  it("guards a press outside while connected, stops on cleanup, and connects again", async () => {
    const { box, cancel, core, state, view } = setup();
    press();
    expect(cancel).not.toHaveBeenCalled();
    const stop = core.connect();
    box.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(cancel).not.toHaveBeenCalled();
    press();
    expect(cancel).toHaveBeenCalledOnce();
    state.value = "Half";
    press();
    await vi.waitFor(() => expect(view.shaking).not.toBeNull());
    expect(cancel).toHaveBeenCalledOnce();
    stop();
    state.value = "";
    press();
    box.dispatchEvent(new CustomEvent(shakeEventName, { detail: { escape: true } }));
    expect(cancel).toHaveBeenCalledOnce();
    expect(view.escaped).toBe(false);
    const again = core.connect();
    press();
    expect(cancel).toHaveBeenCalledTimes(2);
    box.dispatchEvent(new CustomEvent(shakeEventName, { detail: { escape: true } }));
    expect(view.escaped).toBe(true);
    again();
  });

  it("does not guard when the parent decides", () => {
    const { cancel, core } = setup({ guard: () => false });
    const stop = core.connect();
    press();
    expect(cancel).not.toHaveBeenCalled();
    stop();
  });

  it("revokes the previews on cleanup and makes new ones after the next connect", () => {
    const { core } = setup();
    const stop = core.connect();
    const file = shot();
    core.addFiles([file]);
    expect(core.partOf(file).url).toBe("blob:test/1");
    stop();
    expect(revoked).toEqual(["blob:test/1"]);
    core.connect();
    expect(core.partOf(file).url).toBe("blob:test/2");
  });

  it("runs no reaction before connect or after cleanup", () => {
    vi.useFakeTimers();
    const { core, view } = setup();
    const file = shot();
    const reactions = () => {
      view.escaped = true;
      view.pastedReply = "Looks good";
      view.multiline = true;
      core.partOf(file);
      core.sync.content();
      core.sync.busy();
      core.sync.lines();
      core.sync.files([], [file]);
      vi.advanceTimersByTime(1000);
      expect(view).toMatchObject({ escaped: true, multiline: true, pastedReply: "Looks good" });
      expect(revoked).toEqual([]);
    };
    reactions();
    const stop = core.connect();
    expect(view.multiline).toBe(false);
    core.sync.busy();
    expect(view.pastedReply).toBeUndefined();
    stop();
    revoked = [];
    reactions();
  });
});

describe("composer core: paste to send", () => {
  it("sends pasted text as a reply and hides it from the field while the send runs", async () => {
    const { box, core, field, state, view } = setup({ variant: () => "reply" });
    const form = box.querySelector("form")!;
    const submit = vi.fn(() => (state.busy = true));
    form.requestSubmit = submit;
    core.connect();
    const event = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(event, "clipboardData", { value: { files: [], getData: (type: string) => (type === "text/plain" ? "Looks good" : "") } });
    Object.defineProperty(event, "target", { value: field });
    core.on.paste(event);
    expect(event.defaultPrevented).toBe(true);
    expect(state.value).toBe("Looks good");
    await vi.waitFor(() => expect(submit).toHaveBeenCalledOnce());
    expect(view.pastedReply).toBe("Looks good");
    expect(core.shownValue()).toBe("");
    state.busy = false;
    core.sync.busy();
    expect(view.pastedReply).toBeUndefined();
    expect(core.shownValue()).toBe("Looks good");
  });
});
