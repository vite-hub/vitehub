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
import { createContext, createElement, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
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

function sameValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) return false;
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false;
    for (let index = 0; index < left.length; index++) {
      if (!sameValue(left[index], right[index])) return false;
    }
    return true;
  }
  if (Array.isArray(right)) return false;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  for (const key of keys) {
    if (!Object.hasOwn(right, key) || !sameValue(Reflect.get(left, key), Reflect.get(right, key))) return false;
  }
  return true;
}

export function useStable<Value>(value: Value): Value {
  const previous = useRef(value);
  if (!sameValue(previous.current, value)) previous.current = value;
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
  const viewVersion = useRef(0);
  const seenVersion = useRef(0);
  latest.current = options;
  shownVisibility.current = visibility;
  const [client] = useState(() => options.client ?? createCommentsClient());
  const [machine] = useState(() => {
    const notifyView = () => {
      viewVersion.current++;
      rerender();
    };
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
    }, notifyView);
    const keys = keysOf();
    let selection: CommentSelection = { id: null, thread: undefined };
    const keyOf = (id: string) => keys(view.threads).get(id) ?? id;

    let cachedUser: {
      optionUser: CommentUser | undefined;
      clientUser: CommentUser | undefined;
      serverUser: CommentUser | undefined;
      savedGuest: CommentsCoreView["savedGuest"];
      value: CommentUser | undefined;
    } | undefined;
    const getUser = () => {
      const optionUser = latest.current.user;
      const clientUser = client.user;
      const serverUser = view.serverUser;
      const savedGuest = view.savedGuest;
      if (
        cachedUser &&
        cachedUser.optionUser === optionUser &&
        cachedUser.clientUser === clientUser &&
        cachedUser.serverUser === serverUser &&
        cachedUser.savedGuest === savedGuest
      ) {
        return cachedUser.value;
      }
      const value = optionUser ?? clientUser ?? commentsSessionUser(serverUser, savedGuest);
      cachedUser = { optionUser, clientUser, serverUser, savedGuest, value };
      return value;
    };

    let cachedList: {
      threads: readonly CommentThread[];
      subjectKind: CommentSubject["kind"];
      subjectId: string;
      scope: CommentScope;
      open: boolean;
      resolved: boolean;
      mine: boolean;
      userId: string | undefined;
      pageThreads: CommentThread[];
      listed: CommentThread[];
      tally: ReturnType<typeof countComments>;
    } | undefined;
    const getList = () => {
      const threads = view.threads;
      const subject = latest.current.subject;
      const scope = view.scope;
      const { open, resolved, mine } = view.filters;
      const userId = getUser()?.id;
      if (
        cachedList &&
        cachedList.threads === threads &&
        cachedList.subjectKind === subject.kind &&
        cachedList.subjectId === subject.id &&
        cachedList.scope === scope &&
        cachedList.open === open &&
        cachedList.resolved === resolved &&
        cachedList.mine === mine &&
        cachedList.userId === userId
      ) {
        return cachedList;
      }
      const query: CommentListQuery = { filters: { open, resolved, mine }, scope, subject, userId };
      cachedList = {
        threads,
        subjectKind: subject.kind,
        subjectId: subject.id,
        scope,
        open,
        resolved,
        mine,
        userId,
        pageThreads: pageComments(threads, query),
        listed: listedComments(threads, query),
        tally: countComments(threads, query),
      };
      return cachedList;
    };

    let cachedSelection: {
      threads: readonly CommentThread[];
      openId: string | null;
      value: CommentThread | undefined;
    } | undefined;
    const getOpened = () => {
      const threads = view.threads;
      const openId = view.openId;
      if (cachedSelection && cachedSelection.threads === threads && cachedSelection.openId === openId) {
        return cachedSelection.value;
      }
      selection = selectComment(threads, openId, selection);
      cachedSelection = { threads, openId, value: selection.thread };
      return selection.thread;
    };

    let cachedRetained: { map: CommentsCoreView["retained"]; set: ReadonlySet<string> } | undefined;
    const getRetainedSet = () => {
      const map = view.retained;
      if (cachedRetained && cachedRetained.map === map) return cachedRetained.set;
      const set = new Set(map.values());
      cachedRetained = { map, set };
      return set;
    };

    let cachedMarked: {
      threads: readonly CommentThread[];
      subjectKind: CommentSubject["kind"];
      subjectId: string;
      pageThreads: CommentThread[];
      opened: CommentThread | undefined;
      retained: ReadonlySet<string>;
      visibility: CommentVisibility;
      seenTick: number;
      marked: ReadonlySet<string>;
      marks: { keyOf: (id: string) => string; seen: Core["seen"]; retained: ReadonlySet<string>; visibility: CommentVisibility };
    } | undefined;
    const getMarkedState = () => {
      const threads = view.threads;
      const subject = latest.current.subject;
      const pageThreads = getList().pageThreads;
      const opened = getOpened();
      const retained = getRetainedSet();
      const currentVisibility = shownVisibility.current;
      const seenTick = currentVisibility === "hidden" ? seenVersion.current : -1;
      if (
        cachedMarked &&
        cachedMarked.threads === threads &&
        cachedMarked.subjectKind === subject.kind &&
        cachedMarked.subjectId === subject.id &&
        cachedMarked.pageThreads === pageThreads &&
        cachedMarked.opened === opened &&
        cachedMarked.retained === retained &&
        cachedMarked.visibility === currentVisibility &&
        cachedMarked.seenTick === seenTick
      ) {
        return cachedMarked;
      }
      const marks = { keyOf, seen: core.seen, retained, visibility: currentVisibility };
      const marked = markedCommentIds(threads, { subject, pageThreads, opened }, marks);
      cachedMarked = {
        threads,
        subjectKind: subject.kind,
        subjectId: subject.id,
        pageThreads,
        opened,
        retained,
        visibility: currentVisibility,
        seenTick,
        marked,
        marks,
      };
      return cachedMarked;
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
      user: getUser,
      marked: () => getMarkedState().marked,
      keyOf,
      root: () => latest.current.root,
      uiRoot: () => latest.current.uiRoot,
      plain,
    });
    return { core, getList, getMarkedState, getOpened, getUser, keyOf, view };
  });
  const { core, getList, getMarkedState, getOpened, getUser, keyOf, view } = machine;
  const [listOpen, setListOpen] = useState(false);
  const [running, setRunning] = useState(options.autoStart !== false);

  const user = getUser();
  const { pageThreads, listed, tally } = getList();
  const opened = getOpened();
  const { marked, marks } = getMarkedState();
  const seenTick = seenVersion.current;
  const shown = useMemo(() => shownCommentIds(() => marked, marks), [marked, marks, seenTick]);
  const leaving = useMemo(() => leavingCommentIds(() => marked, marks), [marked, marks, seenTick]);
  const peopleOption = options.people ?? none;
  const people = useMemo(
    () => commentPeople({ found: view.found.values(), people: peopleOption, threads: view.threads, user }),
    [view.found, peopleOption, view.threads, user],
  );
  const filters = useMemo(
    () => ({ open: view.filters.open, resolved: view.filters.resolved, mine: view.filters.mine }),
    [view.filters.open, view.filters.resolved, view.filters.mine],
  );
  const outbox = useMemo<CommentsOutboxState>(
    () => ({
      ...core.outbox,
      queued: queuedOutboxEntries(view.outboxEntries),
      failures: failedOutboxEntries(view.outboxEntries),
    }),
    [core.outbox, view.outboxEntries],
  );
  const markedKey = useMemo(() => [...marked].join("\u0000"), [marked]);
  const subject = options.subject;
  const draftAnchor = view.draft?.anchor;

  useEffect(() => core.seen.subscribe(() => {
    seenVersion.current++;
    rerender();
  }), [core, rerender]);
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

  const setFilters = useCallback((next: Partial<CommentFilterState>) => {
    Object.assign(view.filters, next);
  }, [view]);
  const setHoverId = useCallback((id: string | null) => {
    view.hoverId = id;
  }, [view]);
  const start = useCallback(() => {
    setRunning(true);
    return () => setRunning(false);
  }, []);
  const isShown = useCallback((id: string) => shown.has(id), [shown]);

  const currentViewVersion = viewVersion.current;
  return useMemo<CommentsState>(() => ({
    client,
    subject,
    user,
    people,
    active: view.active,
    scope: view.scope,
    filters,
    status: view.status,
    threads: view.threads,
    outbox,
    pageThreads,
    listed,
    openThreads: tally.openThreads,
    counts: tally.counts,
    positions: view.positions,
    get draft() { return view.draft; },
    openId: view.openId,
    hoverId: view.hoverId,
    opened,
    listOpen,
    blocked: view.blocked,
    visibility,
    shown,
    leaving,
    setScope: core.setScope,
    setFilters,
    setHoverId,
    setListOpen,
    setVisibility,
    isShown,
    ...core.actions,
    start,
  }), [
    client,
    subject,
    user,
    people,
    filters,
    outbox,
    pageThreads,
    listed,
    tally,
    opened,
    listOpen,
    visibility,
    shown,
    leaving,
    core,
    setFilters,
    setHoverId,
    setVisibility,
    isShown,
    start,
    currentViewVersion,
  ]);
}
