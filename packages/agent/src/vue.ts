import { useChat as useAiChat } from "@ai-sdk/vue"
import { DefaultChatTransport, generateId } from "ai"
import { computed, onScopeDispose, shallowRef, toValue, watch } from "vue"

import { agentChatInvocationIdHeader, agentChatSubmissionIdHeader, defaultAgentChatRoute, resolveAgentRoutePath } from "./internal/routes.ts"
import { updateAgentChatStreamedParts } from "./internal/chat-data.ts"
import { createAgentChatData } from "./messages.ts"

import type { UseChatHelpers } from "@ai-sdk/vue"
import type { ChatInit, UIMessage } from "ai"
import type { ViteHubAgentName } from "./agent-names.ts"
import type { AgentChatData } from "./messages.ts"
import type { AgentChatStreamedPart } from "./internal/chat-data.ts"
import type { ConnectedPage } from "./page.ts"
import type { ComputedRef, MaybeRefOrGetter } from "vue"

declare const __VITEHUB_APP_BASE_URL__: string

export interface AgentClient {
  readonly name: string
}

export type AgentChatInit<UI_MESSAGE extends UIMessage = UIMessage> = ChatInit<UI_MESSAGE> & {
  api?: string
  /**
   * The page, from `connectPage(createAgent(), { join: connectRealtimeRoom })` in `vite-hub/agent/page`. The chat names it on each request and waits
   * until it joined its room, so an Agent with the `page()` Capability works this page. Read once, when the chat is
   * created. The page stays connected after the chat ends; call `page.close()` to leave. A custom `transport` must send
   * `page.headers` itself.
   */
  page?: ConnectedPage
  resume?: boolean
}

export type AgentChatReactiveInit<UI_MESSAGE extends UIMessage = UIMessage> = Omit<
  AgentChatInit<UI_MESSAGE>,
  "dataPartSchemas" | "generateId" | "messageMetadataSchema"
> & {
  dataPartSchemas?: never
  generateId?: never
  messageMetadataSchema?: never
}

export interface AgentChatHelpers<UI_MESSAGE extends UIMessage> extends UseChatHelpers<UI_MESSAGE> {
  readonly data: ComputedRef<AgentChatData>
  readonly invocationId: ComputedRef<string | undefined>
}

/** The Agent named by its file in `server/agents`. A name that no Agent Definition has fails the type check. */
export function useAgent(name: ViteHubAgentName): { readonly name: ViteHubAgentName } {
  return { name }
}

function agentChatRoute(name: string): string {
  const path = resolveAgentRoutePath(defaultAgentChatRoute, { agent: name })
  const baseURL = typeof __VITEHUB_APP_BASE_URL__ === "undefined" ? "/" : __VITEHUB_APP_BASE_URL__
  return baseURL === "/" ? path : `${baseURL.replace(/\/+$/, "")}${path}`
}

function isBrowserRuntime(): boolean {
  return "window" in globalThis
}

function createReplayTarget() {
  let resolve!: (value: string | undefined) => void
  const promise = new Promise<string | undefined>((done) => { resolve = done })
  return { promise, resolve, stopRequested: false }
}

export function useChat<UI_MESSAGE extends UIMessage = UIMessage>(
  agent: AgentClient,
  options?: AgentChatInit<UI_MESSAGE>,
): AgentChatHelpers<UI_MESSAGE>
export function useChat<UI_MESSAGE extends UIMessage = UIMessage>(
  agent: AgentClient,
  options: MaybeRefOrGetter<AgentChatReactiveInit<UI_MESSAGE>>,
): AgentChatHelpers<UI_MESSAGE>
export function useChat<UI_MESSAGE extends UIMessage = UIMessage>(
  agent: AgentClient,
  options: AgentChatInit<UI_MESSAGE> | MaybeRefOrGetter<AgentChatReactiveInit<UI_MESSAGE>> = {},
): AgentChatHelpers<UI_MESSAGE> {
  const initialOptions = toValue(options)
  const page = initialOptions.page
  const constructorOptions = shallowRef(initialOptions)
  const latestOptions = shallowRef(initialOptions)
  const streamedParts = shallowRef<AgentChatStreamedPart[]>([])
  const invocationId = shallowRef<string>()
  const reconnecting = shallowRef(false)
  const stopped = shallowRef(false)
  let resumableSubmissionId: string | undefined
  let pendingReplay: ReturnType<typeof createReplayTarget> | undefined
  let reconnectGeneration = 0
  let reconnectStatusGeneration = 0
  let chat!: UseChatHelpers<UI_MESSAGE>
  const defaultTransport = (generation: number, replay?: ReturnType<typeof createReplayTarget>) => {
    const route = latestOptions.value.api ?? agentChatRoute(agent.name)
    return new DefaultChatTransport<UI_MESSAGE>({
      api: route,
      ...(page ? { headers: page.headers } : {}),
      async fetch(input, init) {
        if (replay && init?.signal) {
          const signal = init.signal
          const controller = new AbortController()
          const abort = () => {
            if (!replay.stopRequested) controller.abort(signal.reason)
          }
          if (signal.aborted) abort()
          else signal.addEventListener("abort", abort, { once: true })
          init = { ...init, signal: controller.signal }
        }
        const response = await globalThis.fetch(input, init)
        const submissionId = response.headers.get(agentChatSubmissionIdHeader) || undefined
        replay?.resolve(submissionId)
        if (init?.method !== "GET" || generation === reconnectGeneration) {
          invocationId.value = response.headers.get(agentChatInvocationIdHeader) || invocationId.value
        }
        if (init?.method === "GET" && generation === reconnectGeneration) {
          resumableSubmissionId = submissionId
        }
        return response
      },
      prepareReconnectToStreamRequest({ credentials, headers, id }) {
        return {
          api: `${route}${route.includes("?") ? "&" : "?"}id=${encodeURIComponent(id)}`,
          credentials,
          headers,
        }
      },
    })
  }
  const transport = {
    async reconnectToStream(...args: Parameters<NonNullable<ChatInit<UI_MESSAGE>["transport"]>["reconnectToStream"]>) {
      const custom = latestOptions.value.transport
      const generation = ++reconnectGeneration
      if (custom) return await custom.reconnectToStream(...args)
      const replay = createReplayTarget()
      pendingReplay = replay
      try {
        const stream = await defaultTransport(generation, replay).reconnectToStream(...args)
        if (generation !== reconnectGeneration) {
          void stream?.cancel().catch(() => undefined)
          return null
        }
        if (stream && chat.messages.value.at(-1)?.role === "assistant") {
          chat.messages.value = chat.messages.value.slice(0, -1)
        }
        return stream
      } finally {
        replay.resolve(undefined)
        if (pendingReplay === replay) pendingReplay = undefined
      }
    },
    sendMessages: async (...args: Parameters<NonNullable<ChatInit<UI_MESSAGE>["transport"]>["sendMessages"]>) => {
      const generation = ++reconnectGeneration
      reconnectStatusGeneration++
      reconnecting.value = false
      stopped.value = false
      invocationId.value = undefined
      pendingReplay = undefined
      const custom = latestOptions.value.transport
      const submissionId = generateId()
      resumableSubmissionId = custom ? undefined : submissionId
      await page?.ready
      if (custom) return await custom.sendMessages(...args)
      const [request] = args
      const headers = new Headers(request.headers)
      headers.set(agentChatSubmissionIdHeader, submissionId)
      return await defaultTransport(generation).sendMessages({ ...request, headers })
    },
  }
  chat = useAiChat<UI_MESSAGE>(() => {
    const { api: _api, page: _page, onData: _onData, onError: _onError, onFinish: _onFinish, onToolCall: _onToolCall, resume: _resume, sendAutomaticallyWhen: _sendAutomaticallyWhen, transport: _transport, ...init } = constructorOptions.value
    return {
      ...init,
      onData(part) {
        streamedParts.value = updateAgentChatStreamedParts(streamedParts.value, part)
        latestOptions.value.onData?.(part)
      },
      onError: error => latestOptions.value.onError?.(error),
      onFinish: result => latestOptions.value.onFinish?.(result),
      onToolCall: result => latestOptions.value.onToolCall?.(result),
      sendAutomaticallyWhen: result => latestOptions.value.sendAutomaticallyWhen?.(result) ?? false,
      transport,
    }
  })
  watch(() => toValue(options), (next, previous) => {
    const prior = latestOptions.value
    latestOptions.value = next
    if (next.id !== previous.id) {
      reconnectGeneration++
      reconnectStatusGeneration++
      constructorOptions.value = next
      streamedParts.value = []
      invocationId.value = undefined
      resumableSubmissionId = undefined
      pendingReplay = undefined
      const shouldReconnect = Boolean(next.resume && isBrowserRuntime() && next.messages?.length)
      reconnecting.value = shouldReconnect
      if (shouldReconnect) queueMicrotask(reconnect)
      return
    }

    const nextMessages = next.messages
    if (nextMessages && nextMessages !== prior.messages) {
      const currentMessages = chat.messages.value
      const mirrored = nextMessages.length === currentMessages.length
        && nextMessages.every((message, index) => message === currentMessages[index])
      if (!mirrored) {
        chat.messages.value = nextMessages
        streamedParts.value = []
      }
    }
  })
  if (initialOptions.resume && isBrowserRuntime()) queueMicrotask(reconnect)
  onScopeDispose(() => {
    void detach()
  }, true)

  function detach(): Promise<void> {
    stopped.value = true
    reconnectGeneration++
    return chat.stop()
  }

  async function stop(): Promise<void> {
    const options = latestOptions.value
    if (!options.resume || options.transport || !isBrowserRuntime()) return await detach()
    const id = chat.id.value
    const route = options.api ?? agentChatRoute(agent.name)
    const replay = pendingReplay
    const activeSubmissionId = resumableSubmissionId
    if (replay) replay.stopRequested = true
    await detach()
    const submissionId = replay ? await replay.promise : activeSubmissionId
    if (!submissionId) return
    await fetch(`${route}${route.includes("?") ? "&" : "?"}id=${encodeURIComponent(id)}&submissionId=${encodeURIComponent(submissionId)}`, {
      credentials: "same-origin",
      method: "DELETE",
    }).then(() => undefined, () => undefined)
  }

  async function reconnect(): Promise<void> {
    if (stopped.value) return
    const reconnectGenerationAtStart = reconnectGeneration
    const messages = latestOptions.value.messages ?? chat.messages.value
    if (!messages.length || reconnectGenerationAtStart !== reconnectGeneration || stopped.value) return
    const generation = ++reconnectStatusGeneration
    reconnecting.value = true
    stopped.value = false
    try {
      await chat.resumeStream()
    } finally {
      if (generation === reconnectStatusGeneration) reconnecting.value = false
    }
  }

  return {
    ...chat,
    status: computed(() => stopped.value ? "ready" : reconnecting.value && chat.status.value === "ready" ? "submitted" : chat.status.value),
    stop,
    data: computed(() => createAgentChatData([
      ...chat.messages.value.flatMap(message => message.parts),
      ...streamedParts.value,
    ])),
    invocationId: computed(() => invocationId.value),
  }
}

export type { UseChatHelpers } from "@ai-sdk/vue"
export type { ViteHubAgentName } from "./agent-names.ts"
export { useAgentInvocation, useAgentInvocations } from "./invocations-vue.ts"
export type {
  AgentInvocationDetailResult,
  AgentInvocationRequester,
  AgentInvocationRequestOptions,
  UseAgentInvocationOptions,
  UseAgentInvocationReturn,
  UseAgentInvocationsOptions,
  UseAgentInvocationsReturn,
} from "./invocations-vue.ts"
