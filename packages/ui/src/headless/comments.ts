import {
  computed,
  getCurrentInstance,
  isRef,
  onBeforeUnmount,
  onMounted,
  provide,
  proxyRefs,
  reactive,
  ref,
  shallowRef,
  toRaw,
  toValue,
  watch,
  type ComputedRef,
  type MaybeRefOrGetter,
  type Ref,
  type ShallowRef,
} from "vue";
import {
  createCommentsClient,
  readCommentsGuest,
  type AnchorPosition,
  type AnchorTarget,
  type CommentAnchor,
  type CommentDelivery,
  type CommentsClient,
  type CommentsOutboxEntry,
  type CommentsClientStatus,
  type CommentsPageCan,
  type CommentSubject,
  type CommentThread,
  type CommentUser,
  type CreateAnchorOptions,
} from "@vite-hub/comments/client";
import { uiErrorDiagnostics } from "../error-diagnostics.ts";
import type { CommentVisibility } from "./comment-visibility.ts";
import { useSelectedComment } from "../internal/comment-selection.ts";
import { commentsKey, injectComments } from "../internal/comments-context.ts";
import {
  commentsSessionUser,
  commentThreadKeys,
  countComments,
  createCommentsCore,
  leavingCommentIds,
  listedComments,
  markedCommentIds,
  pageComments,
  shownCommentIds,
  type CommentCan,
  type CommentDraft,
  type CommentFilterState,
  type CommentListQuery,
  type CommentMarksQuery,
  type CommentScope,
} from "../internal/comments-core.ts";

export { defaultCommentCan, draftPositionKey, type CommentCan, type CommentDraft, type CommentFilterState, type CommentScope, type CommentThreadAction } from "../internal/comments-core.ts";

export interface UseCommentsOptions {
  /**
   * Default: a client for the Comments API of this app. The user is the one that the server signed in, or the guest
   * that `saveCommentsGuest()` saved in this browser.
   */
  client?: CommentsClient;
  /** What the threads of this page are about. For a page, `{ kind: "page", id: location.pathname }`. */
  subject: MaybeRefOrGetter<CommentSubject>;
  /** The signed-in user. Defaults to `client.user`. */
  user?: MaybeRefOrGetter<CommentUser | undefined>;
  /** People that the app already knows, such as the ones that a server answer named. Their mentions show as chips. */
  people?: MaybeRefOrGetter<readonly CommentUser[]>;
  /** Where anchors are looked up. Defaults to the document. */
  root?: MaybeRefOrGetter<ParentNode | undefined>;
  /** The query parameter that deep-links a thread. Default `"comment"`. */
  param?: string;
  /** The key that toggles comment mode. Default `"c"`. `false` turns the key off. */
  hotkey?: string | false;
  /** Elements that anchors skip. Defaults to the comment UI. */
  ignore?: (element: Element) => boolean;
  /** Where the comment UI lives: the document, or the shadow root of the overlay. Composers are looked up there. Defaults to the document. */
  uiRoot?: MaybeRefOrGetter<ParentNode | undefined>;
  /** The URL of the page that a subject lives on, for a link to a thread. Page subjects use their id as the path. Other subjects need this, or their link is the current page. */
  subjectUrl?: (subject: CommentSubject) => string | undefined;
  /** Where the deep link is read. Defaults to `window.location`. */
  location?: () => Pick<Location, "href" | "origin" | "search">;
  /** Load the threads and listen for keys when the component mounts. Default `true`. Call `start()` yourself when `false`. */
  autoStart?: boolean;
  /**
   * What the signed-in user may do, such as your app's sharing rules. Defaults to `defaultCommentCan()` with a `client`,
   * else to what the Comments API of the app allows.
   */
  can?: CommentCan;
  /**
   * Which comments show on the page. Default `"all"`. Pass a ref to keep the reader's choice, such as one saved in
   * `localStorage`: the state reads and writes it.
   */
  visibility?: CommentVisibility | Ref<CommentVisibility>;
  /** How long a comment or reply that was just sent shows while comments are hidden. Default `2500`. */
  flashMs?: number;
}

/**
 * The comments and replies that the client's outbox saved and did not send yet. Without the `outbox` option of
 * `createCommentsClient()`, it is empty and its actions do nothing.
 */
export interface CommentsOutboxState {
  /** `true` when the client has an outbox. */
  readonly enabled: boolean;
  /** The entries that wait or go out now, in order. */
  readonly queued: ComputedRef<readonly CommentsOutboxEntry[]>;
  /** The entries that the server refused. */
  readonly failures: ComputedRef<readonly CommentsOutboxEntry[]>;
  /** Whether the thread, or one of its messages, is waiting or refused. `undefined` when the server has it. */
  delivery: (threadId: string, messageId?: string) => CommentDelivery | undefined;
  /** Sends the waiting comment or reply `id` now. Without `id`, the whole queue tries again, such as after a sign-in. */
  retry: (id?: string) => Promise<void>;
  /** Removes the waiting comment or reply. `false` while it is on its way. */
  dismiss: (id: string) => Promise<boolean>;
  /** Changes the text of the waiting comment or reply. A refused one goes back in the queue. `false` while it is on its way. */
  edit: (id: string, body: string, mentions?: string[]) => Promise<boolean>;
}

export interface CommentsState {
  readonly client: CommentsClient;
  readonly subject: ComputedRef<CommentSubject>;
  readonly user: ComputedRef<CommentUser | undefined>;
  /** Whether the signed-in user may reply, resolve, edit, or delete. Always false without a user. */
  readonly can: CommentCan;
  /** Every person the state knows: the user, the authors of threads, the people that `users()` found, and `people`. Mentions get their names here. */
  readonly people: ComputedRef<CommentUser[]>;
  /** Comment mode: a click drops a pin. */
  readonly active: Ref<boolean>;
  readonly scope: Ref<CommentScope>;
  readonly filters: CommentFilterState;
  readonly status: Ref<CommentsClientStatus>;
  /** Every thread that the client holds, with the ones that wait in the outbox. */
  readonly threads: ShallowRef<readonly CommentThread[]>;
  readonly outbox: CommentsOutboxState;
  /** The threads of this page that pass the filters. They get pins. */
  readonly pageThreads: ComputedRef<CommentThread[]>;
  /** The threads that pass the filters, for the page or the whole site as `scope` says. The list shows them. */
  readonly listed: ComputedRef<CommentThread[]>;
  readonly openThreads: ComputedRef<CommentThread[]>;
  readonly counts: ComputedRef<{ open: number; resolved: number }>;
  /** Pin positions by thread id, and `"draft"` for the comment being written. */
  readonly positions: ShallowRef<ReadonlyMap<string, AnchorPosition>>;
  readonly draft: Ref<CommentDraft | null>;
  readonly openId: Ref<string | null>;
  readonly hoverId: Ref<string | null>;
  readonly opened: ComputedRef<CommentThread | undefined>;
  readonly listOpen: Ref<boolean>;
  /** Goes up when a composer with text stopped a click or a key. The composer shakes by itself. */
  readonly blocked: Ref<number>;
  /** Which comments show. Writing or opening a comment never changes it. */
  readonly visibility: Ref<CommentVisibility>;
  /**
   * The ids of the threads of this page that get a pin or a mark: all of them, or while comments are hidden, the open
   * thread and each one that was just sent or replied to. The draft always shows.
   */
  readonly shown: ComputedRef<ReadonlySet<string>>;
  /** The ids of threads that stopped showing while comments are hidden, for 180 ms. Their marks play the pop-out. */
  readonly leaving: ComputedRef<ReadonlySet<string>>;
  /** Keeps page marks visible without opening a popover. Call the returned release function when the panel closes. */
  retainMark: (id: string) => () => void;
  isShown: (id: string) => boolean;
  /** Shows the thread for `flashMs` while comments are hidden. `send()`, `create()`, and `reply()` call it. */
  flash: (id: string) => void;
  enter: () => void;
  exit: () => void;
  toggle: () => void;
  /**
   * Starts a draft on a point, an element, a selection, or `"page"`. Ends an empty draft first, and keeps one with text.
   * A pin has no number until the server assigns one. `files` start in its composer, such as a screenshot of the area.
   */
  startDraft: (target: AnchorTarget, options?: CreateAnchorOptions & { files?: File[] }) => void;
  cancelDraft: () => void;
  /**
   * Sends the draft. Resolves with the new thread, or `undefined` when there is nothing to send or the send failed. With
   * an outbox the draft closes at once and the comment shows as pending, so the next draft can start while it is saved
   * and sent; a failure shows on that comment. Without one, the draft is `busy` until the server answers. `files` go
   * with the comment; with an outbox they may be a promise, such as a screenshot that renders after Send.
   */
  send: (options?: { files?: Blob[] | Promise<Blob[]> }) => Promise<CommentThread | undefined>;
  open: (thread: CommentThread | string, options?: { scroll?: boolean }) => void;
  /** Closes the thread, returning false when unsent text prevents closing or navigation. */
  close: () => boolean;
  /** Starts a thread on the subject. The anchor defaults to the whole page. */
  create: (input: { body: string; mentions?: string[]; attachments?: string[]; files?: Blob[] | Promise<Blob[]>; anchor?: CommentAnchor }) => Promise<CommentThread>;
  reply: (threadId: string, body: string, mentions?: string[], attachments?: string[], files?: Blob[] | Promise<Blob[]>) => Promise<CommentThread>;
  edit: (threadId: string, messageId: string, body: string, mentions?: string[]) => Promise<CommentThread>;
  remove: (threadId: string, messageId?: string) => Promise<CommentThread | null>;
  resolve: (threadId: string) => Promise<CommentThread>;
  reopen: (threadId: string) => Promise<CommentThread>;
  /** Finds people for a reply or edit in `threadId`, or for a new thread on the current subject. */
  users: (query: string, threadId?: string) => Promise<CommentUser[]>;
  /** The URL that opens the thread: its page with `?comment=<n>`. */
  link: (thread: CommentThread) => string;
  /** Measures every pin again. The state does it on scroll, resize, and DOM changes. */
  measure: () => void;
  /** Loads the threads and starts the key, layout, and deep-link handling. Returns a function that stops them. */
  start: () => () => void;
}

/** The comment state of one page. The styled parts, `CommentLayer` and the others, are built on it. */
export function useComments(options: UseCommentsOptions): CommentsState {
  const client = options.client ?? createCommentsClient();
  const serverUser = shallowRef<CommentUser>();
  const savedGuest = shallowRef(options.client ? undefined : readCommentsGuest());
  const pageCan = shallowRef<CommentsPageCan>();
  const subject = computed(() => toValue(options.subject));
  const sessionUser = computed(() => commentsSessionUser(serverUser.value, savedGuest.value));
  const user = computed(() => toValue(options.user) ?? client.user ?? sessionUser.value);
  const active = ref(false);
  const scopeValue = ref<CommentScope>("page");
  const scope = computed({ get: () => scopeValue.value, set: (value: CommentScope) => core.setScope(value) });
  const filters = reactive<CommentFilterState>({ open: true, resolved: false, mine: false });
  const status = ref<CommentsClientStatus>(client.status);
  const threads = shallowRef<readonly CommentThread[]>(client.threads);
  const outboxEntries = shallowRef<readonly CommentsOutboxEntry[]>(client.outbox?.entries ?? []);
  const positions = shallowRef<ReadonlyMap<string, AnchorPosition>>(new Map());
  const draft = ref<CommentDraft | null>(null);
  const openId = ref<string | null>(null);
  const retained = shallowRef<ReadonlyMap<symbol, string>>(new Map());
  const retainedIds = computed(() => new Set(retained.value.values()));
  const hoverId = ref<string | null>(null);
  const listOpen = ref(false);
  const blocked = ref(0);
  const visibility = isRef(options.visibility) ? options.visibility : ref<CommentVisibility>(options.visibility ?? "all");

  const found = shallowRef<ReadonlyMap<string, CommentUser>>(new Map());
  const people = computed(() => {
    const known = new Map<string, CommentUser>();
    const add = (person: CommentUser | undefined) => {
      if (!person) return;
      const previous = known.get(person.id);
      if (!previous || (!previous.username && (person.username || person.name))) known.set(person.id, person);
    };
    for (const person of found.value.values()) add(person);
    for (const person of toValue(options.people) ?? []) add(person);
    for (const thread of threads.value) {
      add(thread.author);
      add(thread.resolvedBy);
      for (const message of thread.messages) add(message.author);
    }
    add(user.value);
    return [...known.values()];
  });

  const query: CommentListQuery = {
    filters,
    get scope() {
      return scope.value;
    },
    get subject() {
      return subject.value;
    },
    get userId() {
      return user.value?.id;
    },
  };
  const pageThreads = computed(() => pageComments(threads.value, query));
  const listed = computed(() => listedComments(threads.value, query));
  const tally = computed(() => countComments(threads.value, query));
  const opened = useSelectedComment(threads, openId);
  const threadKeys = computed(() => commentThreadKeys(threads.value));
  const markKey = (id: string) => threadKeys.value.get(id) ?? id;

  const core = createCommentsCore({
    client,
    session: !options.client,
    view: proxyRefs({ active, scope: scopeValue, filters, status, threads, outboxEntries, positions, draft, openId, hoverId, blocked, retained, found, serverUser, savedGuest, pageCan }),
    options,
    visibility: visibility.value,
    subject: () => subject.value,
    user: () => user.value,
    marked: () => marked.value,
    keyOf: markKey,
    root: () => toValue(options.root),
    uiRoot: () => toValue(options.uiRoot),
    plain: toRaw,
  });
  const { seen } = core;
  const seenChanges = ref(0);
  seen.subscribe(() => seenChanges.value++);
  watch(opened, core.sync.opened, { flush: "sync" });
  watch(visibility, value => seen.set(value), { flush: "sync" });
  watch(openId, id => seen.open(id === null ? null : markKey(id)), { flush: "sync" });
  watch(hoverId, id => seen.hover(id === null ? null : markKey(id)), { flush: "sync" });
  const marks: CommentMarksQuery = {
    keyOf: markKey,
    seen,
    get retained() {
      return retainedIds.value;
    },
    get visibility() {
      return visibility.value;
    },
  };
  const marked = computed(() => {
    void seenChanges.value;
    return markedCommentIds(threads.value, { subject: subject.value, pageThreads: pageThreads.value, opened: opened.value }, marks);
  });
  const shown = computed<ReadonlySet<string>>(() => {
    void seenChanges.value;
    return shownCommentIds(() => marked.value, marks);
  });
  const leaving = computed<ReadonlySet<string>>(() => {
    void seenChanges.value;
    return leavingCommentIds(() => marked.value, marks);
  });

  function start(): () => void {
    const stops = [core.connect()];
    if (!options.client) stops.push(watch([() => subject.value.kind, () => subject.value.id], (_now, _before, onCleanup) => onCleanup(core.sync.session()), { immediate: true }));
    stops.push(watch(() => options.location?.().search, core.sync.location));
    stops.push(watch(() => toValue(options.root) ?? document, core.sync.root, { immediate: true, flush: "post" }));
    stops.push(watch(positions, core.sync.positions, { flush: "post" }));
    stops.push(watch([marked, () => draft.value?.anchor, openId], () => core.actions.measure(), { flush: "post" }));
    stops.push(watch(() => status.value === "ready", core.sync.ready, { immediate: true }));
    stops.push(watch(() => `${subject.value.kind}\u0000${subject.value.id}\u0000${scope.value}`, core.sync.query));
    return () => {
      for (const stop of stops.splice(0)) stop();
    };
  }

  const state: CommentsState = {
    client,
    subject,
    user,
    people,
    active,
    scope,
    filters,
    status,
    threads,
    outbox: {
      ...core.outbox,
      queued: computed(() => outboxEntries.value.filter(entry => entry.status !== "failed")),
      failures: computed(() => outboxEntries.value.filter(entry => entry.status === "failed")),
    },
    pageThreads,
    listed,
    openThreads: computed(() => tally.value.openThreads),
    counts: computed(() => tally.value.counts),
    positions,
    draft,
    openId,
    hoverId,
    opened,
    listOpen,
    blocked,
    visibility,
    shown,
    leaving,
    isShown: id => shown.value.has(id),
    ...core.actions,
    start,
  };

  if (options.autoStart !== false && getCurrentInstance()) {
    let stop: (() => void) | undefined;
    onMounted(() => {
      stop = start();
    });
    onBeforeUnmount(() => stop?.());
  }
  return state;
}

/** Makes `state` the one that `CommentToolbar`, `CommentList`, and `CommentFilters` use inside this component tree. */
export function provideComments(state: CommentsState): void {
  provide(commentsKey, state);
}

/** The state that a comment part uses: the one you pass, else the one of the nearest `CommentLayer` or `provideComments()`. Call it in `setup()`. */
export function useCommentsContext(state?: CommentsState): CommentsState {
  const found = state ?? injectComments();
  if (!found) {
    throw uiErrorDiagnostics.UI_R0002({
      message: "Comment parts need a comments state. Put them inside CommentLayer, or pass the result of useComments() as the `comments` prop.",
    });
  }
  return found;
}
