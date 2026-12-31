/**
 * The comment state of one page without a framework. `useComments()` is its Vue binding, and a React or Svelte
 * binding can use it the same way.
 *
 * The core keeps no observable state. It reads and writes one plain record, `host.view`, and each framework makes
 * that record observable in its own way: Vue gives refs behind `proxyRefs()`. Values that a framework caches, such as
 * the user and the marked threads, come in through getters of the host. The lists are pure functions of the record,
 * so a change of `positions` never computes a list again.
 *
 * `connect()` loads the threads and adds the key, layout, and navigation listeners. It returns the cleanup and can run
 * again. The functions under `sync` are the reactions to a change of the record or of a host getter. The framework
 * calls each one when its input changes; they do nothing while the core is not connected.
 *
 * The core changes `busy` and `error` of the draft in place, so the record must give a draft that the framework
 * observes deeply. It renders nothing and reads `window` and `document` only in an action or in `connect()`.
 */
// doctor-disable-next-line vitehub/prefer-vite-hub-imports -- @vite-hub/ui is an owner package, so it imports the sibling owner package directly.
import {
  appCommentsBase,
  commentsApiCan,
  commentsGuestUser,
  createAnchor,
  createCommentsRestRequest,
  onCommentsGuestSaved,
  readCommentsGuest,
  resolveAnchors,
  type AnchorPoint,
  type AnchorPosition,
  type AnchorTarget,
  type CommentAnchor,
  type CommentDelivery,
  type CommentMessage,
  type CommentsClient,
  type CommentsClientStatus,
  type CommentsOutboxEntry,
  type CommentsPageCan,
  type CommentSubject,
  type CommentThread,
  type CommentUser,
  type CreateAnchorOptions,
} from "@vite-hub/comments/client";
import { createCommentVisibility, type CommentVisibility, type CommentVisibilityModel } from "../headless/comment-visibility.ts";

/**
 * Each switch shows one kind of thread. Resolved threads stay hidden until `resolved` is on. A resolved thread with a
 * reply since it was resolved also counts as open, so the reply is seen.
 */
export interface CommentFilterState {
  open: boolean;
  resolved: boolean;
  /** Only threads that the signed-in user started. */
  mine: boolean;
}

/** `page` lists the threads of this page. `site` lists the threads of every page. */
export type CommentScope = "page" | "site";

/** A comment that is being written. It becomes a thread when it is sent. */
export interface CommentDraft {
  anchor: CommentAnchor;
  /** Where the click landed in client coordinates. The pin sits here until its element is measured. */
  point: AnchorPoint;
  body: string;
  mentions: string[];
  mentionNames?: Record<string, string>;
  /** Attachment keys, such as Blob keys, that the comment sends. */
  attachments: string[];
  /** Files that the composer starts with, such as a screenshot. They upload with the comment, as picked files do. */
  files?: File[];
  busy: boolean;
  error: string | undefined;
}

/** What the signed-in user may do to a thread. `edit` and `delete` name a message; deleting the first one deletes the thread. */
export type CommentThreadAction = "reply" | "resolve" | "edit" | "delete";

/** Whether the signed-in user may do `action`. The parts show only the controls that it allows. The server still decides. */
export type CommentCan = (action: CommentThreadAction, target: { thread: CommentThread; message?: CommentMessage }) => boolean;

/**
 * The permissions that the parts assume without a `can` option: a signed-in user may reply to and resolve any thread,
 * and edit and delete their own messages. Nobody may do anything without a user.
 */
export function defaultCommentCan(user: CommentUser | undefined): CommentCan {
  return (action, { message }) => {
    if (!user) return false;
    if (action === "edit" || action === "delete") return message?.author.id === user.id;
    return true;
  };
}

export const draftPositionKey = "draft";

export const consumedPointerEvents = new WeakSet<Event>();

export function swallowNextClick(): void {
  const stop = (event: Event) => {
    event.stopPropagation();
    event.preventDefault();
    cleanup();
  };
  const cleanup = () => {
    document.removeEventListener("click", stop, true);
    document.removeEventListener("pointerdown", cleanup, true);
  };
  document.addEventListener("click", stop, true);
  document.addEventListener("pointerdown", cleanup, true);
}

export const shakeEventName = "comments:shake";

const dirtySelector = "[data-slot='comment-composer'][data-dirty='true']";

export function hasDirtyComposer(root: ParentNode = document, skip?: string): boolean {
  return [...root.querySelectorAll(dirtySelector)].some(composer => !skip || !composer.matches(skip));
}

export function shakeDirtyComposers(root: ParentNode = document, escape = false): boolean {
  const dirty = [...root.querySelectorAll(dirtySelector)];
  for (const composer of dirty) composer.dispatchEvent(new CustomEvent(shakeEventName, { detail: { escape } }));
  return dirty.length > 0;
}

export const pathOf = (event: Event): Element[] => event.composedPath().filter((node): node is Element => node instanceof Element);

export function commentThreadKey(thread: CommentThread): string {
  return thread.requestId === undefined
    ? thread.id
    : JSON.stringify([thread.subject.kind, thread.subject.id, thread.author.id, thread.requestId]);
}

export interface CommentSelection {
  id: string | null;
  thread: CommentThread | undefined;
}

/**
 * The thread that `id` names. A comment that waits in the outbox gets a new id when the server saves it. `previous`
 * is the last answer: with it, the same comment stays selected under its new id.
 */
export function selectComment(threads: readonly CommentThread[], id: string | null, previous?: CommentSelection): CommentSelection {
  const direct = threads.find(thread => thread.id === id);
  const last = previous?.id === id ? previous.thread : undefined;
  const key = last?.requestId === undefined ? undefined : commentThreadKey(last);
  return { id, thread: direct ?? (key === undefined ? undefined : threads.find(thread => commentThreadKey(thread) === key)) };
}

export const commentThreadKeys = (threads: readonly CommentThread[]): Map<string, string> => new Map(threads.map(thread => [thread.id, commentThreadKey(thread)]));

export function sameCommentSubject(a: CommentSubject, b: CommentSubject): boolean {
  return a.kind === b.kind && a.id === b.id;
}

const isOpen = (thread: CommentThread): boolean => thread.status === "open";

/**
 * What the lists read: the page, the list scope, the filter switches, and the signed-in user. A list reads a field
 * only when it needs it, so a framework that gives getters tracks no more than the list used.
 */
export interface CommentListQuery {
  subject: CommentSubject;
  scope: CommentScope;
  filters: CommentFilterState;
  userId: string | undefined;
}

function passes(thread: CommentThread, query: Omit<CommentListQuery, "scope">): boolean {
  const shown = (query.filters.open && isOpen(thread)) || (query.filters.resolved && thread.status === "resolved");
  if (!shown) return false;
  return !query.filters.mine || thread.author.id === query.userId;
}

/** The threads of the page that pass the filters. */
export function pageComments(threads: readonly CommentThread[], query: Omit<CommentListQuery, "scope">): CommentThread[] {
  return threads.filter(thread => sameCommentSubject(thread.subject, query.subject) && passes(thread, query));
}

/** The threads that pass the filters, for the page or the whole site. */
export function listedComments(threads: readonly CommentThread[], query: CommentListQuery): CommentThread[] {
  return threads.filter(thread => (query.scope === "site" || sameCommentSubject(thread.subject, query.subject)) && passes(thread, query));
}

/** The open threads of the scope, and how many threads of the scope are open and resolved. No filter applies. */
export function countComments(threads: readonly CommentThread[], query: Pick<CommentListQuery, "scope" | "subject">) {
  const scoped = threads.filter(thread => query.scope === "site" || sameCommentSubject(thread.subject, query.subject));
  const openThreads = scoped.filter(isOpen);
  return { openThreads, counts: { open: openThreads.length, resolved: scoped.filter(thread => thread.status === "resolved").length } };
}

/** What decides which threads of the page get a pin or a mark. Each function reads a field only when it needs it. */
export interface CommentMarksQuery {
  visibility: CommentVisibility;
  seen: Pick<CommentVisibilityModel, "isShown" | "leaving">;
  /** The ids that `retainMark()` keeps. */
  retained: ReadonlySet<string>;
  /** The key of a thread id, from `commentThreadKeys()`. */
  keyOf: (id: string) => string;
}

/** The ids of the threads of the page that are measured: the ones that pass the filters, the open one, and each one that shows or leaves while comments are hidden. */
export function markedCommentIds(
  threads: readonly CommentThread[],
  page: { subject: CommentSubject; pageThreads: readonly CommentThread[]; opened: CommentThread | undefined },
  marks: CommentMarksQuery,
): Set<string> {
  const onPage = (thread: CommentThread) => sameCommentSubject(thread.subject, page.subject);
  const ids = new Set(page.pageThreads.map(thread => thread.id));
  if (page.opened && onPage(page.opened)) ids.add(page.opened.id);
  for (const thread of threads) {
    const temporary = marks.visibility === "hidden" && (marks.seen.isShown(marks.keyOf(thread.id)) || marks.seen.leaving.includes(marks.keyOf(thread.id)));
    if (onPage(thread) && (marks.retained.has(thread.id) || temporary)) ids.add(thread.id);
  }
  return ids;
}

/** The marked ids that show. While all comments show, it is `marked` itself. */
export function shownCommentIds(marked: () => ReadonlySet<string>, marks: CommentMarksQuery): ReadonlySet<string> {
  if (marks.visibility === "all") return marked();
  return new Set([...marked()].filter(id => marks.seen.isShown(marks.keyOf(id)) || marks.retained.has(id)));
}

/** The marked ids that play the pop-out. */
export function leavingCommentIds(marked: () => ReadonlySet<string>, marks: CommentMarksQuery): ReadonlySet<string> {
  if (!marks.seen.leaving.length) return new Set<string>();
  return new Set([...marked()].filter(id => marks.seen.leaving.includes(marks.keyOf(id)) && !marks.retained.has(id)));
}

type CommentsGuest = ReturnType<typeof readCommentsGuest>;

/** The user of the session of the default client: the one that the server signed in, else the guest of this browser. */
export function commentsSessionUser(serverUser: CommentUser | undefined, guest: CommentsGuest): CommentUser | undefined {
  return serverUser ?? (guest ? commentsGuestUser(guest) : undefined);
}

/**
 * Every person that the state knows, once each: the ones that `users()` found, the `people` option, the authors of the
 * threads, the user who resolved one, and the signed-in user. A later entry replaces an earlier one only when the earlier
 * one has no `username` and the later one has a `username` or a `name`.
 */
export function commentPeople(sources: { found: Iterable<CommentUser>; people: Iterable<CommentUser>; threads: readonly CommentThread[]; user: CommentUser | undefined }): CommentUser[] {
  const known = new Map<string, CommentUser>();
  const add = (person: CommentUser | undefined) => {
    if (!person) return;
    const previous = known.get(person.id);
    if (!previous || (!previous.username && (person.username || person.name))) known.set(person.id, person);
  };
  for (const person of sources.found) add(person);
  for (const person of sources.people) add(person);
  for (const thread of sources.threads) {
    add(thread.author);
    add(thread.resolvedBy);
    for (const message of thread.messages) add(message.author);
  }
  add(sources.user);
  return [...known.values()];
}

/** The outbox entries that wait or go out now. */
export const queuedOutboxEntries = (entries: readonly CommentsOutboxEntry[]): CommentsOutboxEntry[] => entries.filter(entry => entry.status !== "failed");

/** The outbox entries that the server refused. */
export const failedOutboxEntries = (entries: readonly CommentsOutboxEntry[]): CommentsOutboxEntry[] => entries.filter(entry => entry.status === "failed");

/** The record that the core reads and writes. The framework owns it and observes it. */
export interface CommentsCoreView {
  active: boolean;
  scope: CommentScope;
  readonly filters: CommentFilterState;
  status: CommentsClientStatus;
  threads: readonly CommentThread[];
  outboxEntries: readonly CommentsOutboxEntry[];
  positions: ReadonlyMap<string, AnchorPosition>;
  draft: CommentDraft | null;
  openId: string | null;
  hoverId: string | null;
  blocked: number;
  retained: ReadonlyMap<symbol, string>;
  found: ReadonlyMap<string, CommentUser>;
  serverUser: CommentUser | undefined;
  savedGuest: CommentsGuest;
  pageCan: CommentsPageCan | undefined;
}

export interface CommentsCoreOptions {
  param?: string;
  hotkey?: string | false;
  ignore?: (element: Element) => boolean;
  subjectUrl?: (subject: CommentSubject) => string | undefined;
  location?: () => Pick<Location, "href" | "origin" | "search">;
  can?: CommentCan;
  flashMs?: number;
}

export interface CommentsCoreHost {
  client: CommentsClient;
  /** `true` when the client is the default one of the app. The core then asks the Comments API who the user is. */
  session: boolean;
  view: CommentsCoreView;
  /** The options of `useComments()`. The core reads `location` each time, so a new function is used at once. */
  options: CommentsCoreOptions;
  /** The first visibility. The framework sends each change to `seen.set()`. */
  visibility: CommentVisibility;
  subject: () => CommentSubject;
  user: () => CommentUser | undefined;
  /** The result of `markedCommentIds()`, which the framework caches. */
  marked: () => ReadonlySet<string>;
  /** The key of a thread id, from `commentThreadKeys()`. */
  keyOf: (id: string) => string;
  root: () => ParentNode | undefined;
  uiRoot: () => ParentNode | undefined;
  /** The object behind a proxy of the framework, so the client can copy an anchor of the draft. */
  plain: <Value>(value: Value) => Value;
}

/** The reactions of the core. The framework calls each one when its input changes. */
export interface CommentsCoreSync {
  /** The subject changed, or the core connected: asks the Comments API for the user. Returns a function that drops the answer. */
  session: () => () => void;
  /** The search of `options.location()` changed. */
  location: () => void;
  /** `host.root()` changed, or the core connected. Call it after the framework wrote the DOM. */
  root: () => void;
  /** `view.positions` changed: watches the size of each element that holds a pin. */
  positions: () => void;
  /** `view.status` became `"ready"`, or the core connected. */
  ready: () => void;
  /** The subject or `view.scope` changed: loads the threads of the new page or scope. */
  query: () => void;
  /** The selected thread changed: a comment that got a new id from the server stays open. */
  opened: (thread: CommentThread | undefined) => void;
}

const uiSelector = "[data-comments-ui]";
const draftComposerSelector = "[data-draft] [data-slot='comment-composer']";

function defaultIgnore(element: Element): boolean {
  for (let node: Element | null = element; node; ) {
    if (node.closest(uiSelector)) return true;
    const root = node.getRootNode();
    node = root instanceof ShadowRoot ? root.host : null;
  }
  return false;
}

function samePosition(a: AnchorPosition | undefined, b: AnchorPosition | undefined): boolean {
  if (!a || !b) return a === b;
  if (a.detached || b.detached) return a.detached === b.detached;
  return a.element === b.element && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height && a.clipped === b.clipped;
}

const editableSelector = "input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox'], [role='combobox'], [role='searchbox']";
const isEditable = (path: readonly Element[]): boolean => path.some(element => element.matches(editableSelector));

const someFiles = (files: Blob[] | Promise<Blob[]> | undefined): files is Blob[] | Promise<Blob[]> => files !== undefined && (!Array.isArray(files) || files.length > 0);

const sendFailed = "The comment could not be sent. Try again.";

const observeOptions = { attributes: true, characterData: true, childList: true, subtree: true };

export function createCommentsCore(host: CommentsCoreHost) {
  const { client, options, view } = host;
  const param = options.param ?? "comment";
  const hotkey = options.hotkey === undefined ? "c" : options.hotkey === false ? false : options.hotkey.toLowerCase();
  const ignore = options.ignore ?? defaultIgnore;
  const seen = createCommentVisibility({ visibility: host.visibility, flashMs: options.flashMs });
  const root = (): ParentNode => host.root() ?? document;
  const uiRoot = (): ParentNode => host.uiRoot() ?? document;
  const onPage = (thread: CommentThread): boolean => sameCommentSubject(thread.subject, host.subject());
  const pageQuery = () => (view.scope === "page" ? { subject: host.subject() } : {});
  let live: { schedule: () => void; observer: MutationObserver; resizes: ResizeObserver | undefined; watched: Set<Element>; session: (() => () => void) | undefined } | undefined;

  const retainMark = (id: string): (() => void) => {
    const key = Symbol();
    view.retained = new Map(view.retained).set(key, id);
    return () => {
      const next = new Map(view.retained);
      next.delete(key);
      view.retained = next;
    };
  };
  const flash = (id: string): void => seen.flash(host.keyOf(id));

  function measure(): void {
    if (view.threads.length === 0 && !view.draft) {
      if (view.positions.size > 0) view.positions = new Map();
      return;
    }
    const marked = host.marked();
    const anchors: Array<readonly [string, CommentAnchor]> = [];
    if (marked.size > 0) {
      for (const thread of view.threads) {
        if (marked.has(thread.id)) anchors.push([thread.id, thread.anchor]);
      }
    }
    if (view.draft) anchors.push([draftPositionKey, view.draft.anchor]);
    if (anchors.length === 0) {
      if (view.positions.size > 0) view.positions = new Map();
      return;
    }
    const next = resolveAnchors(anchors, root());
    const previous = view.positions;
    const same = next.size === previous.size && [...next].every(([key, position]) => samePosition(position, previous.get(key)));
    if (!same) view.positions = next;
  }

  const hasText = (): boolean => (view.draft?.body.trim().length ?? 0) > 0 || hasDirtyComposer(uiRoot(), view.draft ? undefined : draftComposerSelector);
  const block = (escape = false): void => {
    view.blocked++;
    shakeDirtyComposers(uiRoot(), escape);
  };
  function setScope(value: CommentScope): void {
    if (value === view.scope) return;
    if (hasText()) return block();
    view.scope = value;
  }

  let readers = 0;
  let suspended: { draft: CommentDraft; subject: CommentSubject } | null = null;
  function suspendCommenting(): () => void {
    if (++readers === 1) {
      suspended = view.draft ? { draft: view.draft, subject: host.subject() } : null;
      view.draft = null;
      view.active = false;
    }
    return () => {
      if (--readers || !suspended) return;
      const { draft, subject } = suspended;
      suspended = null;
      if (!sameCommentSubject(subject, host.subject())) return;
      view.openId = null;
      view.draft = draft;
    };
  }

  function enter(): void {
    if (readers || view.active || !close()) return;
    view.active = true;
    const selection = typeof window === "undefined" ? undefined : window.getSelection();
    if (selection && !selection.isCollapsed && selection.rangeCount > 0) {
      const container = selection.getRangeAt(0).commonAncestorContainer;
      const element = container instanceof Element ? container : container.parentElement;
      if (element?.isConnected && !ignore(element)) {
        const rect = selection.getRangeAt(0).getBoundingClientRect();
        try {
          startDraft(selection, { point: { x: rect.left, y: rect.top } });
          selection.removeAllRanges();
        } catch {
          // Ignore unanchorable text selections when starting a draft.
        }
      }
    }
  }
  function cancelDraft(): void {
    view.draft = null;
  }
  function close(): boolean {
    if (hasText()) {
      block();
      return false;
    }
    view.openId = null;
    view.hoverId = null;
    return true;
  }
  function exit(escape = false): void {
    if (hasText()) return block(escape);
    cancelDraft();
    close();
    view.active = false;
  }
  function toggle(): void {
    if (view.active) exit();
    else enter();
  }

  function startDraft(target: AnchorTarget, { files, ...anchorOptions }: CreateAnchorOptions & { files?: File[] } = {}): void {
    if (readers) return;
    if (hasText()) return block();
    close();
    const anchor = createAnchor(target, { root: root(), ignore, ...anchorOptions });
    let point = anchorOptions.point ?? { x: 0, y: 0 };
    if (target === "page") {
      point = { x: Math.max(16, window.innerWidth / 2 - 180), y: 96 };
    } else if ("nodeType" in target) {
      const box = target.getBoundingClientRect();
      point = anchorOptions.point ?? { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    } else if (!("rangeCount" in target) && !("startContainer" in target)) {
      point = target;
    }
    view.draft = { anchor, point, body: "", mentions: [], attachments: [], ...(files?.length ? { files } : {}), busy: false, error: undefined };
    measure();
  }

  async function send(sendOptions: { files?: Blob[] | Promise<Blob[]> } = {}): Promise<CommentThread | undefined> {
    const current = view.draft;
    const body = current?.body.trim() ?? "";
    const files = sendOptions.files;
    const hasFiles = someFiles(files);
    if (!current || current.busy || (!body && current.attachments.length === 0 && !hasFiles)) return undefined;
    const submittedBody = current.body;
    const mentions = [...current.mentions];
    const attachments = [...current.attachments];
    const input = {
      subject: host.subject(),
      anchor: host.plain(current.anchor),
      body,
      mentions,
      ...(current.mentionNames ? { mentionNames: host.plain(current.mentionNames) } : {}),
      ...(attachments.length > 0 ? { attachments } : {}),
      ...(hasFiles ? { files } : {}),
    };
    current.error = undefined;
    if (client.outbox) {
      view.draft = null;
      try {
        const thread = await client.create(input);
        flash(thread.id);
        if (!client.outbox.online && !view.draft && !view.openId) open(thread);
        return thread;
      } catch (error) {
        current.error = error instanceof Error ? error.message : sendFailed;
        if (readers && !suspended && sameCommentSubject(input.subject, host.subject())) suspended = { draft: current, subject: input.subject };
        else if (!readers && !view.draft) view.draft = current;
        return undefined;
      }
    }
    current.busy = true;
    try {
      const thread = await client.create(input);
      current.busy = false;
      flash(thread.id);
      if (suspended?.draft === current) suspended = null;
      if (view.draft === current && current.body === submittedBody && current.mentions.length === mentions.length && current.mentions.every((id, index) => id === mentions[index])) view.draft = null;
      return thread;
    } catch (error) {
      current.busy = false;
      current.error = error instanceof Error ? error.message : sendFailed;
      return undefined;
    }
  }

  let revealTimer: ReturnType<typeof setTimeout> | undefined;
  function reveal(id: string): void {
    clearTimeout(revealTimer);
    let attempts = 0;
    const tick = (): void => {
      measure();
      const position = view.positions.get(id);
      if (position && !position.detached) {
        position.element?.scrollIntoView?.({ block: "center" });
        measure();
      } else if (++attempts < 20) {
        revealTimer = setTimeout(tick, 150);
      }
    };
    tick();
  }

  function open(thread: CommentThread | string, openOptions: { scroll?: boolean } = {}): void {
    const id = typeof thread === "string" ? thread : thread.id;
    if (hasText()) return block();
    cancelDraft();
    view.openId = id;
    view.hoverId = null;
    const found = view.threads.find(entry => entry.id === id);
    if (found && onPage(found)) {
      if (openOptions.scroll) reveal(id);
      else measure();
    }
  }

  function link(thread: CommentThread): string {
    const location = options.location?.() ?? window.location;
    const base = options.subjectUrl?.(thread.subject) ?? (thread.subject.kind === "page" ? thread.subject.id : location.href);
    const url = new URL(base, location.origin);
    url.searchParams.set(param, String(thread.n));
    const pathname = url.pathname.startsWith("//") ? `/%2F${url.pathname.slice(2)}` : url.pathname;
    return `${pathname}${url.search}${url.hash}`;
  }

  let deepLinked = false;
  function applyDeepLink(): void {
    if (!live || deepLinked || view.status !== "ready") return;
    deepLinked = true;
    const location = options.location?.() ?? window.location;
    const n = Number(new URLSearchParams(location.search).get(param));
    if (!Number.isInteger(n) || n < 1) return;
    const thread = view.threads.find(entry => entry.n === n && onPage(entry));
    if (!thread) return;
    if (thread.status === "resolved") view.filters.resolved = true;
    view.filters.mine = false;
    open(thread, { scroll: true });
  }
  function locationChanged(): void {
    if (!live) return;
    deepLinked = false;
    applyDeepLink();
  }

  function onKeydown(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.isComposing || event.repeat) return;
    const path = pathOf(event);
    const origin = path[0];
    if (event.key === "Escape") {
      if (path.some(element => element.matches("[data-slot='comment-composer']"))) return;
      if (view.active || view.draft || view.openId) exit(true);
      return;
    }
    if (readers || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || isEditable(path)) return;
    if (event.key === "Enter" && view.active && origin && !path.some(ignore) && origin !== document.body && origin !== document.documentElement) {
      event.preventDefault();
      try {
        startDraft(origin);
      } catch {
        // Ignore unanchorable keyboard targets when starting a draft.
      }
      return;
    }
    if (hotkey === false || event.key.toLowerCase() !== hotkey) return;
    event.preventDefault();
    toggle();
  }

  function sessionLoader(): () => () => void {
    const request = createCommentsRestRequest({ base: appCommentsBase(), guest: readCommentsGuest });
    return () => {
      view.pageCan = undefined;
      const controller = new AbortController();
      const { id, kind } = host.subject();
      const query = new URLSearchParams({ subjectKind: kind, subjectId: id });
      request<{ user: CommentUser | null; can?: CommentsPageCan }>(`/session?${query}`, { signal: controller.signal })
        .then(({ data }) => {
          if (controller.signal.aborted) return;
          view.serverUser = data.user ?? undefined;
          view.pageCan = data.can;
        }, () => {});
      return () => controller.abort();
    };
  }

  function connect(): () => void {
    const stops: Array<() => void> = [];
    client.query = pageQuery();
    stops.push(client.onChange(() => {
      view.status = client.status;
      view.threads = client.threads;
      if (view.hoverId !== null && !view.threads.some(thread => thread.id === view.hoverId)) view.hoverId = null;
      view.outboxEntries = client.outbox?.entries ?? [];
    }));
    view.status = client.status;
    view.threads = client.threads;
    stops.push(client.start());
    if (host.session) {
      stops.push(onCommentsGuestSaved((guest) => {
        view.savedGuest = guest;
      }));
    }
    const listeners = new AbortController();
    const { signal } = listeners;
    document.addEventListener("keydown", onKeydown, { signal });

    let frame = 0;
    const schedule = (): void => {
      if (frame || (view.threads.length === 0 && !view.draft && view.positions.size === 0)) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
    };
    window.addEventListener("scroll", schedule, { capture: true, passive: true, signal });
    window.addEventListener("resize", schedule, { signal });
    window.addEventListener("load", schedule, { capture: true, signal });
    document.fonts?.addEventListener("loadingdone", schedule, { signal });
    window.addEventListener("popstate", locationChanged, { signal });
    const observer = new MutationObserver(records => {
      if (records.every(record => {
        const element = record.target instanceof Element ? record.target : record.target.parentElement;
        return element !== null && defaultIgnore(element);
      })) return;
      schedule();
    });
    const resizes = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(schedule);
    live = { schedule, observer, resizes, watched: new Set(), session: host.session ? sessionLoader() : undefined };
    stops.push(() => {
      live = undefined;
      listeners.abort();
      observer.disconnect();
      resizes?.disconnect();
      clearTimeout(revealTimer);
      if (frame) cancelAnimationFrame(frame);
      seen.stop();
    });
    return () => {
      for (const stop of stops.splice(0)) stop();
    };
  }

  const sync: CommentsCoreSync = {
    session: () => live?.session?.() ?? (() => {}),
    location: locationChanged,
    root() {
      if (!live) return;
      const value = root();
      live.observer.disconnect();
      live.observer.observe(document.documentElement, observeOptions);
      if (value !== document) live.observer.observe(value, observeOptions);
      live.schedule();
    },
    positions() {
      if (!live) return;
      const now = new Set<Element>();
      for (const position of view.positions.values()) if (!position.detached && position.element) now.add(position.element);
      for (const element of live.watched) {
        if (!now.has(element)) {
          live.resizes?.unobserve(element);
          live.watched.delete(element);
        }
      }
      for (const element of now) {
        if (!live.watched.has(element)) {
          live.resizes?.observe(element);
          live.watched.add(element);
        }
      }
    },
    ready: applyDeepLink,
    query() {
      if (!live) return;
      client.query = pageQuery();
      if (suspended && !sameCommentSubject(suspended.subject, host.subject())) suspended = null;
      cancelDraft();
      view.openId = null;
      view.hoverId = null;
      deepLinked = false;
      client.refresh().catch(() => undefined);
    },
    opened(thread) {
      if (live && thread && thread.id !== view.openId) view.openId = thread.id;
    },
  };

  async function users(query: string, threadId?: string): Promise<CommentUser[]> {
    const result = await client.users({ query, ...(threadId ? { threadId } : { subject: host.subject() }) });
    if (result.some(person => view.found.get(person.id) !== person)) {
      const next = new Map(view.found);
      for (const person of result) next.set(person.id, person);
      view.found = next;
    }
    return result;
  }

  const apiCan: CommentCan = (action, target) => commentsApiCan(host.user(), view.pageCan, action, target);
  const can: CommentCan = (action, target) => host.user() !== undefined && (options.can ?? (host.session ? apiCan : defaultCommentCan(host.user())))(action, target);

  const outbox = {
    enabled: client.outbox !== undefined,
    delivery(threadId: string, messageId?: string): CommentDelivery | undefined {
      const thread = view.threads.find(item => item.id === threadId);
      return messageId === undefined ? thread?.delivery : thread?.messages.find(item => item.id === messageId)?.delivery;
    },
    retry: async (id?: string): Promise<void> => client.outbox?.retry(id),
    dismiss: async (id: string): Promise<boolean> => (await client.outbox?.dismiss(id)) ?? false,
    edit: async (id: string, body: string, mentions?: string[], mentionNames?: Record<string, string>): Promise<boolean> => (await client.outbox?.edit(id, body, mentions, mentionNames)) ?? false,
  };

  const actions = {
    can,
    retainMark,
    flash,
    suspendCommenting,
    enter,
    exit,
    toggle,
    startDraft,
    cancelDraft,
    send,
    open,
    close,
    async create({ anchor = { kind: "page" }, attachments, body, files, mentions, mentionNames }: { body: string; mentions?: string[]; mentionNames?: Record<string, string>; attachments?: string[]; files?: Blob[] | Promise<Blob[]>; anchor?: CommentAnchor }): Promise<CommentThread> {
      const thread = await client.create({ subject: host.subject(), anchor, body, mentions, ...(mentionNames ? { mentionNames } : {}), ...(attachments?.length ? { attachments } : {}), ...(someFiles(files) ? { files } : {}) });
      flash(thread.id);
      return thread;
    },
    async reply(threadId: string, body: string, mentions?: string[], attachments?: string[], files?: Blob[] | Promise<Blob[]>, mentionNames?: Record<string, string>): Promise<CommentThread> {
      const thread = await client.reply({ threadId, body, mentions, ...(mentionNames ? { mentionNames } : {}), ...(attachments?.length ? { attachments } : {}), ...(someFiles(files) ? { files } : {}) });
      flash(threadId);
      return thread;
    },
    edit: (threadId: string, messageId: string, body: string, mentions?: string[], mentionNames?: Record<string, string>): Promise<CommentThread> => client.edit({ threadId, messageId, body, mentions, ...(mentionNames ? { mentionNames } : {}) }),
    async remove(threadId: string, messageId?: string): Promise<CommentThread | null> {
      const next = await client.delete({ threadId, messageId });
      if (!next && view.openId === threadId) {
        view.openId = null;
        view.hoverId = null;
      }
      return next;
    },
    resolve: (threadId: string): Promise<CommentThread> => client.resolve({ threadId }),
    reopen: (threadId: string): Promise<CommentThread> => client.reopen({ threadId }),
    users,
    link,
    measure,
  };

  return { actions, connect, outbox, seen, setScope, sync };
}
