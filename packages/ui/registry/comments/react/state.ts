"use client";

import { createCommentsClient, readCommentsGuest } from "@vite-hub/comments/client";
import type { AnchorPosition, CommentsClient, CommentsClientStatus, CommentsOutboxEntry, CommentSubject, CommentThread, CommentUser } from "@vite-hub/comments/client";
import {
  commentPeople,
  commentsSessionUser,
  commentThreadKeys,
  countComments,
  createCommentsCore,
  createCommentTask,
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
import { createContext, createElement, useContext, useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useModel } from "../../core/react/props.ts";

const none: never[] = [];

const rawOf = new WeakMap<object, object>();

const isPlainPrototype = (proto: unknown): boolean => proto === null || (typeof proto === "object" && Object.getPrototypeOf(proto) === null);

const isPlain = (value: unknown): value is object => typeof value === "object" && value !== null && isPlainPrototype(Object.getPrototypeOf(value));

// SAFETY: a proxy is registered under its target, which has the type of the value it wraps.
export const plain = <Value,>(value: Value): Value => (rawOf.get(value as object) as Value | undefined) ?? value;

export function observe<Target extends object>(target: Target, notify: () => void): Target {
  const wrapped = new WeakMap<object, object>();
  const wrap = <Value extends object>(value: Value): Value => {
    const known = wrapped.get(value);
    // SAFETY: the cache holds the proxy of this very value.
    if (known) return known as Value;
    const proxy = new Proxy(value, {
      get(object, key, receiver) {
        const found = Reflect.get(object, key, receiver);
        return isPlain(found) ? wrap(found) : found;
      },
      set(object, key, next) {
        const stored = plain(next);
        if (Object.is(Reflect.get(object, key), stored)) return true;
        Reflect.set(object, key, stored);
        notify();
        return true;
      },
    });
    wrapped.set(value, proxy);
    rawOf.set(proxy, value);
    return proxy;
  };
  return wrap(target);
}

export function useRerender(): () => void {
  return useReducer((count: number) => count + 1, 0)[1];
}

export function useTask() {
  const rerender = useRerender();
  const [task] = useState(() => {
    const view = observe<{ busy: boolean; error: string | undefined }>({ busy: false, error: undefined }, rerender);
    return { view, run: createCommentTask(view) };
  });
  return task;
}

export function useStable<Value>(value: Value): Value {
  const previous = useRef(value);
  if (JSON.stringify(previous.current) !== JSON.stringify(value)) previous.current = value;
  return previous.current;
}

export function useChange(dependencies: readonly unknown[], run: (previous: readonly unknown[]) => void | (() => void), layout = false): void {
  const previous = useRef(dependencies);
  const effect = layout ? useLayoutEffect : useEffect;
  effect(() => {
    const before = previous.current;
    previous.current = dependencies;
    if (before.length === dependencies.length && before.every((value, index) => Object.is(value, dependencies[index]))) return;
    return run(before);
  });
}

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
  edit: (id: string, body: string, mentions?: string[]) => Promise<boolean>;
}

type Core = ReturnType<typeof createCommentsCore>;
type CoreActions = Core["actions"];

export interface CommentsState extends CoreActions {
  readonly client: CommentsClient;
  readonly subject: CommentSubject;
  readonly user: CommentUser | undefined;
  readonly people: CommentUser[];
  readonly active: boolean;
  readonly scope: CommentScope;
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
  readonly hoverId: string | null;
  readonly listOpen: boolean;
  readonly opened: CommentThread | undefined;
  readonly blocked: number;
  readonly visibility: CommentVisibility;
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

const CommentsContext = createContext<CommentsState | undefined>(undefined);

export const useOptionalComments = (): CommentsState | undefined => useContext(CommentsContext);

export function CommentsProvider({ value, children }: { value: CommentsState; children?: ReactNode }) {
  return createElement(CommentsContext, { value }, children);
}

export function useCommentsContext(state?: CommentsState): CommentsState {
  const context = useContext(CommentsContext);
  const found = state ?? context;
  if (!found) throw new Error("Comment parts need a comments state. Put them inside CommentsProvider, or pass the result of useComments() as the `comments` prop.");
  return found;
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
  const rerender = useRerender();
  const latest = useRef(options);
  const [visibility, setVisibility] = useModel(options.visibility, "all", options.onVisibilityChange);
  const shownVisibility = useRef(visibility);
  latest.current = options;
  shownVisibility.current = visibility;
  const [client] = useState(() => options.client ?? createCommentsClient());
  const [machine] = useState(() => {
    const view = observe<CommentsCoreView>({
      active: false,
      scope: "page",
      filters: { open: true, resolved: false, mine: false },
      status: client.status,
      threads: client.threads,
      outboxEntries: client.outbox?.entries ?? [],
      positions: new Map(),
      draft: null,
      openId: null,
      hoverId: null,
      blocked: 0,
      retained: new Map(),
      found: new Map(),
      serverUser: undefined,
      savedGuest: options.client ? undefined : readCommentsGuest(),
      pageCan: undefined,
    }, rerender);
    const keys = keysOf();
    let selection: CommentSelection = { id: null, thread: undefined };
    const keyOf = (id: string) => keys(view.threads).get(id) ?? id;
    const derive = () => {
      const settings = latest.current;
      const threads = view.threads;
      const user = settings.user ?? client.user ?? commentsSessionUser(view.serverUser, view.savedGuest);
      const query: CommentListQuery = { filters: view.filters, scope: view.scope, subject: settings.subject, userId: user?.id };
      const pageThreads = pageComments(threads, query);
      selection = selectComment(threads, view.openId, selection);
      const marks = { keyOf, seen: core.seen, retained: new Set(view.retained.values()), visibility: shownVisibility.current };
      const marked = markedCommentIds(threads, { subject: settings.subject, pageThreads, opened: selection.thread }, marks);
      return { listed: listedComments(threads, query), marked, marks, opened: selection.thread, pageThreads, query, tally: countComments(threads, query), user };
    };
    const core = createCommentsCore({
      client,
      session: !options.client,
      view,
      options: {
        get param() { return latest.current.param; },
        get hotkey() { return latest.current.hotkey; },
        get ignore() { return latest.current.ignore; },
        get subjectUrl() { return latest.current.subjectUrl; },
        get location() { return latest.current.location; },
        get can() { return latest.current.can; },
        get flashMs() { return latest.current.flashMs; },
      },
      visibility,
      subject: () => latest.current.subject,
      user: () => derive().user,
      marked: () => derive().marked,
      keyOf,
      root: () => latest.current.root,
      uiRoot: () => latest.current.uiRoot,
      plain,
    });
    return { core, derive, keyOf, view };
  });
  const { core, derive, keyOf, view } = machine;
  const [listOpen, setListOpen] = useState(false);
  const [running, setRunning] = useState(options.autoStart !== false);

  const derived = derive();
  const { marked, marks, opened, tally, user } = derived;
  const shown = shownCommentIds(() => marked, marks);
  const leaving = leavingCommentIds(() => marked, marks);
  const subject = options.subject;
  const markedKey = [...marked].join("\u0000");
  const draftAnchor = view.draft?.anchor;

  useEffect(() => core.seen.subscribe(rerender), [core, rerender]);
  useChange([visibility], () => core.seen.set(visibility));
  useChange([view.openId], () => core.seen.open(view.openId === null ? null : keyOf(view.openId)));
  useChange([view.hoverId], () => core.seen.hover(view.hoverId === null ? null : keyOf(view.hoverId)));
  useChange([opened], () => core.sync.opened(opened));
  useLayoutEffect(() => (running ? core.connect() : undefined), [core, running]);
  useEffect(() => (running && !options.client ? core.sync.session() : undefined), [core, running, options.client, subject.kind, subject.id]);
  useChange([options.location?.().search], () => {
    if (running) core.sync.location();
  });
  useLayoutEffect(() => {
    if (running) core.sync.root();
  }, [core, running, options.root]);
  useChange([view.positions], () => {
    if (running) core.sync.positions();
  }, true);
  useChange([markedKey, draftAnchor, view.openId], () => {
    if (running) core.actions.measure();
  }, true);
  useEffect(() => {
    if (running && view.status === "ready") core.sync.ready();
  }, [core, running, view.status]);
  useChange([subject.kind, subject.id, view.scope], () => {
    if (running) core.sync.query();
  });

  const start = () => {
    setRunning(true);
    return () => setRunning(false);
  };

  return {
    client,
    subject,
    user,
    people: commentPeople({ found: view.found.values(), people: options.people ?? none, threads: view.threads, user }),
    active: view.active,
    scope: view.scope,
    filters: { ...view.filters },
    status: view.status,
    threads: view.threads,
    outbox: {
      ...core.outbox,
      queued: queuedOutboxEntries(view.outboxEntries),
      failures: failedOutboxEntries(view.outboxEntries),
    },
    pageThreads: derived.pageThreads,
    listed: derived.listed,
    openThreads: tally.openThreads,
    counts: tally.counts,
    positions: view.positions,
    draft: view.draft ? { ...plain(view.draft) } : null,
    openId: view.openId,
    hoverId: view.hoverId,
    opened,
    listOpen,
    blocked: view.blocked,
    visibility,
    shown,
    leaving,
    setScope: core.setScope,
    setFilters: (filters) => Object.assign(view.filters, filters),
    setHoverId: (id) => {
      view.hoverId = id;
    },
    setListOpen,
    setVisibility,
    isShown: (id) => shown.has(id),
    ...core.actions,
    start,
  };
}
