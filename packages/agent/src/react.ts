import { Chat, useChat as useAiChat } from "@ai-sdk/react"
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"

import { agentChatData, agentChatStatus, createAgentChatClient } from "./internal/chat-client.ts"
import { createAgentInvocationClient, createAgentInvocationsClient } from "./internal/invocation-client.ts"

import type { UseChatHelpers } from "@ai-sdk/react"
import type { UIMessage } from "ai"
import type { ViteHubAgentName } from "./agent-names.ts"
import type { AgentChatClientInstance, AgentChatInit, AgentClient } from "./internal/chat-client.ts"
import type {
  AgentInvocationInputs,
  AgentInvocationSnapshot,
  AgentInvocationsInputs,
  AgentInvocationsSnapshot,
} from "./internal/invocation-client.ts"
import type { AgentInvocationDetailResult } from "./invocation-response.ts"
import type { AgentInvocationListResult } from "./invocations.ts"
import type { AgentChatData } from "./messages.ts"

export type { AgentChatInit, AgentClient } from "./internal/chat-client.ts"
export type { AgentInvocationRequester, AgentInvocationRequestOptions } from "./internal/invocation-client.ts"
export type { AgentInvocationDetailResult } from "./invocation-response.ts"
export type { UseChatHelpers } from "@ai-sdk/react"
export type { ViteHubAgentName } from "./agent-names.ts"

export type AgentChatHelpers<UI_MESSAGE extends UIMessage> = UseChatHelpers<UI_MESSAGE> & {
  readonly data: AgentChatData
  readonly invocationId: string | undefined
}

export interface UseAgentInvocationsOptions extends AgentInvocationsInputs {
  immediate?: boolean
  watch?: boolean
}

export interface UseAgentInvocationsReturn extends AgentInvocationsSnapshot {
  loadMore: () => Promise<AgentInvocationListResult | undefined>
  refresh: () => Promise<AgentInvocationListResult | undefined>
  stop: () => void
}

export interface UseAgentInvocationOptions extends Omit<AgentInvocationInputs, "id"> {
  immediate?: boolean
  watch?: boolean
}

export interface UseAgentInvocationReturn extends AgentInvocationSnapshot {
  refresh: () => Promise<AgentInvocationDetailResult | undefined>
  stop: () => void
}

/** The Agent named by its file in `server/agents`. A name that no Agent Definition has fails the type check. */
export function useAgent(name: ViteHubAgentName): { readonly name: ViteHubAgentName } {
  return { name }
}

interface AgentChatSession<UI_MESSAGE extends UIMessage> {
  chat: Chat<UI_MESSAGE>
  client: AgentChatClientInstance<UI_MESSAGE>
  id: string | undefined
  name: string
}

function createAgentChatSession<UI_MESSAGE extends UIMessage>(
  agent: AgentClient,
  options: AgentChatInit<UI_MESSAGE>,
): AgentChatSession<UI_MESSAGE> {
  let chat!: Chat<UI_MESSAGE>
  const client = createAgentChatClient(agent, options, () => chat)
  chat = new Chat(client.init(options))
  return { chat, client, id: options.id, name: agent.name }
}

/**
 * The chat of an Agent. A new `id` or another Agent starts a new chat with the `messages` of that render. `api`,
 * `transport` and the callbacks are read when they are used, so a new function on each render does not start a new chat.
 */
export function useChat<UI_MESSAGE extends UIMessage = UIMessage>(
  agent: AgentClient,
  options: AgentChatInit<UI_MESSAGE> = {},
): AgentChatHelpers<UI_MESSAGE> {
  const [mounted, setSession] = useState(() => createAgentChatSession(agent, options))
  let session = mounted
  if (session.id !== options.id || session.name !== agent.name) {
    session = createAgentChatSession(agent, options)
    setSession(session)
  }
  const { chat, client } = session
  client.setOptions(options)
  useEffect(() => client.mount(), [client])
  const state = useSyncExternalStore(client.subscribe, client.getSnapshot, client.getSnapshot)
  const helpers = useAiChat<UI_MESSAGE>({ chat })
  const data = useMemo(() => agentChatData(state, helpers.messages), [state, helpers.messages])

  return {
    ...helpers,
    status: agentChatStatus(state, helpers.status),
    stop: client.stop,
    data,
    invocationId: state.invocationId,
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

function useInvocationClient<Snapshot, Client extends InvocationClient<Snapshot>>(
  create: () => Client & InvocationClient<Snapshot>,
  options: { pollInterval: unknown, source: unknown, watch: boolean | undefined },
): [Client, Snapshot] {
  const [client] = useState(create)
  const snapshot = useSyncExternalStore(client.subscribe, client.getSnapshot, client.getSnapshot)
  const source = JSON.stringify(options.source)
  const loadedSource = useRef(source)
  useEffect(() => {
    let mounted = true
    queueMicrotask(() => {
      if (mounted) client.start()
    })
    return () => {
      mounted = false
      client.suspend()
    }
  }, [client])
  useEffect(() => {
    if (options.watch === false || loadedSource.current === source) return
    loadedSource.current = source
    void client.refresh()
  }, [client, options.watch, source])
  useEffect(() => client.reschedule(), [client, options.pollInterval])
  return [client, snapshot]
}

export function useAgentInvocations(options: UseAgentInvocationsOptions): UseAgentInvocationsReturn {
  const latest = useRef(options)
  latest.current = options
  const [client, snapshot] = useInvocationClient(
    () => createAgentInvocationsClient(() => latest.current, options.immediate !== false),
    { pollInterval: options.pollInterval, source: [options.baseURL, options.query], watch: options.watch },
  )
  return { ...snapshot, loadMore: client.loadMore, refresh: client.refresh, stop: client.stop }
}

export function useAgentInvocation(
  id: string | undefined,
  options: UseAgentInvocationOptions,
): UseAgentInvocationReturn {
  const latest = useRef({ ...options, id })
  latest.current = { ...options, id }
  const [client, snapshot] = useInvocationClient(
    () => createAgentInvocationClient(() => latest.current, options.immediate !== false),
    { pollInterval: options.pollInterval, source: [options.baseURL, id], watch: options.watch },
  )
  return { ...snapshot, refresh: client.refresh, stop: client.stop }
}
