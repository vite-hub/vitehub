import { Chat } from "@ai-sdk/svelte"
import { untrack } from "svelte"

import { agentChatData, agentChatStatus, createAgentChatClient } from "./internal/chat-client.ts"
import { createAgentInvocationClient, createAgentInvocationsClient } from "./internal/invocation-client.ts"

import type { ChatStatus, UIMessage } from "ai"
import type { ViteHubAgentName } from "./agent-names.ts"
import type { AgentChatClientInstance, AgentChatInit, AgentChatReactiveInit, AgentClient } from "./internal/chat-client.ts"
import type {
  AgentInvocationPollInterval,
  AgentInvocationQuery,
  AgentInvocationRequester,
  AgentInvocationSnapshot,
  AgentInvocationsSnapshot,
} from "./internal/invocation-client.ts"
import type { AgentInvocationDetailResult } from "./invocation-response.ts"
import type { AgentInvocationListResult } from "./invocations.ts"
import type { AgentChatData } from "./messages.ts"

export type { AgentChatInit, AgentChatReactiveInit, AgentClient } from "./internal/chat-client.ts"
export type { AgentInvocationRequester, AgentInvocationRequestOptions } from "./internal/invocation-client.ts"
export type { AgentInvocationDetailResult } from "./invocation-response.ts"
export type { ViteHubAgentName } from "./agent-names.ts"

/** A value, or a function that reads it from `$state` or `$props`. */
export type MaybeGetter<Value> = Value | (() => Value)

/**
 * The chat of an Agent. Each property reads `$state`, so read it from the object (`chat.messages`): a destructured
 * value does not update.
 */
export interface AgentChatHelpers<UI_MESSAGE extends UIMessage> extends Pick<
  Chat<UI_MESSAGE>,
  | "addToolApprovalResponse"
  | "addToolOutput"
  | "clearError"
  | "experimental_removeQueuedMessage"
  | "experimental_sendQueuedMessageNow"
  | "regenerate"
  | "resumeStream"
  | "sendMessage"
  | "stop"
> {
  readonly data: AgentChatData
  readonly error: Error | undefined
  readonly experimental_queuedMessages: Chat<UI_MESSAGE>["experimental_queuedMessages"]
  readonly id: string
  readonly invocationId: string | undefined
  messages: UI_MESSAGE[]
  readonly status: ChatStatus
}

export interface UseAgentInvocationsOptions {
  baseURL?: MaybeGetter<string>
  immediate?: boolean
  onSuccess?: () => void
  pollInterval?: MaybeGetter<AgentInvocationPollInterval>
  query?: MaybeGetter<AgentInvocationQuery>
  request: AgentInvocationRequester
  requestSummaries?: AgentInvocationRequester
  watch?: boolean
}

/** Each property reads `$state`, so read it from the object: a destructured value does not update. */
export interface UseAgentInvocationsReturn extends AgentInvocationsSnapshot {
  loadMore: () => Promise<AgentInvocationListResult | undefined>
  refresh: () => Promise<AgentInvocationListResult | undefined>
  stop: () => void
}

export interface UseAgentInvocationOptions {
  baseURL?: MaybeGetter<string>
  immediate?: boolean
  onSuccess?: () => void
  pollInterval?: MaybeGetter<AgentInvocationPollInterval>
  request: AgentInvocationRequester
  watch?: boolean
}

/** Each property reads `$state`, so read it from the object: a destructured value does not update. */
export interface UseAgentInvocationReturn extends AgentInvocationSnapshot {
  refresh: () => Promise<AgentInvocationDetailResult | undefined>
  stop: () => void
}

function read<Value>(value: MaybeGetter<Value>): Value {
  // SAFETY: No option of these hooks has a function as its value, so a function is the getter.
  return typeof value === "function" ? (value as () => Value)() : value
}

/** The Agent named by its file in `server/agents`. A name that no Agent Definition has fails the type check. */
export function useAgent(name: ViteHubAgentName): { readonly name: ViteHubAgentName } {
  return { name }
}

/**
 * The chat of an Agent. Call it while a component is created: the chat stops with that component. Pass the options as a
 * function to follow `$state` and `$props`. A new `id` starts a new chat, and new `messages` replace the ones shown.
 */
export function useChat<UI_MESSAGE extends UIMessage = UIMessage>(
  agent: AgentClient,
  options?: AgentChatInit<UI_MESSAGE>,
): AgentChatHelpers<UI_MESSAGE>
export function useChat<UI_MESSAGE extends UIMessage = UIMessage>(
  agent: AgentClient,
  options: () => AgentChatReactiveInit<UI_MESSAGE>,
): AgentChatHelpers<UI_MESSAGE>
export function useChat<UI_MESSAGE extends UIMessage = UIMessage>(
  agent: AgentClient,
  options: AgentChatInit<UI_MESSAGE> | (() => AgentChatReactiveInit<UI_MESSAGE>) = {},
): AgentChatHelpers<UI_MESSAGE> {
  const initialOptions: AgentChatInit<UI_MESSAGE> = typeof options === "function" ? untrack(options) : options
  const client: AgentChatClientInstance<UI_MESSAGE> = createAgentChatClient(agent, initialOptions, () => untrack(() => chat))
  let state = $state.raw(client.getSnapshot())
  let chat: Chat<UI_MESSAGE> = $state.raw(new Chat(client.init(initialOptions)))
  client.subscribe(() => {
    state = client.getSnapshot()
  })
  if (typeof options === "function") {
    $effect(() => {
      const next = options()
      untrack(() => {
        if (client.update(next)) chat = new Chat(client.init(next))
      })
    })
  }
  $effect(() => untrack(client.mount))
  const data = $derived(agentChatData(state, chat.messages))

  return {
    addToolApprovalResponse: input => chat.addToolApprovalResponse(input),
    addToolOutput: input => chat.addToolOutput(input),
    clearError: () => chat.clearError(),
    get data() {
      return data
    },
    get error() {
      return chat.error
    },
    get experimental_queuedMessages() {
      return chat.experimental_queuedMessages
    },
    experimental_removeQueuedMessage: id => chat.experimental_removeQueuedMessage(id),
    experimental_sendQueuedMessageNow: id => chat.experimental_sendQueuedMessageNow(id),
    get id() {
      return chat.id
    },
    get invocationId() {
      return state.invocationId
    },
    get messages() {
      return chat.messages
    },
    set messages(messages) {
      chat.messages = messages
    },
    regenerate: input => chat.regenerate(input),
    resumeStream: input => chat.resumeStream(input),
    sendMessage: (...input) => chat.sendMessage(...input),
    get status() {
      return agentChatStatus(state, chat.status)
    },
    stop: client.stop,
  }
}

interface InvocationClient<Snapshot> {
  getSnapshot: () => Snapshot
  refresh: () => Promise<unknown>
  reschedule: () => void
  start: () => void
  subscribe: (listener: () => void) => () => void
  suspend: () => void
}

function useInvocationClient<Snapshot>(
  client: InvocationClient<Snapshot>,
  options: { pollInterval: () => unknown, source: () => unknown, watch: boolean },
): () => Snapshot {
  let snapshot = $state.raw(client.getSnapshot())
  client.subscribe(() => {
    snapshot = client.getSnapshot()
  })
  $effect(() => untrack(() => {
    client.start()
    return client.suspend
  }))
  if (options.watch) {
    let loadedSource = JSON.stringify(untrack(options.source))
    $effect(() => {
      const source = JSON.stringify(options.source())
      if (source === loadedSource) return
      loadedSource = source
      untrack(() => void client.refresh())
    })
  }
  $effect(() => {
    options.pollInterval()
    untrack(client.reschedule)
  })
  return () => snapshot
}

/** The Agent Invocations of the app. Call it while a component is created: the polling stops with that component. */
export function useAgentInvocations(options: UseAgentInvocationsOptions): UseAgentInvocationsReturn {
  const client = createAgentInvocationsClient(() => ({
    baseURL: read(options.baseURL),
    onSuccess: options.onSuccess,
    pollInterval: read(options.pollInterval),
    query: read(options.query),
    request: options.request,
    requestSummaries: options.requestSummaries,
  }), options.immediate !== false)
  const snapshot = useInvocationClient(client, {
    pollInterval: () => read(options.pollInterval),
    source: () => [read(options.baseURL), read(options.query)],
    watch: options.watch !== false,
  })
  return {
    get cursor() {
      return snapshot().cursor
    },
    get error() {
      return snapshot().error
    },
    get invocations() {
      return snapshot().invocations
    },
    get isLoading() {
      return snapshot().isLoading
    },
    get isLoadingMore() {
      return snapshot().isLoadingMore
    },
    get loadMoreError() {
      return snapshot().loadMoreError
    },
    get remainingStatuses() {
      return snapshot().remainingStatuses
    },
    loadMore: client.loadMore,
    refresh: client.refresh,
    stop: client.stop,
  }
}

/** One Agent Invocation with its observations. Call it while a component is created. */
export function useAgentInvocation(
  id: MaybeGetter<string | undefined>,
  options: UseAgentInvocationOptions,
): UseAgentInvocationReturn {
  const client = createAgentInvocationClient(() => ({
    baseURL: read(options.baseURL),
    id: read(id),
    onSuccess: options.onSuccess,
    pollInterval: read(options.pollInterval),
    request: options.request,
  }), options.immediate !== false)
  const snapshot = useInvocationClient(client, {
    pollInterval: () => read(options.pollInterval),
    source: () => [read(options.baseURL), read(id)],
    watch: options.watch !== false,
  })
  return {
    get error() {
      return snapshot().error
    },
    get invocation() {
      return snapshot().invocation
    },
    get isLoading() {
      return snapshot().isLoading
    },
    get observations() {
      return snapshot().observations
    },
    refresh: client.refresh,
    stop: client.stop,
  }
}
