// @vitest-environment happy-dom

import { createCommentsClient, createMemoryOutboxStore, type CommentSubject, type CommentThread, type CommentUser } from "@vite-hub/comments/client";
import { createMemoryTransport } from "@vite-hub/comments/testing";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  commentPeople,
  commentThreadKey,
  commentThreadKeys,
  commentsSessionUser,
  countComments,
  createCommentsCore,
  defaultCommentCan,
  draftPositionKey,
  failedOutboxEntries,
  leavingCommentIds,
  listedComments,
  markedCommentIds,
  pageComments,
  queuedOutboxEntries,
  selectComment,
  shownCommentIds,
  type CommentCan,
  type CommentMarksQuery,
  type CommentsCoreOptions,
  type CommentsCoreView,
} from "../src/internal/comments-core.ts";
import { commentAuthor as ana, commentSubject as pricing, createOfflineOutboxEnvironment, makeCommentThread } from "./support/comments.ts";

const ben: CommentUser = { id: "ben", name: "Ben Soto" };
const about = { id: "/about", kind: "page" };
const filters = { open: true, resolved: false, mine: false };

let rect = { height: 40, left: 100, top: 100, width: 200 };
const zeroRect = { height: 0, left: 0, top: 0, width: 0 };
const toDomRect = (box: typeof rect) => ({ ...box, bottom: box.top + box.height, right: box.left + box.width, toJSON: () => box, x: box.left, y: box.top });
let target: HTMLElement;

beforeEach(() => {
  rect = { height: 40, left: 100, top: 100, width: 200 };
  document.body.innerHTML = `<main><button id="cta">Buy</button><input id="field"></main>`;
  target = document.getElementById("cta")!;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return toDomRect(this === target ? rect : zeroRect);
  });
  document.elementsFromPoint = () => [target, document.body];
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

const pinned = (n: number, patch: Partial<CommentThread> = {}) => makeCommentThread(n, { anchor: { kind: "element", selector: "#cta", x: 500, y: 500 }, ...patch });
const press = (key: string, init: KeyboardEventInit = {}, on: EventTarget = document) =>
  on.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key, ...init }));

function setup(threads: CommentThread[] = [], { options = {}, outbox = false, user: given }: { options?: CommentsCoreOptions; outbox?: boolean; user?: CommentUser | null } = {}) {
  const user = given === null ? undefined : given ?? ana;
  const transport = createMemoryTransport({ threads, user: ana, users: [ana, ben] });
  const client = createCommentsClient({ transport, user: ana, ...(outbox ? { outbox: { account: ana.id, store: createMemoryOutboxStore(), environment: createOfflineOutboxEnvironment().environment } } : {}) });
  const view: CommentsCoreView = {
    active: false,
    scope: "page",
    filters: { ...filters },
    status: client.status,
    threads: client.threads,
    outboxEntries: [],
    positions: new Map(),
    draft: null,
    openId: null,
    hoverId: null,
    blocked: 0,
    retained: new Map(),
    found: new Map(),
    serverUser: undefined,
    savedGuest: undefined,
    pageCan: undefined,
  };
  const page = { subject: pricing as CommentSubject, marked: 0 };
  const keyOf = (id: string) => commentThreadKeys(view.threads).get(id) ?? id;
  const core = createCommentsCore({
    client,
    session: false,
    view,
    options,
    visibility: "all",
    subject: () => page.subject,
    user: () => user,
    marked() {
      page.marked++;
      return markedCommentIds(
        view.threads,
        { subject: page.subject, pageThreads: pageComments(view.threads, { subject: page.subject, filters: view.filters, userId: user?.id }), opened: selectComment(view.threads, view.openId).thread },
        { keyOf, seen: core.seen, retained: new Set(view.retained.values()), visibility: core.seen.visibility },
      );
    },
    keyOf,
    root: () => undefined,
    uiRoot: () => undefined,
    plain: value => value,
  });
  return { client, core, page, view };
}

async function connected(threads: CommentThread[] = [], settings: Parameters<typeof setup>[1] = {}) {
  const made = setup(threads, settings);
  const stop = made.core.connect();
  onTestFinished(stop);
  await vi.waitFor(() => expect(made.view.status).toBe("ready"));
  return { ...made, stop };
}

describe("lists", () => {
  const threads = [
    makeCommentThread(1),
    makeCommentThread(2, { status: "resolved" }),
    makeCommentThread(3, { author: ben }),
    makeCommentThread(4, { subject: about }),
    makeCommentThread(5, { subject: about, status: "resolved" }),
  ];
  const ids = (list: readonly CommentThread[]) => list.map(thread => thread.n);

  it("lists the threads of the page that pass the filters", () => {
    expect(ids(pageComments(threads, { subject: pricing, filters, userId: ana.id }))).toEqual([1, 3]);
    expect(ids(pageComments(threads, { subject: pricing, filters: { open: false, resolved: true, mine: false }, userId: ana.id }))).toEqual([2]);
    expect(ids(pageComments(threads, { subject: pricing, filters: { open: true, resolved: true, mine: true }, userId: ben.id }))).toEqual([3]);
  });

  it("lists the page or the whole site as the scope says", () => {
    expect(ids(listedComments(threads, { subject: pricing, scope: "page", filters, userId: ana.id }))).toEqual([1, 3]);
    expect(ids(listedComments(threads, { subject: pricing, scope: "site", filters, userId: ana.id }))).toEqual([1, 3, 4]);
  });

  it("counts the open and resolved threads of the scope without the filters", () => {
    const page = countComments(threads, { subject: pricing, scope: "page" });
    expect([ids(page.openThreads), page.counts]).toEqual([[1, 3], { open: 2, resolved: 1 }]);
    expect(countComments(threads, { subject: pricing, scope: "site" }).counts).toEqual({ open: 3, resolved: 2 });
  });

  it("reads the user only for the Mine filter and never reads the scope for the page list", () => {
    const read: string[] = [];
    const query = {
      filters: { ...filters },
      get scope() {
        read.push("scope");
        return "page" as const;
      },
      get subject() {
        return pricing;
      },
      get userId() {
        read.push("userId");
        return ana.id;
      },
    };
    pageComments(threads, query);
    expect(read).toEqual([]);
    query.filters = { ...filters, mine: true };
    pageComments(threads, query);
    expect(read).toEqual(["userId", "userId"]);
  });
});

describe("selection and marks", () => {
  it("keeps a comment selected when the server gives it a new id", () => {
    const pending = makeCommentThread(1, { id: "local-1", requestId: "request-1" });
    const saved = makeCommentThread(1, { id: "server-1", requestId: "request-1" });
    const first = selectComment([pending], "local-1");
    expect(first.thread).toBe(pending);
    expect(selectComment([saved], "local-1", first).thread).toBe(saved);
    expect(selectComment([saved], "local-1").thread).toBeUndefined();
    expect(selectComment([saved], "other", first).thread).toBeUndefined();
    expect(commentThreadKey(pending)).toBe(commentThreadKey(saved));
    expect(commentThreadKey(makeCommentThread(2))).toBe("thread-2");
  });

  const marks = (patch: Partial<CommentMarksQuery> = {}): CommentMarksQuery => ({
    keyOf: id => id,
    retained: new Set(),
    seen: { isShown: () => false, leaving: [] },
    visibility: "all",
    ...patch,
  });
  const resolved = makeCommentThread(2, { status: "resolved" });
  const other = makeCommentThread(3, { subject: about });
  const all = [makeCommentThread(1), resolved, other];
  const page = (opened?: CommentThread) => ({ subject: pricing, pageThreads: [all[0]!], opened });

  it("marks the listed threads, the open one, and the retained ones of this page only", () => {
    expect([...markedCommentIds(all, page(), marks())]).toEqual(["thread-1"]);
    expect([...markedCommentIds(all, page(resolved), marks())]).toEqual(["thread-1", "thread-2"]);
    expect([...markedCommentIds(all, page(other), marks({ retained: new Set(["thread-2", "thread-3"]) }))]).toEqual(["thread-1", "thread-2"]);
  });

  it("marks a hidden thread while it shows or leaves", () => {
    const hidden = marks({ visibility: "hidden", seen: { isShown: id => id === "thread-2", leaving: [] } });
    expect([...markedCommentIds(all, page(), hidden)]).toEqual(["thread-1", "thread-2"]);
    expect([...markedCommentIds(all, page(), marks({ seen: { isShown: () => true, leaving: ["thread-2"] } }))]).toEqual(["thread-1"]);
  });

  it("shows every marked thread, or only the ones that the visibility model shows and the retained ones", () => {
    const marked = new Set(["thread-1", "thread-2", "thread-3"]);
    expect(shownCommentIds(() => marked, marks())).toBe(marked);
    const hidden = marks({ visibility: "hidden", retained: new Set(["thread-3"]), seen: { isShown: id => id === "thread-1", leaving: ["thread-2", "thread-3"] } });
    expect([...shownCommentIds(() => marked, hidden)]).toEqual(["thread-1", "thread-3"]);
    expect([...leavingCommentIds(() => marked, hidden)]).toEqual(["thread-2"]);
  });

  it("does not read the marked threads while nothing leaves", () => {
    const marked = vi.fn(() => new Set(["thread-1"]));
    expect(leavingCommentIds(marked, marks()).size).toBe(0);
    expect(marked).not.toHaveBeenCalled();
  });

  it("uses the guest of the browser only without a server user", () => {
    const guest = { id: "guest-1", name: "Guest" };
    expect(commentsSessionUser(ana, guest)).toBe(ana);
    expect(commentsSessionUser(undefined, guest)).toMatchObject({ name: "Guest" });
    expect(commentsSessionUser(undefined, undefined)).toBeUndefined();
  });
});

describe("connect", () => {
  it("loads the threads into the record and stops listening after the cleanup", async () => {
    const { core, stop, view } = await connected([pinned(1)]);
    expect(view.threads.map(thread => thread.n)).toEqual([1]);

    press("c");
    expect(view.active).toBe(true);
    press("c");
    expect(view.active).toBe(false);

    stop();
    press("c");
    expect(view.active).toBe(false);

    const again = core.connect();
    press("c");
    expect(view.active).toBe(true);
    again();
  });

  it("measures again on scroll, and watches the root that the framework reports", async () => {
    const { core, view } = await connected([pinned(1)]);
    core.sync.root();
    await vi.waitFor(() => expect(view.positions.get("thread-1")).toMatchObject({ element: target }));
    const before = view.positions;

    window.dispatchEvent(new Event("scroll"));
    await new Promise(resolve => requestAnimationFrame(resolve));
    expect(view.positions).toBe(before);

    rect = { ...rect, top: 300 };
    window.dispatchEvent(new Event("scroll"));
    await vi.waitFor(() => expect(view.positions).not.toBe(before));
    expect(view.positions.get("thread-1")).not.toEqual(before.get("thread-1"));
  });

  it("ignores Text node mutations inside data-comments-ui and skips empty measure work", async () => {
    const { core, page } = await connected([pinned(1)]);
    core.sync.root();
    await new Promise(resolve => setTimeout(resolve, 0));
    await new Promise(resolve => requestAnimationFrame(resolve));

    const ui = document.createElement("div");
    ui.setAttribute("data-comments-ui", "");
    const text = document.createTextNode("draft");
    ui.append(text);
    document.body.append(ui);
    await new Promise(resolve => setTimeout(resolve, 0));
    await new Promise(resolve => requestAnimationFrame(resolve));
    const afterMount = page.marked;

    text.data = "draft updated";
    text.data = "draft updated again";
    await new Promise(resolve => setTimeout(resolve, 0));
    await new Promise(resolve => requestAnimationFrame(resolve));
    expect(page.marked).toBe(afterMount);

    const outside = document.createTextNode("page");
    document.body.append(outside);
    await new Promise(resolve => setTimeout(resolve, 0));
    await new Promise(resolve => requestAnimationFrame(resolve));
    expect(page.marked).toBeGreaterThan(afterMount);

    const empty = await connected([]);
    empty.core.sync.root();
    const emptyReads = empty.page.marked;
    empty.core.actions.measure();
    window.dispatchEvent(new Event("scroll"));
    await new Promise(resolve => requestAnimationFrame(resolve));
    expect(empty.page.marked).toBe(emptyReads);
  });

  it("does nothing in a reaction while it is not connected", async () => {
    const location = { href: "http://app.test/pricing?comment=1", origin: "http://app.test", search: "?comment=1" };
    const { client, core, view } = setup([pinned(1)], { options: { location: () => location } });
    const refresh = vi.spyOn(client, "refresh");
    const idle = () => {
      core.sync.root();
      core.sync.positions();
      core.sync.session()();
      core.sync.ready();
      core.sync.location();
      core.sync.query();
      core.sync.opened(pinned(1));
    };
    idle();
    expect([view.positions.size, view.openId, refresh.mock.calls.length]).toEqual([0, null, 0]);

    const stop = core.connect();
    await vi.waitFor(() => expect(view.status).toBe("ready"));
    stop();
    view.draft = { anchor: { kind: "page" }, point: { x: 0, y: 0 }, body: "", mentions: [], attachments: [], busy: false, error: undefined };
    const timers = vi.spyOn(globalThis, "setTimeout");
    idle();
    expect([view.openId, view.draft === null, refresh.mock.calls.length, timers.mock.calls.length]).toEqual([null, false, 0, 0]);

    onTestFinished(core.connect());
    await vi.waitFor(() => expect(view.status).toBe("ready"));
    core.sync.ready();
    expect(view.openId).toBe("thread-1");
  });
});

describe("keys", () => {
  it("ignores the hotkey in a field or with a modifier", async () => {
    const { view } = await connected();
    press("c", {}, document.getElementById("field")!);
    press("c", { metaKey: true });
    expect(view.active).toBe(false);
    press("C");
    expect(view.active).toBe(true);
  });

  it("ignores the hotkey when disabled", async () => {
    const { view } = await connected([], { options: { hotkey: false } });
    view.active = false;
    press("c");
    expect(view.active).toBe(false);
  });

  it("starts a draft on the focused element with Enter, and leaves comment mode on Escape", async () => {
    const { view } = await connected();
    press("Enter", {}, target);
    expect(view.draft).toBeNull();

    press("c");
    press("Enter", {}, target);
    expect(view.draft?.anchor).toMatchObject({ kind: "element" });
    expect(view.draft?.point).toEqual({ x: 200, y: 120 });
    expect(view.positions.has(draftPositionKey)).toBe(true);

    press("Escape");
    expect([view.draft, view.active]).toEqual([null, false]);
  });
});

describe("drafts and threads", () => {
  it("sends the draft, clears it, and keeps comment mode", async () => {
    const { core, view } = await connected();
    core.actions.enter();
    core.actions.startDraft(target);
    view.draft!.body = "  Make this bigger  ";

    const sending = core.actions.send();
    expect(view.draft?.busy).toBe(true);
    expect(await core.actions.send()).toBeUndefined();
    const thread = await sending;

    expect(thread?.messages[0]?.body).toBe("Make this bigger");
    expect(thread?.subject).toEqual(pricing);
    expect([view.draft, view.active]).toEqual([null, true]);
    await vi.waitFor(() => expect(view.threads.map(item => item.id)).toEqual([thread?.id]));
  });

  it("does not send an empty draft", async () => {
    const { client, core, view } = await connected();
    const create = vi.spyOn(client, "create");
    core.actions.startDraft(target);
    view.draft!.body = "   ";
    expect(await core.actions.send()).toBeUndefined();
    expect(create).not.toHaveBeenCalled();
  });

  it("keeps the text and shows the error when the send fails", async () => {
    const { client, core, view } = await connected();
    vi.spyOn(client, "create").mockRejectedValue(new Error("No network"));
    core.actions.startDraft(target);
    view.draft!.body = "Hello";
    expect(await core.actions.send()).toBeUndefined();
    expect(view.draft).toMatchObject({ body: "Hello", busy: false, error: "No network" });
  });

  it("closes the draft at once with an outbox, and gives it back with the error when the outbox refuses it", async () => {
    const { client, core, view } = await connected([], { outbox: true });
    const create = vi.spyOn(client, "create").mockRejectedValue(new Error("The browser store is full"));
    core.actions.startDraft(target);
    const draft = view.draft!;
    draft.body = "Hello";

    const sending = core.actions.send();
    expect(view.draft).toBeNull();
    expect(await sending).toBeUndefined();
    expect(view.draft).toBe(draft);
    expect(draft).toMatchObject({ body: "Hello", busy: false, error: "The browser store is full" });

    create.mockRejectedValue("no");
    const again = core.actions.send();
    core.actions.startDraft("page");
    const next = view.draft;
    expect(await again).toBeUndefined();
    expect(view.draft).toBe(next);
    expect(draft.error).toBe("The comment could not be sent. Try again.");
  });

  it("blocks every action that would drop unsent text", async () => {
    const { core, view } = await connected([pinned(1)]);
    core.actions.startDraft(target);
    const draft = view.draft!;
    draft.body = "Unsent";

    core.actions.open("thread-1");
    core.actions.startDraft("page");
    core.setScope("site");
    core.actions.exit();
    expect(core.actions.close()).toBe(false);

    expect(view).toMatchObject({ blocked: 5, draft, openId: null, scope: "page" });

    draft.body = "";
    core.setScope("site");
    core.actions.open("thread-1");
    expect(view).toMatchObject({ blocked: 5, draft: null, openId: "thread-1", scope: "site" });
  });

  it("finds unsent text of a composer in the page", async () => {
    const { core, view } = await connected([pinned(1)]);
    const composer = document.createElement("div");
    composer.dataset.slot = "comment-composer";
    composer.dataset.dirty = "true";
    const shakes: unknown[] = [];
    composer.addEventListener("comments:shake", event => shakes.push((event as CustomEvent).detail));
    core.actions.open("thread-1");
    document.body.append(composer);

    expect(core.actions.close()).toBe(false);
    press("Escape");
    expect([view.openId, view.blocked, shakes]).toEqual(["thread-1", 2, [{ escape: false }, { escape: true }]]);
  });

  it("opens a thread, measures its pin, and closes it when it is deleted", async () => {
    const { core, view } = await connected([pinned(1), pinned(2)]);
    view.hoverId = "thread-2";
    core.actions.open("thread-1");
    expect([view.openId, view.hoverId]).toEqual(["thread-1", null]);
    expect(view.positions.get("thread-1")).toMatchObject({ element: target });

    expect(await core.actions.remove("thread-2")).toBeNull();
    expect(view.openId).toBe("thread-1");
    expect(await core.actions.remove("thread-1")).toBeNull();
    expect(view.openId).toBeNull();
  });

  it("keeps the same positions map when nothing moved", async () => {
    const { core, page, view } = await connected([pinned(1)]);
    core.actions.measure();
    const first = view.positions;
    const reads = page.marked;
    core.actions.measure();
    expect(view.positions).toBe(first);
    expect(page.marked).toBe(reads + 1);

    rect = { ...rect, left: 140 };
    core.actions.measure();
    expect(view.positions).not.toBe(first);
  });

  it("follows a comment that got a new id, and keeps marks that a panel retains", async () => {
    const { core, view } = await connected([pinned(1)]);
    view.openId = "local";
    core.sync.opened(undefined);
    expect(view.openId).toBe("local");
    core.sync.opened(view.threads[0]);
    expect(view.openId).toBe("thread-1");

    const release = core.actions.retainMark("thread-1");
    const second = core.actions.retainMark("thread-1");
    expect([...view.retained.values()]).toEqual(["thread-1", "thread-1"]);
    release();
    second();
    expect(view.retained.size).toBe(0);
  });

  it("remembers the people that a lookup found", async () => {
    const { core, view } = await connected();
    const found = await core.actions.users("be");
    expect(found.map(person => person.id)).toEqual(["ben"]);
    expect([...view.found.keys()]).toEqual(["ben"]);
  });
});

describe("links and navigation", () => {
  const location = (search = "") => () => ({ href: `http://app.test/pricing${search}`, origin: "http://app.test", search });

  it("builds the link of a thread from its page and its number", () => {
    const { core } = setup([], { options: { location: location("?tab=1") } });
    expect(core.actions.link(makeCommentThread(7))).toBe("/pricing?comment=7");
    expect(core.actions.link(makeCommentThread(7, { subject: { id: "doc-1", kind: "doc" } }))).toBe("/pricing?tab=1&comment=7");

    const custom = setup([], { options: { location: location(), param: "c", subjectUrl: subject => `/docs/${subject.id}#top` } });
    expect(custom.core.actions.link(makeCommentThread(2, { subject: { id: "doc-1", kind: "doc" } }))).toBe("/docs/doc-1?c=2#top");
  });

  it("keeps a consumed deep link closed across disconnected location updates", async () => {
    const { core, view, stop } = await connected([pinned(1)], { options: { location: location("?comment=1") } });
    core.sync.ready();
    expect(view.openId).toBe("thread-1");
    view.openId = null;
    stop();
    core.sync.location();
    onTestFinished(core.connect());
    await vi.waitFor(() => expect(view.status).toBe("ready"));
    core.sync.ready();
    expect(view.openId).toBeNull();
  });

  it("opens the thread of the deep link one time, and again after the location changed", async () => {
    const { core, view } = await connected([pinned(1), pinned(2, { status: "resolved" })], { options: { location: location("?comment=2") } });
    view.filters.mine = true;
    core.sync.ready();
    expect(view).toMatchObject({ openId: "thread-2", filters: { mine: false, resolved: true } });

    view.openId = null;
    core.sync.ready();
    expect(view.openId).toBeNull();
    core.sync.location();
    expect(view.openId).toBe("thread-2");
  });

  it("ignores a deep link before the threads load, and a number that no thread of the page has", async () => {
    const early = setup([pinned(1)], { options: { location: location("?comment=1") } });
    early.core.sync.ready();
    expect(early.view.openId).toBeNull();
    onTestFinished(early.core.connect());
    await vi.waitFor(() => expect(early.view.status).toBe("ready"));
    early.core.sync.ready();
    expect(early.view.openId).toBe("thread-1");

    const site = setup([pinned(1), pinned(2, { subject: about })], { options: { location: location("?comment=2") } });
    site.view.scope = "site";
    onTestFinished(site.core.connect());
    await vi.waitFor(() => expect(site.view.threads).toHaveLength(2));
    site.core.sync.ready();
    expect(site.view.openId).toBeNull();
  });

  it("asks for the threads of the new page and drops the open thread and the draft", async () => {
    const { client, core, page, view } = await connected([pinned(1)]);
    expect(client.query).toEqual({ subject: pricing });
    core.actions.open("thread-1");
    const refresh = vi.spyOn(client, "refresh");

    page.subject = about;
    core.sync.query();
    expect(client.query).toEqual({ subject: about });
    expect([view.openId, view.draft]).toEqual([null, null]);
    expect(refresh).toHaveBeenCalledTimes(1);

    view.scope = "site";
    core.sync.query();
    expect(client.query).toEqual({});
  });
});

describe("permissions", () => {
  const own = makeCommentThread(1);
  const target = { thread: own, message: own.messages[0] };

  it("uses the default rules with a client, the rule of the app when it gives one, and nothing without a user", () => {
    expect(setup().core.actions.can("delete", target)).toBe(true);
    expect(setup([], { user: ben }).core.actions.can("delete", target)).toBe(false);
    expect(setup([], { user: ben }).core.actions.can("reply", target)).toBe(true);

    const can: CommentCan = action => action === "delete";
    expect(setup([], { options: { can }, user: ben }).core.actions.can("delete", target)).toBe(true);
    expect(setup([], { options: { can }, user: null }).core.actions.can("delete", target)).toBe(false);
    expect(defaultCommentCan(undefined)("reply", target)).toBe(false);
  });
});

describe("commentPeople", () => {
  const cai: CommentUser = { id: "cai" };

  it("knows each person once: found, given, authors, the resolver, and the user", () => {
    const resolved = makeCommentThread(1, { resolvedBy: cai, author: ben });
    const people = commentPeople({ found: [{ id: "dan", name: "Dan" }], people: [ana], threads: [resolved], user: { id: "eve", name: "Eve" } });
    expect(people.map((person) => person.id)).toEqual(["dan", "ana", "ben", "cai", "eve"]);
  });

  it("replaces a person with a later entry only when the first has no username and the later has a username or a name", () => {
    expect(commentPeople({ found: [{ id: "ana" }], people: [ana], threads: [], user: undefined })).toEqual([ana]);
    expect(commentPeople({ found: [{ id: "ana", username: "ana" }], people: [{ id: "ana", name: "Other" }], threads: [], user: undefined })).toEqual([{ id: "ana", username: "ana" }]);
    expect(commentPeople({ found: [], people: [], threads: [], user: undefined })).toEqual([]);
  });
});

describe("outbox entries", () => {
  const entry = (id: string, status: string) => ({ id, status }) as never;

  it("splits what waits from what the server refused", () => {
    const entries = [entry("a", "queued"), entry("b", "failed"), entry("c", "sending")];
    expect(queuedOutboxEntries(entries).map((item) => item.id)).toEqual(["a", "c"]);
    expect(failedOutboxEntries(entries).map((item) => item.id)).toEqual(["b"]);
  });
});
