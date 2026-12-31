import { createCommentsClient, readCommentsGuest } from "@vite-hub/comments/client";
import type { AnchorPosition, CommentsClient, CommentsClientStatus, CommentsOutboxEntry, CommentsPageCan, CommentSubject, CommentThread, CommentUser } from "@vite-hub/comments/client";
import {
  commentPeople,
  commentsSessionUser,
  commentThreadKeys,
  countComments,
  createCommentsCore,
  failedOutboxEntries,
  leavingCommentIds,
  listedComments,
  markedCommentIds,
  pageComments,
  queuedOutboxEntries,
  selectComment,
  shownCommentIds,
} from "@vite-hub/ui/comments/core";
import type { CommentCan, CommentDraft, CommentFilterState, CommentListQuery, CommentScope, CommentSelection, CommentsCoreView, CommentVisibility } from "@vite-hub/ui/comments/core";
import { getContext, setContext, untrack } from "svelte";
import { onChange } from "./reactive.svelte.ts";

const none: never[] = [];

export interface UseCommentsOptions {
  client?: CommentsClient;
  subject: CommentSubject;
  user?: CommentUser;
  people?: readonly CommentUser[];
  root?: ParentNode;
  param?: string;
  hotkey?: string | false;
  ignore?: (element: Element) => boolean;
  uiRoot?: ParentNode;
  subjectUrl?: (subject: CommentSubject) => string | undefined;
  location?: () => Pick<Location, "href" | "origin" | "search">;
  autoStart?: boolean;
  can?: CommentCan;
  visibility?: CommentVisibility;
  onVisibilityChange?: (visibility: CommentVisibility) => void;
  flashMs?: number;
}

export interface CommentsOutboxState {
  readonly enabled: boolean;
  readonly queued: readonly CommentsOutboxEntry[];
  readonly failures: readonly CommentsOutboxEntry[];
  delivery: ReturnType<typeof createCommentsCore>["outbox"]["delivery"];
  retry: (id?: string) => Promise<void>;
  dismiss: (id: string) => Promise<boolean>;
  edit: (id: string, body: string, mentions?: string[], mentionNames?: Record<string, string>) => Promise<boolean>;
}

type Core = ReturnType<typeof createCommentsCore>;
type CoreActions = Core["actions"];

export interface CommentsState extends CoreActions {
  readonly client: CommentsClient;
  readonly subject: CommentSubject;
  readonly user: CommentUser | undefined;
  readonly people: CommentUser[];
  readonly active: boolean;
  scope: CommentScope;
  readonly filters: Readonly<CommentFilterState>;
  readonly status: CommentsClientStatus;
  readonly threads: readonly CommentThread[];
  readonly outbox: CommentsOutboxState;
  readonly pageThreads: CommentThread[];
  readonly listed: CommentThread[];
  readonly openThreads: CommentThread[];
  readonly counts: { open: number; resolved: number };
  readonly positions: ReadonlyMap<string, AnchorPosition>;
  readonly draft: CommentDraft | null;
  readonly openId: string | null;
  hoverId: string | null;
  listOpen: boolean;
  readonly opened: CommentThread | undefined;
  readonly blocked: number;
  visibility: CommentVisibility;
  readonly shown: ReadonlySet<string>;
  readonly leaving: ReadonlySet<string>;
  setScope: (scope: CommentScope) => void;
  setFilters: (filters: Partial<CommentFilterState>) => void;
  setHoverId: (id: string | null) => void;
  setListOpen: (open: boolean) => void;
  setVisibility: (visibility: CommentVisibility) => void;
  isShown: (id: string) => boolean;
  start: () => () => void;
}

const contextKey = Symbol("vitehub-comments");

export const useOptionalComments = (): CommentsState | undefined => getContext<CommentsState | undefined>(contextKey);

export function provideComments(state: CommentsState): CommentsState {
  setContext(contextKey, state);
  return state;
}

export function useCommentsContext(state?: CommentsState): CommentsState {
  const found = state ?? useOptionalComments();
  if (!found) throw new Error("Comment parts need a comments state. Put them inside CommentsProvider, or pass the result of useComments() as the `comments` prop.");
  return found;
}

class CommentsView implements CommentsCoreView {
  active = $state.raw(false);
  scope = $state.raw<CommentScope>("page");
  filters = $state<CommentFilterState>({ open: true, resolved: false, mine: false });
  status = $state.raw<CommentsClientStatus>("idle");
  threads = $state.raw<readonly CommentThread[]>([]);
  outboxEntries = $state.raw<readonly CommentsOutboxEntry[]>([]);
  positions = $state.raw<ReadonlyMap<string, AnchorPosition>>(new Map());
  draft = $state<CommentDraft | null>(null);
  openId = $state.raw<string | null>(null);
  hoverId = $state.raw<string | null>(null);
  blocked = $state.raw(0);
  retained = $state.raw<ReadonlyMap<symbol, string>>(new Map());
  found = $state.raw<ReadonlyMap<string, CommentUser>>(new Map());
  serverUser = $state.raw<CommentUser | undefined>(undefined);
  savedGuest = $state.raw<ReturnType<typeof readCommentsGuest>>(undefined);
  pageCan = $state.raw<CommentsPageCan | undefined>(undefined);
}

function keysOf() {
  let threads: readonly CommentThread[] | undefined;
  let keys = new Map<string, string>();
  return (next: readonly CommentThread[]) => {
    if (next !== threads) {
      threads = next;
      keys = commentThreadKeys(next);
    }
    return keys;
  };
}

export function useComments(options: UseCommentsOptions): CommentsState {
  const client = options.client ?? createCommentsClient();
  const view = new CommentsView();
  view.status = client.status;
  view.threads = client.threads;
  view.outboxEntries = client.outbox?.entries ?? [];
  view.savedGuest = options.client ? undefined : readCommentsGuest();

  let own = $state.raw<CommentVisibility>(untrack(() => options.visibility ?? "all"));
  const visibility = $derived(options.visibility ?? own);
  let listOpen = $state(false);
  let running = $state(untrack(() => options.autoStart !== false));
  let ticks = 0;
  let seen = $state(0);

  const keys = keysOf();
  const keyOf = (id: string) => keys(view.threads).get(id) ?? id;
  let selection: CommentSelection = { id: null, thread: undefined };

  const user = $derived(options.user ?? client.user ?? commentsSessionUser(view.serverUser, view.savedGuest));
  const query = $derived<CommentListQuery>({ filters: view.filters, scope: view.scope, subject: options.subject, userId: user?.id });
  const pageThreads = $derived(pageComments(view.threads, query));
  const opened = $derived.by(() => {
    selection = selectComment(view.threads, view.openId, selection);
    return selection.thread;
  });
  const marks = $derived.by(() => {
    void seen;
    return { keyOf, seen: core.seen, retained: new Set(view.retained.values()), visibility };
  });
  const marked = $derived(markedCommentIds(view.threads, { subject: options.subject, pageThreads, opened }, marks));
  const shown = $derived(shownCommentIds(() => marked, marks));
  const leaving = $derived(leavingCommentIds(() => marked, marks));
  const listed = $derived(listedComments(view.threads, query));
  const tally = $derived(countComments(view.threads, query));
  const people = $derived(commentPeople({ found: view.found.values(), people: options.people ?? none, threads: view.threads, user }));
  const queued = $derived(queuedOutboxEntries(view.outboxEntries));
  const failures = $derived(failedOutboxEntries(view.outboxEntries));
  const markedKey = $derived([...marked].join("\u0000"));

  const core = createCommentsCore({
    client,
    session: !options.client,
    view,
    options: {
      get param() { return options.param; },
      get hotkey() { return options.hotkey; },
      get ignore() { return options.ignore; },
      get subjectUrl() { return options.subjectUrl; },
      get location() { return options.location; },
      get can() { return options.can; },
      get flashMs() { return options.flashMs; },
    },
    visibility: untrack(() => visibility),
    subject: () => options.subject,
    user: () => user,
    marked: () => marked,
    keyOf,
    root: () => options.root,
    uiRoot: () => options.uiRoot,
    // SAFETY: $state.snapshot copies the proxies of a value into plain objects of the same shape, so it has the type it was given.
    plain: (value) => $state.snapshot(value) as typeof value,
  });

  $effect(() => core.seen.subscribe(() => {
    seen = ++ticks;
  }));
  onChange(() => visibility, () => core.seen.set(visibility));
  onChange(() => view.openId, () => core.seen.open(view.openId === null ? null : keyOf(view.openId)));
  onChange(() => view.hoverId, () => core.seen.hover(view.hoverId === null ? null : keyOf(view.hoverId)));
  onChange(() => opened, () => core.sync.opened(opened));
  $effect(() => {
    if (running) return untrack(() => core.connect());
  });
  $effect(() => {
    void [options.subject.kind, options.subject.id];
    if (running && !options.client) return untrack(() => core.sync.session());
  });
  onChange(() => options.location?.().search, () => running && core.sync.location());
  $effect(() => {
    void options.root;
    if (running) untrack(() => core.sync.root());
  });
  onChange(() => view.positions, () => running && core.sync.positions());
  onChange(() => [markedKey, view.draft?.anchor, view.openId], () => running && core.actions.measure());
  $effect(() => {
    if (running && view.status === "ready") untrack(() => core.sync.ready());
  });
  onChange(() => [options.subject.kind, options.subject.id, view.scope], () => running && core.sync.query());

  const setVisibility = (next: CommentVisibility) => {
    own = next;
    options.onVisibilityChange?.(next);
  };
  const setHoverId = (id: string | null) => {
    view.hoverId = id;
  };
  const setListOpen = (open: boolean) => {
    listOpen = open;
  };
  const outbox: CommentsOutboxState = {
    ...core.outbox,
    get queued() { return queued; },
    get failures() { return failures; },
  };

  return {
    get client() { return client; },
    get subject() { return options.subject; },
    get user() { return user; },
    get people() { return people; },
    get active() { return view.active; },
    get scope() { return view.scope; },
    set scope(next) { core.setScope(next); },
    get filters() { return view.filters; },
    get status() { return view.status; },
    get threads() { return view.threads; },
    outbox,
    get pageThreads() { return pageThreads; },
    get listed() { return listed; },
    get openThreads() { return tally.openThreads; },
    get counts() { return tally.counts; },
    get positions() { return view.positions; },
    get draft() { return view.draft; },
    get openId() { return view.openId; },
    get hoverId() { return view.hoverId; },
    set hoverId(id) { setHoverId(id); },
    get opened() { return opened; },
    get listOpen() { return listOpen; },
    set listOpen(open) { setListOpen(open); },
    get blocked() { return view.blocked; },
    get visibility() { return visibility; },
    set visibility(next) { setVisibility(next); },
    get shown() { return shown; },
    get leaving() { return leaving; },
    setScope: core.setScope,
    setFilters: (filters) => Object.assign(view.filters, filters),
    setHoverId,
    setListOpen,
    setVisibility,
    isShown: (id) => shown.has(id),
    ...core.actions,
    start() {
      running = true;
      return () => {
        running = false;
      };
    },
  };
}
