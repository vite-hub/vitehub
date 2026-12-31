// @vitest-environment happy-dom

import type { CommentMessage, CommentThread, CommentUser } from "@vite-hub/comments/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runInNewContext } from "node:vm";
import {
  commentAttachmentItems,
  commentErrorReason,
  commentLinkHref,
  commentMentionedNames,
  commentReplySnapshot,
  commentReplyUnchanged,
  commentSavedMentions,
  commentThreadMenu,
  commentThreadParticipants,
  commentThreadPeople,
  commentVia,
  createCommentTask,
  runCommentAction,
  watchThreadOutsidePress,
  type CommentTaskView,
} from "../src/internal/comment-thread-core.ts";
import { consumedPointerEvents, shakeEventName } from "../src/internal/comments-core.ts";

const ana: CommentUser = { id: "ana", name: "Ana Ruiz", username: "ana" };
const ben: CommentUser = { id: "ben", name: "Ben Soto", username: "ben" };
const cai: CommentUser = { id: "cai" };

const message = (overrides: Partial<CommentMessage> = {}): CommentMessage => ({
  attachments: [],
  author: ana,
  body: "Hello",
  createdAt: 1,
  id: "m1",
  mentions: [],
  threadId: "t1",
  ...overrides,
});

const thread = (messages: CommentMessage[], author = ana): CommentThread => ({
  anchor: { kind: "page" },
  author,
  createdAt: 1,
  id: "t1",
  messages,
  n: 1,
  scope: "site",
  status: "open",
  subject: { id: "/about", kind: "page" },
  updatedAt: 1,
});

describe("error text and links", () => {
  it("shows the message of an Error and a fixed line for anything else", () => {
    expect(commentErrorReason(new Error("Server said no"))).toBe("Server said no");
    expect(commentErrorReason(runInNewContext("new Error('From another realm')"))).toBe("From another realm");
    expect(commentErrorReason("nope")).toBe("That did not work. Try again.");
  });

  it("accepts a link only with an allowed protocol", () => {
    expect(commentLinkHref("https://a.test/x", ["https:"])).toBe("https://a.test/x");
    expect(commentLinkHref("/relative", ["https:"])).toBe("/relative");
    expect(commentLinkHref("javascript:alert(1)", ["http:", "https:"])).toBeUndefined();
    expect(commentLinkHref("blob:https://a.test/1", ["https:"])).toBeUndefined();
    expect(commentLinkHref("blob:https://a.test/1", ["https:", "blob:"])).toBe("blob:https://a.test/1");
    expect(commentLinkHref("http://[", ["http:"])).toBeUndefined();
    expect(commentLinkHref(undefined, ["http:"])).toBeUndefined();
  });

  it("describes the agent behind a message, with a link unless the message is compact", () => {
    const agent = message({ actor: { id: "bot", name: "Helper", url: "https://agent.test/run/1", via: "Helper bot" } });
    expect(commentVia(message(), false)).toBeUndefined();
    expect(commentVia(agent, false)).toEqual({ href: "https://agent.test/run/1", text: "via Helper bot" });
    expect(commentVia(agent, true)).toEqual({ href: undefined, text: "via Helper bot" });
    expect(commentVia(message({ actor: { id: "bot", name: "Helper", url: "javascript:1", via: "Helper bot" } }), false)?.href).toBeUndefined();
  });
});

describe("commentAttachmentItems", () => {
  const url = (key: string) => (key === "shot.png" ? "https://cdn.test/shot.png" : key === "doc.pdf" ? { name: "Plan.pdf", type: "application/pdf", url: "https://cdn.test/doc" } : key === "blob" ? { type: "image/png", url: "https://cdn.test/b" } : undefined);

  it("has nothing for a message without attachments", () => {
    expect(commentAttachmentItems(message(), url)).toEqual({ files: [], images: [] });
  });

  it("splits pictures from files and names each from its key or its link", () => {
    const items = commentAttachmentItems(message({ attachments: ["shot.png", "doc.pdf", "blob", "folder\\notes.txt", "missing.png"] }), url);
    expect(items.images).toEqual([
      { key: "shot.png", name: "shot.png", src: "https://cdn.test/shot.png" },
      { key: "blob", name: "blob", src: "https://cdn.test/b" },
    ]);
    expect(items.files).toEqual([
      { href: "https://cdn.test/doc", key: "doc.pdf", name: "Plan.pdf" },
      { href: undefined, key: "folder\\notes.txt", name: "notes.txt" },
      { href: undefined, key: "missing.png", name: "missing.png" },
    ]);
  });

  it("shows every attachment as a file without a URL function, and refuses an unsafe link", () => {
    expect(commentAttachmentItems(message({ attachments: ["a.png"] }), undefined)).toEqual({ files: [{ href: undefined, key: "a.png", name: "a.png" }], images: [] });
    expect(commentAttachmentItems(message({ attachments: ["a.png"] }), () => "javascript:alert(1)").images).toEqual([]);
  });

  it("takes a name without an extension for a picture and a name with another extension for a file", () => {
    const items = commentAttachmentItems(message({ attachments: ["plain", "data.csv"] }), (key) => `https://cdn.test/${key}`);
    expect(items.images.map((image) => image.key)).toEqual(["plain"]);
    expect(items.files.map((file) => file.key)).toEqual(["data.csv"]);
  });
});

describe("mentions", () => {
  it("names the people a message mentions: the stored name first, then the one in the text, then the person", () => {
    const sent = message({ mentionNames: { ana: "Ana (old)" }, mentions: ["ana", "ben", "cai", "gone"] });
    expect(commentMentionedNames(sent, [ana, ben, cai])).toEqual([{ id: "ana", name: "Ana (old)" }, { id: "ben", name: "Ben Soto" }, { id: "cai", name: "cai" }]);
    expect(commentMentionedNames({ ...sent, body: "Hi @ben" }, [ana, ben]).map(({ name }) => name)).toEqual(["Ana (old)", "ben"]);
    expect(commentMentionedNames(message({ body: "Hi @Ben Soto", mentions: ["ben"] }), [ben])).toEqual([{ id: "ben", name: "Ben Soto" }]);
  });

  it("returns empty immediately without scanning known people when a message has no mentions", () => {
    let read = 0;
    const known = new Proxy([ana, ben], {
      get(target, prop, receiver) {
        if (prop === Symbol.iterator || prop === "0" || prop === "1") read++;
        return Reflect.get(target, prop, receiver);
      },
    });
    expect(commentMentionedNames(message({ mentions: [] }), known)).toEqual([]);
    expect(read).toBe(0);
  });

  it("lets a later known person replace an earlier one", () => {
    expect(commentMentionedNames(message({ mentions: ["ben"] }), [ben, { id: "ben", name: "Benito" }])).toEqual([{ id: "ben", name: "Benito" }]);
  });

  it("keeps a newly selected shorter name when an edit replaces the recipient", () => {
    const original = message({ body: "@Ana Ruiz", mentions: ["long"] });
    const edit = { body: "@Ana Ruiz", mentions: ["short"], mentionNames: { short: "Ana" } };
    expect(commentSavedMentions(original, edit, [{ id: "long", name: "Ana Ruiz" }])).toEqual(["short"]);
  });

  it("checks a submitted prefix against a longer stored name missing from the directory", () => {
    const original = message({ body: "@Ana @Ana Ruiz", mentions: ["short", "long"] });
    const edit = { body: "@Ana Ruiz", mentions: ["short"], mentionNames: { short: "Ana" } };
    expect(commentSavedMentions(original, edit, [{ id: "short", name: "Ana" }, { id: "long", name: "Ana Ruiz" }])).toEqual(["long"]);
  });

  it("does not restore a removed name from the start of a new mention", () => {
    const original = message({ body: "Hi @Ana", mentions: ["short"] });
    const edit = { body: "Hi @Ana Ruiz", mentions: ["long"], mentionNames: { long: "Ana Ruiz" } };
    expect(commentSavedMentions(original, edit, [{ id: "short", name: "Ana" }])).toEqual(["long"]);
  });

  it("keeps the mentions of an unchanged body, and checks the names of a changed one", () => {
    const original = message({ body: "Hi @Ben Soto", mentions: ["ben"] });
    const names = [{ id: "ben", name: "Ben Soto" }, { id: "ana", name: "Ana Ruiz" }];
    expect(commentSavedMentions(original, { body: "Hi @Ben Soto", mentions: [] }, names)).toEqual(["ben"]);
    expect(commentSavedMentions(original, { body: "Hi @Ben Soto, and @Ana Ruiz", mentions: ["ana"] }, names)).toEqual(["ben", "ana"]);
    expect(commentSavedMentions(original, { body: "Hi Ben", mentions: [] }, names)).toEqual([]);
    expect(commentSavedMentions(original, { body: "Hi @Ben Soto", mentions: ["cai"] }, names)).toEqual(["ben", "cai"]);
  });
});

describe("people of a thread", () => {
  const t = thread([message({ author: ana }), message({ author: ben, id: "m2" })], ana);

  it("lists each person once, with the last entry winning", () => {
    expect(commentThreadPeople(t, [cai, { id: "ana", name: "Old Ana" }], undefined).map((person) => person.name)).toEqual([undefined, "Ana Ruiz", "Ben Soto"]);
    expect(commentThreadPeople(t, [], cai).map((person) => person.id)).toEqual(["ana", "ben", "cai"]);
  });

  it("lists the ids of the authors", () => {
    expect(commentThreadParticipants(t)).toEqual(["ana", "ben"]);
    expect(commentThreadParticipants(thread([], cai))).toEqual(["cai"]);
  });
});

describe("the draft after a send", () => {
  const draft = () => ({ files: [] as File[], mentions: [] as string[], reply: "text" });

  it("may be cleared while nothing changed", () => {
    const current = draft();
    expect(commentReplyUnchanged(commentReplySnapshot(current), current)).toBe(true);
  });

  it("may not be cleared after the reader typed, replaced a list, or changed a list in place", () => {
    const current = draft();
    const snapshot = commentReplySnapshot(current);
    expect(commentReplyUnchanged(snapshot, { ...current, reply: "text!" })).toBe(false);
    expect(commentReplyUnchanged(snapshot, { ...current, mentions: [] })).toBe(false);
    expect(commentReplyUnchanged(snapshot, { ...current, files: [] })).toBe(false);
    current.mentions.push("ben");
    expect(commentReplyUnchanged(snapshot, current)).toBe(false);
    const withFile = draft();
    const fileSnapshot = commentReplySnapshot(withFile);
    withFile.files.push(new File(["x"], "a.png"));
    expect(commentReplyUnchanged(fileSnapshot, withFile)).toBe(false);
  });
});

describe("commentThreadMenu", () => {
  const options = { askToDelete: vi.fn(), deletable: false, deleteIcon: "i-bin", menu: undefined, onCopyLink: undefined };

  it("has no menu without items", () => {
    expect(commentThreadMenu(options)).toEqual([]);
  });

  it("puts Copy link first, the host items next, and Delete thread in its own group", async () => {
    const copied = vi.fn();
    const picked = vi.fn();
    const groups = commentThreadMenu({ ...options, deletable: true, menu: [{ label: "Archive", onSelect: picked }], onCopyLink: copied });
    expect(groups.map((group) => group.map((item) => item.label))).toEqual([["Copy link", "Archive"], ["Delete thread"]]);
    expect(groups[1]?.[0]).toMatchObject({ icon: "i-bin" });
    await groups[0]?.[0]?.onSelect();
    await groups[0]?.[1]?.onSelect();
    groups[1]?.[0]?.onSelect();
    expect([copied.mock.calls.length, picked.mock.calls.length, options.askToDelete.mock.calls.length]).toEqual([1, 1, 1]);
  });

  it("starts with the delete group alone when there is nothing else", () => {
    expect(commentThreadMenu({ ...options, deletable: true }).map((group) => group.map((item) => item.label))).toEqual([["Delete thread"]]);
  });
});

describe("watchThreadOutsidePress", () => {
  let inside: HTMLElement;
  let portal: HTMLElement;
  let outside: HTMLElement;
  let enabled: boolean;
  let stop: () => void;
  const close = vi.fn();

  const press = (target: Element) => {
    const event = new Event("pointerdown", { bubbles: true, composed: true });
    target.dispatchEvent(event);
    return event;
  };

  beforeEach(() => {
    document.body.innerHTML = `<section id="thread"><button id="in"></button></section><div id="portal"></div><button id="out"></button><span data-slot="comment-pin" id="pin"></span><div class="vh-comment-menu" id="menu"></div><div class="vh-comment-image-editor-overlay" id="backdrop"></div>`;
    inside = document.getElementById("in")!;
    portal = document.getElementById("portal")!;
    outside = document.getElementById("out")!;
    enabled = true;
    close.mockReset();
    stop = watchThreadOutsidePress({ close, enabled: () => enabled, portals: () => [undefined, portal], root: () => document.getElementById("thread") });
  });

  afterEach(() => {
    stop();
    document.body.innerHTML = "";
  });

  it("closes on a press outside the thread", () => {
    press(outside);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("ignores a press inside the thread, inside a portal, on a pin, on a menu, or on the backdrop of the image overlay", () => {
    for (const target of [inside, portal, document.getElementById("pin")!, document.getElementById("menu")!, document.getElementById("backdrop")!]) press(target);
    expect(close).not.toHaveBeenCalled();
  });

  it("ignores a press that another thread already took, and marks the one it takes", () => {
    const event = new Event("pointerdown", { bubbles: true, composed: true });
    consumedPointerEvents.add(event);
    outside.dispatchEvent(event);
    expect(close).not.toHaveBeenCalled();
    const next = press(outside);
    expect(consumedPointerEvents.has(next)).toBe(true);
  });

  it("does nothing while it is off", () => {
    enabled = false;
    press(outside);
    expect(close).not.toHaveBeenCalled();
  });

  it("shakes a composer with text and holds the click instead of closing", () => {
    document.body.insertAdjacentHTML("beforeend", `<div data-slot="comment-composer" data-dirty="true" id="dirty"></div>`);
    const shaken = vi.fn();
    document.getElementById("dirty")!.addEventListener(shakeEventName, shaken);
    press(outside);
    expect(shaken).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    outside.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
  });

  it("stops listening when stopped, and listens again after a new start", () => {
    stop();
    press(outside);
    expect(close).not.toHaveBeenCalled();
    stop = watchThreadOutsidePress({ close, enabled: () => true, portals: () => [], root: () => document.getElementById("thread") });
    press(outside);
    expect(close).toHaveBeenCalledTimes(1);
  });
});

describe("createCommentTask", () => {
  const gate = () => {
    let release!: () => void;
    const promise = new Promise<void>((resolve) => (release = resolve));
    return { promise, release };
  };

  it("is busy while the task runs, refuses a second one, and ends clean", async () => {
    const view: CommentTaskView = { busy: false, error: "old" };
    const run = createCommentTask(view);
    const first = gate();
    const task = vi.fn(() => first.promise);
    const pending = run(task);
    expect(view).toEqual({ busy: true, error: undefined });
    expect(await run(task)).toBe(false);
    expect(task).toHaveBeenCalledTimes(1);
    first.release();
    expect(await pending).toBe(true);
    expect(view).toEqual({ busy: false, error: undefined });
  });

  it("keeps the failure, ends busy, and runs again", async () => {
    const view: CommentTaskView = { busy: false, error: undefined };
    const run = createCommentTask(view);
    expect(await run(() => Promise.reject(new Error("Offline")))).toBe(false);
    expect(view).toEqual({ busy: false, error: "Offline" });
    expect(await run(() => undefined)).toBe(true);
    expect(view.error).toBeUndefined();
  });

  it("runs onSuccess before busy ends, and not after a failure", async () => {
    const view: CommentTaskView = { busy: false, error: undefined };
    const run = createCommentTask(view);
    const seen: boolean[] = [];
    await run(() => undefined, () => seen.push(view.busy));
    await run(() => Promise.reject(new Error("x")), () => seen.push(view.busy));
    expect(seen).toEqual([true]);
  });
});

describe("runCommentAction", () => {
  it("clears the error, runs the task, and keeps the reason of a failure", async () => {
    const view = { error: "old" as string | undefined };
    await runCommentAction(view, undefined);
    expect(view.error).toBeUndefined();
    await runCommentAction(view, () => Promise.reject(new Error("No access")));
    expect(view.error).toBe("No access");
    await runCommentAction(view, () => undefined);
    expect(view.error).toBeUndefined();
  });
});
