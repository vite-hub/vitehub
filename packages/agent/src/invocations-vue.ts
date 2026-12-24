import { onScopeDispose, shallowRef, toValue, watch } from "vue";

import type { TraceEventLogEntry } from "@vite-hub/runtime";
import type { MaybeRefOrGetter, ShallowRef } from "vue";
import type {
  AgentInvocationListResult,
  AgentInvocationRecordStatus,
  AgentInvocationSummary,
} from "./invocations.ts";
import type { AgentInvocationDetailResult } from "./invocation-response.ts";
import type {
  AgentInvocationPollInterval,
  AgentInvocationQuery,
  AgentInvocationRequester,
} from "./internal/invocation-client.ts";
import { createAgentInvocationClient, createAgentInvocationsClient } from "./internal/invocation-client.ts";

export type { AgentInvocationRequester, AgentInvocationRequestOptions } from "./internal/invocation-client.ts";

export interface UseAgentInvocationsOptions {
  baseURL?: MaybeRefOrGetter<string>;
  immediate?: boolean;
  onSuccess?: () => void;
  pollInterval?: MaybeRefOrGetter<AgentInvocationPollInterval>;
  query?: MaybeRefOrGetter<AgentInvocationQuery>;
  request: AgentInvocationRequester;
  requestSummaries?: AgentInvocationRequester;
  watch?: boolean;
}

export interface UseAgentInvocationsReturn {
  cursor: ShallowRef<string | undefined>;
  error: ShallowRef<unknown>;
  invocations: ShallowRef<readonly AgentInvocationSummary[]>;
  isLoading: ShallowRef<boolean>;
  isLoadingMore: ShallowRef<boolean>;
  loadMoreError: ShallowRef<unknown>;
  remainingStatuses: ShallowRef<readonly AgentInvocationRecordStatus[]>;
  loadMore: () => Promise<AgentInvocationListResult | undefined>;
  refresh: () => Promise<AgentInvocationListResult | undefined>;
  stop: () => void;
}

export type { AgentInvocationDetailResult } from "./invocation-response.ts";

export interface UseAgentInvocationOptions {
  baseURL?: MaybeRefOrGetter<string>;
  immediate?: boolean;
  onSuccess?: () => void;
  pollInterval?: MaybeRefOrGetter<AgentInvocationPollInterval>;
  request: AgentInvocationRequester;
  watch?: boolean;
}

export interface UseAgentInvocationReturn {
  error: ShallowRef<unknown>;
  invocation: ShallowRef<AgentInvocationSummary | null>;
  isLoading: ShallowRef<boolean>;
  observations: ShallowRef<readonly TraceEventLogEntry[]>;
  refresh: () => Promise<AgentInvocationDetailResult | undefined>;
  stop: () => void;
}

interface InvocationClient<Snapshot> {
  getSnapshot: () => Snapshot;
  refresh: () => Promise<unknown>;
  reschedule: () => void;
  set: (patch: Partial<Snapshot>) => void;
  start: () => void;
  stop: () => void;
  subscribe: (listener: () => void) => () => void;
}

function useInvocationClient<Snapshot extends object>(
  client: InvocationClient<Snapshot>,
  options: { pollInterval?: MaybeRefOrGetter<AgentInvocationPollInterval>, source: () => unknown, watch: boolean },
) {
  const snapshot = client.getSnapshot();
  // SAFETY: Each key of the snapshot gets a ref of that key's type in the loop below.
  const refs = {} as { [Key in keyof Snapshot]: ShallowRef<Snapshot[Key]> };
  // SAFETY: The keys are read from the snapshot itself.
  for (const key of Object.keys(snapshot) as (keyof Snapshot)[]) {
    const field = shallowRef(snapshot[key]);
    refs[key] = field;
    // SAFETY: `key` and `value` come from the same field of the snapshot.
    watch(field, value => client.set({ [key]: value } as Partial<Snapshot>), { flush: "sync" });
  }
  const unsubscribe = client.subscribe(() => {
    const next = client.getSnapshot();
    // SAFETY: `refs` has one ref per snapshot key.
    for (const key of Object.keys(refs) as (keyof Snapshot)[]) refs[key].value = next[key];
  });
  const stopSource = options.watch
    ? watch(options.source, () => {
        void client.refresh();
      }, { deep: true })
    : undefined;
  const stopPolling = options.pollInterval === undefined
    ? undefined
    : watch(() => toValue(options.pollInterval), () => client.reschedule());

  function stop() {
    stopSource?.();
    stopPolling?.();
    client.stop();
  }

  onScopeDispose(() => {
    stop();
    unsubscribe();
  }, true);
  client.start();

  return { refs, stop };
}

export function useAgentInvocations(
  options: UseAgentInvocationsOptions,
): UseAgentInvocationsReturn {
  const client = createAgentInvocationsClient(() => ({
    baseURL: toValue(options.baseURL),
    onSuccess: options.onSuccess,
    pollInterval: toValue(options.pollInterval),
    query: toValue(options.query),
    request: options.request,
    requestSummaries: options.requestSummaries,
  }), options.immediate !== false);
  const { refs, stop } = useInvocationClient(client, {
    pollInterval: options.pollInterval,
    source: () => [toValue(options.baseURL), toValue(options.query)],
    watch: options.watch !== false,
  });
  return { ...refs, loadMore: client.loadMore, refresh: client.refresh, stop };
}

export function useAgentInvocation(
  id: MaybeRefOrGetter<string | undefined>,
  options: UseAgentInvocationOptions,
): UseAgentInvocationReturn {
  const client = createAgentInvocationClient(() => ({
    baseURL: toValue(options.baseURL),
    id: toValue(id),
    onSuccess: options.onSuccess,
    pollInterval: toValue(options.pollInterval),
    request: options.request,
  }), options.immediate !== false);
  const { refs, stop } = useInvocationClient(client, {
    pollInterval: options.pollInterval,
    source: () => [toValue(options.baseURL), toValue(id)],
    watch: options.watch !== false,
  });
  return { ...refs, refresh: client.refresh, stop };
}
