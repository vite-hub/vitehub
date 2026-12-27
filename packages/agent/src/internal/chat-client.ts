/**
 * The Agent chat client that the Vue, React and Svelte entries wrap. It owns what the AI SDK chat does not: the Agent
 * route, the submission and Invocation headers, the replay of a stream after a reload, and the server stop. It imports
 * no framework. An entry builds its AI SDK chat from `init()`, hands that chat to `chat()`, and reads `getSnapshot()`
 * after each `subscribe` call.
 */
import { DefaultChatTransport, generateId } from "ai"

import { agentChatInvocationIdHeader, agentChatSubmissionIdHeader, defaultAgentChatRoute, resolveAgentRoutePath } from "./routes.ts"
import { updateAgentChatStreamedParts } from "./chat-data.ts"
import { createAgentChatData } from "../messages.ts"

import type { ChatInit, ChatStatus, UIMessage } from "ai"
import type { AgentChatData } from "../messages.ts"
import type { AgentChatStreamedPart } from "./chat-data.ts"
import type { ConnectedPage } from "../page.ts"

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

/** The part of an AI SDK chat that the client drives. An `AbstractChat` has this shape. */
export interface AgentChatHandle<UI_MESSAGE extends UIMessage> {
  readonly id: string
  messages: UI_MESSAGE[]
  resumeStream: () => Promise<void>
  readonly status: ChatStatus
  stop: () => Promise<void>
}

export interface AgentChatSnapshot {
  readonly invocationId: string | undefined
  readonly reconnecting: boolean
  readonly stopped: boolean
  readonly streamedParts: AgentChatStreamedPart[]
}

export interface AgentChatClientInstance<UI_MESSAGE extends UIMessage> {
  getSnapshot: () => AgentChatSnapshot
  /** The options for a new AI SDK chat. Its callbacks and transport read the latest options. */
  init: (options: AgentChatInit<UI_MESSAGE>) => ChatInit<UI_MESSAGE>
  /**
   * Reconnects to a running stream when `resume` is set, in a browser. The returned function stops the stream. A second
   * `mount()` before the next microtask replaces the first, so a framework that mounts twice reconnects once.
   */
  mount: () => () => void
  /** Stores the options that the callbacks, the route and the transport read. */
  setOptions: (next: AgentChatInit<UI_MESSAGE>) => void
  /** Stops the stream here and, for a resumable chat, the run on the server. */
  stop: () => Promise<void>
  subscribe: (listener: () => void) => () => void
  /**
   * `setOptions()` for an entry with reactive options. It also puts new `messages` into the chat. When the id changed,
   * it stops the stream of the chat, clears the state of that chat, and returns `true`: the entry must then build a new
   * chat from `init()`.
   */
  update: (next: AgentChatInit<UI_MESSAGE>) => boolean
}

/** What the chat shows: `ready` after a stop, `submitted` while it reconnects. */
export function agentChatStatus(snapshot: AgentChatSnapshot, status: ChatStatus): ChatStatus {
  return snapshot.stopped ? "ready" : snapshot.reconnecting && status === "ready" ? "submitted" : status
}

/** The Agent chat data of `messages` and of the parts that are streaming now. */
export function agentChatData(snapshot: AgentChatSnapshot, messages: readonly UIMessage[]): AgentChatData {
  return createAgentChatData([
    ...messages.flatMap(message => message.parts),
    ...snapshot.streamedParts,
  ])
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

export function createAgentChatClient<UI_MESSAGE extends UIMessage>(
  agent: AgentClient,
  initialOptions: AgentChatInit<UI_MESSAGE>,
  chat: () => AgentChatHandle<UI_MESSAGE>,
): AgentChatClientInstance<UI_MESSAGE> {
  const page = initialOptions.page
  const listeners = new Set<() => void>()
  let latestOptions = initialOptions
  let snapshot: AgentChatSnapshot = { invocationId: undefined, reconnecting: false, stopped: false, streamedParts: [] }
  let resumableSubmissionId: string | undefined
  let pendingReplay: ReturnType<typeof createReplayTarget> | undefined
  let reconnectGeneration = 0
  let reconnectStatusGeneration = 0
  let mounts = 0

  function set(patch: Partial<AgentChatSnapshot>) {
    // SAFETY: `patch` is a partial snapshot, so its own keys are snapshot keys.
    const keys = Object.keys(patch) as (keyof AgentChatSnapshot)[]
    if (keys.every(key => snapshot[key] === patch[key])) return
    snapshot = { ...snapshot, ...patch }
    for (const listener of [...listeners]) listener()
  }

  const defaultTransport = (generation: number, replay?: ReturnType<typeof createReplayTarget>) => {
    const route = latestOptions.api ?? agentChatRoute(agent.name)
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
          set({ invocationId: response.headers.get(agentChatInvocationIdHeader) || snapshot.invocationId })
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
      const custom = latestOptions.transport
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
        const current = chat()
        if (stream && current.messages.at(-1)?.role === "assistant") {
          current.messages = current.messages.slice(0, -1)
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
      set({ reconnecting: false, stopped: false, invocationId: undefined })
      pendingReplay = undefined
      const custom = latestOptions.transport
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

  function detach(): Promise<void> {
    set({ stopped: true })
    reconnectGeneration++
    return chat().stop()
  }

  async function reconnect(): Promise<void> {
    if (snapshot.stopped) return
    const reconnectGenerationAtStart = reconnectGeneration
    const messages = latestOptions.messages ?? chat().messages
    if (!messages.length || reconnectGenerationAtStart !== reconnectGeneration || snapshot.stopped) return
    const generation = ++reconnectStatusGeneration
    set({ reconnecting: true, stopped: false })
    try {
      await chat().resumeStream()
    } finally {
      if (generation === reconnectStatusGeneration) set({ reconnecting: false })
    }
  }

  return {
    getSnapshot: () => snapshot,
    init(options) {
      const { api: _api, page: _page, onData: _onData, onError: _onError, onFinish: _onFinish, onToolCall: _onToolCall, resume: _resume, sendAutomaticallyWhen: _sendAutomaticallyWhen, transport: _transport, ...init } = options
      return {
        ...init,
        onData(part) {
          set({ streamedParts: updateAgentChatStreamedParts(snapshot.streamedParts, part) })
          latestOptions.onData?.(part)
        },
        onError: error => latestOptions.onError?.(error),
        onFinish: result => latestOptions.onFinish?.(result),
        onToolCall: result => latestOptions.onToolCall?.(result),
        sendAutomaticallyWhen: result => latestOptions.sendAutomaticallyWhen?.(result) ?? false,
        transport,
      }
    },
    mount() {
      const mount = ++mounts
      set({ stopped: false })
      if (latestOptions.resume && isBrowserRuntime()) {
        queueMicrotask(() => {
          if (mount === mounts) void reconnect()
        })
      }
      return () => {
        mounts++
        void detach()
      }
    },
    setOptions(next) {
      latestOptions = next
    },
    update(next) {
      const prior = latestOptions
      latestOptions = next
      if (next.id !== prior.id) {
        reconnectGeneration++
        reconnectStatusGeneration++
        resumableSubmissionId = undefined
        pendingReplay = undefined
        void chat().stop()
        const shouldReconnect = Boolean(next.resume && isBrowserRuntime() && next.messages?.length)
        set({ streamedParts: [], invocationId: undefined, reconnecting: shouldReconnect, stopped: false })
        if (shouldReconnect) queueMicrotask(reconnect)
        return true
      }

      const nextMessages = next.messages
      if (nextMessages && nextMessages !== prior.messages) {
        const current = chat()
        const currentMessages = current.messages
        const mirrored = nextMessages.length === currentMessages.length
          && nextMessages.every((message, index) => message === currentMessages[index])
        if (!mirrored) {
          current.messages = nextMessages
          set({ streamedParts: [] })
        }
      }
      return false
    },
    async stop() {
      const options = latestOptions
      if (!options.resume || options.transport || !isBrowserRuntime()) return await detach()
      const id = chat().id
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
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}
