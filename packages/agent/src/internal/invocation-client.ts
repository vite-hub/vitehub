import type { TraceEventLogEntry } from "@vite-hub/runtime";
import type {
  AgentInvocationListResult,
  AgentInvocationRecordStatus,
  AgentInvocationSummary,
} from "../invocations.ts";
import type { AgentInvocationDetailResult, InvocationResponseFailure } from "../invocation-response.ts";
import { invocationDiagnostics } from "../invocation-diagnostics.ts"
import { isInvocationStatus, parseInvocationDetailResponse, parseInvocationListResponse } from "../invocation-response.ts";

/**
 * The Agent Invocation list and detail clients that the Vue, React and Svelte entries wrap. They hold the state, the
 * requests, the polling timer and the abort signals, and import no framework. An entry reads `getSnapshot()` after each
 * `subscribe` call, passes one function that returns the current inputs, and tells the client when they change.
 */

export interface AgentInvocationRequestOptions {
  signal?: AbortSignal;
}

export type AgentInvocationRequester = (
  path: string,
  options: AgentInvocationRequestOptions,
) => Promise<unknown>;

type QueryValue = boolean | number | string | null | undefined;
export type AgentInvocationQuery = Record<string, QueryValue | readonly QueryValue[]> & { search?: string };
export type AgentInvocationPollInterval = false | number | undefined;

export interface AgentInvocationsSnapshot {
  readonly cursor: string | undefined;
  readonly error: unknown;
  readonly invocations: readonly AgentInvocationSummary[];
  readonly isLoading: boolean;
  readonly isLoadingMore: boolean;
  readonly loadMoreError: unknown;
  readonly remainingStatuses: readonly AgentInvocationRecordStatus[];
}

export interface AgentInvocationSnapshot {
  readonly error: unknown;
  readonly invocation: AgentInvocationSummary | null;
  readonly isLoading: boolean;
  readonly observations: readonly TraceEventLogEntry[];
}

interface InvocationInputs {
  baseURL?: string;
  onSuccess?: () => void;
  pollInterval?: AgentInvocationPollInterval;
  request: AgentInvocationRequester;
}

export interface AgentInvocationsInputs extends InvocationInputs {
  query?: AgentInvocationQuery;
  requestSummaries?: AgentInvocationRequester;
}

export interface AgentInvocationInputs extends InvocationInputs {
  id: string | undefined;
}

interface InvocationClient<Snapshot> {
  getSnapshot: () => Snapshot;
  subscribe: (listener: () => void) => () => void;
  start: () => void;
  suspend: () => void;
  reschedule: () => void;
  stop: () => void;
}

export interface AgentInvocationsClient extends InvocationClient<AgentInvocationsSnapshot> {
  loadMore: () => Promise<AgentInvocationListResult | undefined>;
  refresh: () => Promise<AgentInvocationListResult | undefined>;
  /** For the writable `cursor` ref of the Vue entry. */
  set: (patch: Partial<AgentInvocationsSnapshot>) => void;
}

export interface AgentInvocationClient extends InvocationClient<AgentInvocationSnapshot> {
  refresh: () => Promise<AgentInvocationDetailResult | undefined>;
  set: (patch: Partial<AgentInvocationSnapshot>) => void;
}

const defaultBaseURL = "/api/invocations";
const maximumPaginationRequestsPerLoad = 2;
const retainedReconciliationLimit = 20;

const invalidInvocationResponse: Record<InvocationResponseFailure, () => Error> = {
  "detail": () => invocationDiagnostics.AGENT_R0613({ message: "Invalid Agent Invocation detail response." }),
  "list": () => invocationDiagnostics.AGENT_R0610({ message: "Invalid Agent Invocation list response." }),
  "list-cursor": () => invocationDiagnostics.AGENT_R0611({ message: "Invalid Agent Invocation list cursor." }),
  "observation": () => invocationDiagnostics.AGENT_R0614({ message: "Invalid Agent Invocation observation." }),
  "observation-cursor": () => invocationDiagnostics.AGENT_R0616({ message: "Invalid Agent Invocation observation cursor." }),
  "observation-page": () => invocationDiagnostics.AGENT_R0615({ message: "Invalid Agent Invocation observation page." }),
  "remaining-statuses": () => invocationDiagnostics.AGENT_R0612({ message: "Invalid Agent Invocation remaining statuses." }),
  "summary": () => invocationDiagnostics.AGENT_R0609({ message: "Invalid Agent Invocation response." }),
};

function failInvocationResponse(failure: InvocationResponseFailure): Error {
  return invalidInvocationResponse[failure]();
}

function parseInvocationListResult(value: unknown): AgentInvocationListResult {
  return parseInvocationListResponse(value, failInvocationResponse);
}

function parseAgentInvocationDetailResult(
  value: unknown,
  previousInvocation?: AgentInvocationSummary,
): AgentInvocationDetailResult {
  return parseInvocationDetailResponse(value, failInvocationResponse, previousInvocation);
}

function isAbortError(error: unknown): boolean {
  return Boolean(
    error && typeof error === "object" && "name" in error && error.name === "AbortError",
  );
}

function appendQuery(
  path: string,
  query: Record<string, QueryValue | readonly QueryValue[]> | undefined,
): string {
  if (!query) return path;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    const values = Array.isArray(value) ? value : [value];
    for (const entry of values) {
      if (entry !== null && entry !== undefined) params.append(key, String(entry));
    }
  }
  const suffix = params.toString();
  if (!suffix) return path;
  return `${path}${path.includes("?") ? "&" : "?"}${suffix}`;
}

function detailPath(baseURL: string, id: string): string {
  return `${baseURL.replace(/\/+$/, "")}/${encodeURIComponent(id)}`;
}

function createState<Snapshot extends object>(initial: Snapshot) {
  let snapshot = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => snapshot,
    set(patch: Partial<Snapshot>) {
      // SAFETY: `patch` is a partial snapshot, so its own keys are snapshot keys.
      const keys = Object.keys(patch) as (keyof Snapshot)[];
      if (keys.every(key => Object.is(snapshot[key], patch[key]))) return;
      snapshot = { ...snapshot, ...patch };
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

interface InvocationResourceOptions<T> {
  apply: (value: T) => void;
  beforeLoad?: () => void;
  canPoll?: () => boolean;
  clear: () => void;
  immediate: boolean;
  load: (signal: AbortSignal) => Promise<T | undefined>;
  onSuccess: () => void;
  pollInterval: () => AgentInvocationPollInterval;
  setStatus: (status: { error?: unknown, isLoading?: boolean }) => void;
}

function createInvocationResource<T>(options: InvocationResourceOptions<T>) {
  let active: AbortController | undefined;
  let stopped = false;
  let suspended = true;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function clearTimer() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  }

  function schedule() {
    clearTimer();
    if (stopped || suspended || active) return;
    const interval = options.pollInterval();
    if (interval === false || interval === undefined || !Number.isFinite(interval) || interval <= 0)
      return;
    timer = setTimeout(() => {
      if (options.canPoll && !options.canPoll()) {
        schedule();
        return;
      }
      void refresh();
    }, interval);
  }

  async function refresh(): Promise<T | undefined> {
    if (stopped) return;
    options.beforeLoad?.();
    clearTimer();
    active?.abort();
    const controller = new AbortController();
    active = controller;
    options.setStatus({ isLoading: true });
    options.setStatus({ error: null });
    try {
      const result = await options.load(controller.signal);
      if (active !== controller) return;
      if (result === undefined) options.clear();
      else {
        options.apply(result);
        options.onSuccess();
      }
      return result;
    } catch (cause) {
      if (active !== controller || isAbortError(cause)) return;
      options.setStatus({ error: cause });
    } finally {
      if (active === controller) {
        active = undefined;
        options.setStatus({ isLoading: false });
        schedule();
      }
    }
  }

  function halt() {
    clearTimer();
    active?.abort();
    active = undefined;
    options.setStatus({ isLoading: false });
  }

  return {
    refresh,
    reschedule: schedule,
    start() {
      if (stopped || !suspended) return;
      suspended = false;
      if (options.immediate) void refresh();
      else schedule();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      halt();
    },
    suspend() {
      if (stopped || suspended) return;
      suspended = true;
      halt();
    },
  };
}

/** `immediate: false` loads only on `refresh()`. */
export function createAgentInvocationsClient(inputs: () => AgentInvocationsInputs, immediate = true): AgentInvocationsClient {
  type ReconciledInvocationListResult = AgentInvocationListResult & {
    departedIds?: ReadonlySet<string>
    pendingDepartureIds?: ReadonlySet<string>
    reconciledInvocations?: ReadonlyMap<string, AgentInvocationSummary>
  }
  const state = createState<AgentInvocationsSnapshot>({
    cursor: undefined,
    error: null,
    invocations: [],
    isLoading: false,
    isLoadingMore: false,
    loadMoreError: null,
    remainingStatuses: [],
  });
  const request: AgentInvocationRequester = (path, options) => inputs().request(path, options);
  const baseURL = () => inputs().baseURL ?? defaultBaseURL;
  let loadMoreController: AbortController | undefined;
  let firstPageCursor: string | undefined;
  let paginationCursor: string | undefined;
  let paginationRemainingStatuses: readonly AgentInvocationRecordStatus[] = [];
  let paginationStarted = false;
  let revision = 0;
  let reconciliationOffset = 0;
  let resetFirstPage = true;
  let pendingDepartureIds = new Set<string>();
  let sourceSignature: string | undefined;
  let stopped = false;

  function currentSourceSignature() {
    return JSON.stringify([baseURL(), inputs().query]);
  }

  function abortLoadMore() {
    loadMoreController?.abort();
    loadMoreController = undefined;
    state.set({ isLoadingMore: false });
  }

  const resource = createInvocationResource<ReconciledInvocationListResult>({
    apply(result) {
      if (resetFirstPage || state.get().invocations.length === 0) {
        firstPageCursor = result.cursor;
        paginationCursor = result.cursor;
        paginationRemainingStatuses = result.remainingStatuses ?? [];
        paginationStarted = false;
        resetFirstPage = false;
        state.set({ invocations: result.invocations, cursor: result.cursor, remainingStatuses: paginationRemainingStatuses });
        return;
      }
      const departedIds = result.departedIds ?? new Set<string>();
      const reconciledInvocations = result.reconciledInvocations ?? new Map<string, AgentInvocationSummary>();
      const firstPageIds = new Set(result.invocations.map(invocation => invocation.id));
      const retained = state.get().invocations
        .filter(invocation => !firstPageIds.has(invocation.id) && !departedIds.has(invocation.id))
        .map(invocation => reconciledInvocations.get(invocation.id) ?? invocation);
      pendingDepartureIds = new Set(result.pendingDepartureIds ?? pendingDepartureIds);
      if (result.cursor !== firstPageCursor) {
        firstPageCursor = result.cursor;
        paginationCursor = result.cursor;
        paginationRemainingStatuses = result.remainingStatuses ?? [];
        paginationStarted = false;
      }
      state.set({
        invocations: [...result.invocations, ...retained],
        cursor: paginationStarted ? paginationCursor : result.cursor,
        remainingStatuses: paginationStarted ? paginationRemainingStatuses : result.remainingStatuses ?? [],
      });
    },
    clear() {
      state.set({ invocations: [], cursor: undefined, remainingStatuses: [] });
      pendingDepartureIds = new Set();
    },
    beforeLoad() {
      const nextSignature = currentSourceSignature();
      resetFirstPage = sourceSignature !== nextSignature;
      sourceSignature = nextSignature;
      if (resetFirstPage) {
        firstPageCursor = undefined;
        paginationCursor = undefined;
        paginationRemainingStatuses = [];
        paginationStarted = false;
        reconciliationOffset = 0;
        state.set({ invocations: [], cursor: undefined, loadMoreError: null });
      }
      revision++;
      if (loadMoreController && !resetFirstPage) {
        state.set({ loadMoreError: invocationDiagnostics.AGENT_R0617({ message: "Loading older Agent Invocations was interrupted." }) });
      }
      abortLoadMore();
    },
    canPoll: () => !state.get().isLoadingMore,
    immediate,
    load: async (signal) => {
      const { query, requestSummaries } = inputs();
      const result = parseInvocationListResult(
        await request(appendQuery(baseURL(), query), { signal }),
      );
      const returnedIds = new Set(result.invocations.map(invocation => invocation.id));
      const requestedStatuses = Array.isArray(query?.status) ? query.status : [query?.status];
      const statuses = new Set(requestedStatuses.filter(isInvocationStatus));
      const search = query?.search?.trim().toLowerCase();
      const triggeredBy = typeof query?.triggeredBy === "string" ? query.triggeredBy.trim() : undefined;
      const agent = typeof query?.agent === "string" ? query.agent.trim() : undefined;
      const matchesScope = (invocation: AgentInvocationSummary) => (!agent || invocation.agentName === agent)
        && (!triggeredBy
          || (typeof invocation.annotations?.triggeredBy === "string"
            && invocation.annotations.triggeredBy.trim() === triggeredBy));
      const retainedIds = resetFirstPage
        ? []
        : state.get().invocations
            .filter(invocation => !returnedIds.has(invocation.id))
            .map(invocation => invocation.id);
      if (requestSummaries && statuses.size === 0 && !search && retainedIds.length > 0) {
        const reconciliationCount = Math.min(retainedIds.length, retainedReconciliationLimit);
        const selectedRetainedIds = Array.from({ length: reconciliationCount }, (_, index) =>
          retainedIds[(reconciliationOffset + index) % retainedIds.length],
        ).filter((id): id is string => id !== undefined);
        reconciliationOffset = (reconciliationOffset + reconciliationCount) % retainedIds.length;
        const summary = parseInvocationListResult(await requestSummaries(
          appendQuery(baseURL(), { id: selectedRetainedIds }),
          { signal },
        ));
        const refreshed = new Map(summary.invocations.map(invocation => [invocation.id, invocation]));
        const departedIds = new Set<string>();
        const reconciledInvocations = new Map<string, AgentInvocationSummary>();
        for (const id of selectedRetainedIds) {
          const summary = refreshed.get(id);
          if (summary && matchesScope(summary)) reconciledInvocations.set(id, summary);
          else departedIds.add(id);
        }
        return { ...result, departedIds, reconciledInvocations };
      }
      if (resetFirstPage || (statuses.size === 0 && !search && !triggeredBy && !agent)) return result;
      const nextPendingDepartureIds = new Set(pendingDepartureIds);
      for (const id of returnedIds) nextPendingDepartureIds.delete(id);
      const reconciliationCount = Math.min(retainedIds.length, retainedReconciliationLimit);
      const selectedRetainedIds = Array.from({ length: reconciliationCount }, (_, index) =>
        retainedIds[(reconciliationOffset + index) % retainedIds.length],
      ).filter((id): id is string => id !== undefined);
      reconciliationOffset = retainedIds.length === 0
        ? 0
        : (reconciliationOffset + reconciliationCount) % retainedIds.length;
      const displaced = [...new Set([
        ...selectedRetainedIds,
        ...nextPendingDepartureIds,
      ])].slice(0, retainedReconciliationLimit);
      const reconciled = await Promise.allSettled(displaced.map(id =>
        request(detailPath(baseURL(), id), { signal }).then(parseAgentInvocationDetailResult),
      ));
      const departedIds = new Set<string>();
      const reconciledInvocations = new Map<string, AgentInvocationSummary>();
      nextPendingDepartureIds.clear();
      for (const [index, outcome] of reconciled.entries()) {
        const id = displaced[index];
        if (!id) continue;
        if (outcome.status === "rejected") {
          nextPendingDepartureIds.add(id);
          continue;
        }
        // SAFETY: The detail parser has validated the invocation summary fields; observations are the only detail-only field removed here.
        const { observations: _observations, ...searchableInvocation } = outcome.value.invocation as AgentInvocationSummary & { observations?: unknown };
        if (
          !matchesScope(searchableInvocation)
          || (statuses.size > 0 && !statuses.has(outcome.value.invocation.status))
          || (search && !JSON.stringify(searchableInvocation).toLowerCase().includes(search))
        ) departedIds.add(id);
        else reconciledInvocations.set(id, searchableInvocation);
      }
      return { ...result, departedIds, pendingDepartureIds: nextPendingDepartureIds, reconciledInvocations };
    },
    onSuccess: () => inputs().onSuccess?.(),
    pollInterval: () => inputs().pollInterval,
    setStatus: state.set,
  });

  async function loadMore(): Promise<AgentInvocationListResult | undefined> {
    if (stopped || state.get().isLoading) return;
    let nextCursor = paginationCursor;
    if (!nextCursor) return;
    loadMoreController?.abort();
    const controller = new AbortController();
    const currentRevision = revision;
    loadMoreController = controller;
    state.set({ isLoadingMore: true });
    state.set({ error: null });
    try {
      const query = inputs().query;
      const visited = new Set<string>();
      while (nextCursor && !visited.has(nextCursor)) {
        visited.add(nextCursor);
        const result = parseInvocationListResult(
          await request(
            appendQuery(baseURL(), { ...query, cursor: nextCursor }),
            { signal: controller.signal },
          ),
        );
        if (loadMoreController !== controller || revision !== currentRevision) return;
        const updates = new Map(result.invocations.map(invocation => [invocation.id, invocation]));
        const current = state.get().invocations;
        const retainedIds = new Set(current.map(invocation => invocation.id));
        const additions = [...updates.values()].filter(invocation => !retainedIds.has(invocation.id));
        paginationStarted = true;
        paginationCursor = result.cursor;
        paginationRemainingStatuses = result.remainingStatuses ?? [];
        state.set({
          ...(updates.size > 0
            ? { invocations: [...current.map(invocation => updates.get(invocation.id) ?? invocation), ...additions] }
            : {}),
          cursor: paginationCursor,
          remainingStatuses: paginationRemainingStatuses,
          loadMoreError: null,
        });
        if (result.cursor && visited.has(result.cursor)) {
          throw invocationDiagnostics.AGENT_INVOCATION_CURSOR_REPEATED();
        }
        if (additions.length > 0 || !result.cursor || visited.size >= maximumPaginationRequestsPerLoad) return result;
        nextCursor = result.cursor;
      }
    } catch (cause) {
      if (loadMoreController !== controller || isAbortError(cause)) return;
      state.set({ loadMoreError: cause });
    } finally {
      if (loadMoreController === controller) {
        loadMoreController = undefined;
        state.set({ isLoadingMore: false });
      }
    }
  }

  return {
    getSnapshot: state.get,
    loadMore,
    refresh: resource.refresh,
    reschedule: resource.reschedule,
    set: state.set,
    start: resource.start,
    stop() {
      if (stopped) return;
      stopped = true;
      revision++;
      abortLoadMore();
      resource.stop();
    },
    subscribe: state.subscribe,
    suspend() {
      revision++;
      abortLoadMore();
      resource.suspend();
    },
  };
}

/** `immediate: false` loads only on `refresh()`. */
export function createAgentInvocationClient(inputs: () => AgentInvocationInputs, immediate = true): AgentInvocationClient {
  const state = createState<AgentInvocationSnapshot>({
    error: null,
    invocation: null,
    isLoading: false,
    observations: [],
  });
  let loadedSource: string | undefined;
  let loadedObservationCursor: string | undefined;
  let loadedSummaryCursor: string | undefined;
  let requestedSource: string | undefined;

  const resource = createInvocationResource<AgentInvocationDetailResult>({
    apply(result) {
      const current = state.get();
      const append = result.appendObservations
        && loadedSource === requestedSource
        && current.invocation?.id === result.invocation.id;
      state.set({
        invocation: result.invocation,
        ...(!append || result.observations.length > 0
          ? { observations: append ? [...current.observations, ...result.observations] : result.observations }
          : {}),
      });
      loadedSource = requestedSource;
      loadedObservationCursor = result.observationCursor;
      loadedSummaryCursor = result.summaryCursor;
    },
    clear() {
      state.set({ invocation: null, observations: [] });
      loadedSource = undefined;
      loadedObservationCursor = undefined;
      loadedSummaryCursor = undefined;
      requestedSource = undefined;
    },
    immediate,
    load(signal) {
      const { baseURL: resolvedBaseURL = defaultBaseURL, id: resolvedId, request } = inputs();
      if (resolvedId === undefined) return Promise.resolve(undefined);
      const source = JSON.stringify([resolvedBaseURL, resolvedId]);
      requestedSource = source;
      const current = state.get();
      const canRequestDelta = loadedSource === source && loadedObservationCursor !== undefined;
      const cachedInvocation = canRequestDelta && loadedSummaryCursor !== undefined && current.invocation !== null
        ? current.invocation
        : undefined;
      const path = appendQuery(detailPath(resolvedBaseURL, resolvedId), {
        observationCount: canRequestDelta ? current.observations.length : undefined,
        observationCursor: canRequestDelta ? loadedObservationCursor : undefined,
        summaryCursor: cachedInvocation ? loadedSummaryCursor : undefined,
      });
      return request(path, { signal }).then(
        value => parseAgentInvocationDetailResult(value, cachedInvocation),
      );
    },
    onSuccess: () => inputs().onSuccess?.(),
    pollInterval: () => inputs().pollInterval,
    setStatus: state.set,
  });

  return {
    getSnapshot: state.get,
    refresh: resource.refresh,
    reschedule: resource.reschedule,
    set: state.set,
    start: resource.start,
    stop: resource.stop,
    subscribe: state.subscribe,
    suspend: resource.suspend,
  };
}
