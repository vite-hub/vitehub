/*
 * Chat state: the chat options of an Agent, its webhook registrations, and the Chat State of a Channel.
 *
 * This module owns:
 * - the capabilities and chat options of an Agent and of one Channel, with the trigger history defaults of its Driver.
 * - the webhook registration that a request, a webhook ID, a Channel ID, or a provider selects.
 * - the adapter name and the origin of a registration.
 * - the Chat State of a Channel: the configured State, else one in-memory State for each Agent in this process.
 *
 * Callers rely on these invariants:
 * - A Chat State that ViteHub scopes keeps the keys of each Agent and Channel apart. Its `disconnect` does nothing,
 *   because the backing State is shared.
 * - A resolver that owns its scope gets its State unscoped, and `titleKeyPrefix` is then the Channel prefix.
 * - The in-memory State is not durable. It lives only in this process.
 * - Registrations that share one adapter webhook select the first match. The event is selected after the signature
 *   check.
 *
 * This module does not verify webhook signatures, post messages, or read the webhook queue.
 */
import { isDurableAgentState, requireAtomicAgentStateLock, type AgentStateCacheMutation, type AtomicAgentStateLockAdapter } from "../internal/state-lock.ts"
import { channelDriverAgents } from "../internal/channel-driver.ts"
import { getChatCapabilityOptions } from "../chat-trigger.ts"
import { withDriverTriggerHistoryDefaults } from "../chat-message-input.ts"
import { normalizeCapabilities } from "../capability-runtime.ts"
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import { requireAtomicAgentStateQueue } from "../internal/state-queue.ts"
import { channelWebhookEventTarget } from "../internal/channel-webhook-events.ts"
import { resolveAgentWebhookRegistrations, type AgentWebhookTriggerMatch } from "../trigger-runtime.ts"
import { agentWebhookRegistrations, normalizeWebhookPath, routeAgentIdentity, webhookRegistrationPaths } from "./route-runtime.ts"
import type { AgentWebhookRegistrationMatch, ViteAgentRouteRuntimeConfig, ViteAgentRouteRuntimeContext, AgentChannelWebhookRouteOptions } from "./route-runtime.ts"
import type { AgentChatStateResolver, AgentCapabilityDefinition, AgentChatOptions, AgentDefinition, AgentInput, AgentWebhookRegistrationDefinition } from "../types.ts"
import type { Adapter, Lock, QueueEntry, StateAdapter } from "chat"
import { agentDiagnostics } from "../agent-diagnostics.ts"
import { chatStateAgentPrefix, chatStateChannelPrefix, chatStateScopedKey } from "../internal/chat-state-scope.ts"
import { resolveMaybe, randomToken, isExpired } from "./route-support.ts"

type AgentDefinitionWithCapabilities = {
  __vitehubWorkspaceAgentOptions?: {
    capabilities?: AgentCapabilityDefinition[]
  }
  capabilities?: AgentCapabilityDefinition[]
  chat?: AgentChatOptions
}

export function getAgentCapabilities(agent: unknown, channelId?: string): AgentCapabilityDefinition[] {
  if (!isRuntimeRecord(agent)) return []
  // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
  const definition = agent as AgentDefinitionWithCapabilities & Pick<AgentDefinition, "channels">
  const capabilities = definition.capabilities || definition.__vitehubWorkspaceAgentOptions?.capabilities
  const channelCapabilities = channelId ? definition.channels?.[channelId]?.capabilities : undefined
  return normalizeCapabilities([...(Array.isArray(capabilities) ? capabilities : []), ...(channelCapabilities || [])])
}

const baseAgentDriverKind = Symbol.for("vitehub.baseAgentDriverKind")

export function getAgentChatOptions(agent: unknown): AgentChatOptions | undefined {
  if (!isRuntimeRecord(agent)) return undefined
  // SAFETY: Agent definitions passed to the chat route may expose a normalized chat field alongside capabilities.
  const definition = agent as AgentDefinitionWithCapabilities
  return getChatCapabilityOptions(getAgentCapabilities(agent)) || definition.chat
}

export function getChannelDriverKind(agent: unknown, channelId: string | undefined): unknown {
  if (!isRuntimeRecord(agent)) return undefined
  const channel = channelId && isRuntimeRecord(agent.channels) ? agent.channels[channelId] : undefined
  const channelAgent = isRuntimeRecord(channel) && channel.driver ? channelDriverAgents(agent).find(found => found.channel === channelId)?.agent : undefined
  return Reflect.get(channelAgent ?? agent, baseAgentDriverKind)
}

export function getChannelChatOptions(agent: unknown, channelId: string | undefined, options: AgentChatOptions | undefined): AgentChatOptions | undefined {
  const driverKind = getChannelDriverKind(agent, channelId)
  const channel = channelId && isRuntimeRecord(agent) && isRuntimeRecord(agent.channels) ? agent.channels[channelId] : undefined
  if (!isRuntimeRecord(channel)) return withDriverTriggerHistoryDefaults(options, driverKind)
  const merged = isRuntimeRecord(channel.messages) ? { ...options, ...channel.messages } : options
  return withDriverTriggerHistoryDefaults(
    channel.transcripts === undefined ? merged : { ...merged, transcripts: channel.transcripts as AgentChatOptions["transcripts"] },
    driverKind,
  )
}

function webhookRegistrationNormalizedPathMatches(normalizedPath: string, registration: AgentWebhookRegistrationDefinition): boolean {
  return webhookRegistrationPaths(registration).includes(normalizedPath)
}

export function webhookRegistrationPathMatches(request: Request, registration: AgentWebhookRegistrationDefinition): boolean {
  return webhookRegistrationNormalizedPathMatches(normalizeWebhookPath(new URL(request.url).pathname), registration)
}

function selectWebhookRegistrationMatch<
  TMatch extends {
    registration: AgentWebhookRegistrationDefinition<ViteAgentRouteRuntimeConfig>
    trigger: { definition: unknown }
  },
>(
  registrations: readonly TMatch[],
  request: Request,
  webhook?: string,
): TMatch | undefined {
  if (!registrations.length) return undefined
  const select = (matches: readonly TMatch[]) => {
    if (matches.length === 1) return matches[0]
    const first = matches[0]
    if (!first) return undefined
    const target = isRuntimeRecord(first.trigger.definition) ? channelWebhookEventTarget(first.trigger.definition) : undefined
    if (!target || !matches.every(match => match.registration.channelId === first.registration.channelId
      && (isRuntimeRecord(match.trigger.definition) ? channelWebhookEventTarget(match.trigger.definition)?.webhook : undefined) === target.webhook)) return undefined
    return first
  }
  const requestPath = normalizeWebhookPath(new URL(request.url).pathname)
  const pathMatches = registrations.filter(match => webhookRegistrationNormalizedPathMatches(requestPath, match.registration))
  if (pathMatches.length) return select(pathMatches)
  if (webhook === "") return select(registrations)
  if (!webhook) return undefined
  const directMatches = registrations.filter(
    ({ registration }) => registration.id === webhook || (registration.channelId === webhook && registration.id === registration.channelId),
  )
  if (directMatches.length) return select(directMatches)
  const providerMatches = registrations.filter(({ registration }) => registration.provider === webhook)
  return select(providerMatches)
}

export function findAgentWebhookRegistrationMatch(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  request: Request,
  webhook?: string,
): AgentWebhookTriggerMatch<ViteAgentRouteRuntimeConfig> | undefined {
  const registrations = resolveAgentWebhookRegistrations(agent)
  return selectWebhookRegistrationMatch(registrations, request, webhook)
}

export async function findAgentWebhookRegistration(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  context: ViteAgentRouteRuntimeContext,
  request: Request,
  webhook?: string,
): Promise<AgentWebhookRegistrationMatch | undefined> {
  const registrations = await agentWebhookRegistrations(agent, context)
  return selectWebhookRegistrationMatch(registrations, request, webhook)
}

export function resolveChatAdapterName(adapters: Record<string, Adapter>, registration: AgentWebhookRegistrationDefinition): string | undefined {
  if (registration.adapter && adapters[registration.adapter]) return registration.adapter
  if (registration.channelId && adapters[registration.channelId]) return registration.channelId
  if (adapters[registration.provider]) return registration.provider
  if (registration.id && adapters[registration.id]) return registration.id
  return undefined
}

export function chatRegistrationOrigin(registration: AgentWebhookRegistrationDefinition): string {
  return registration.channelId || registration.provider
}

interface ChatStateList {
  nextExpiry: number
  items: Array<{ expiresAt: number; value: unknown }>
}

class ViteHubInMemoryChatStateAdapter implements StateAdapter {
  readonly durable = false
  private cache = new Map<string, { expiresAt?: number; value: unknown }>()
  private connected = false
  private lists = new Map<string, ChatStateList>()
  private locks = new Map<string, Lock>()
  private queues = new Map<string, QueueEntry[]>()
  private subscriptions = new Set<string>()

  async mutateWithLock(lock: Lock, mutations: readonly AgentStateCacheMutation[]): Promise<boolean> {
    this.ensureConnected()
    const held = this.locks.get(lock.threadId)
    if (!held || held.token !== lock.token || isExpired(held.expiresAt)) return false
    for (const mutation of mutations) {
      if (mutation.type === "delete") this.cache.delete(mutation.key)
      else this.cache.set(mutation.key, { value: mutation.value, expiresAt: mutation.ttlMs ? Date.now() + mutation.ttlMs : undefined })
    }
    return true
  }

  async acquireLock(threadId: string, ttlMs: number): Promise<Lock | null> {
    this.ensureConnected()
    const existing = this.locks.get(threadId)
    if (existing && !isExpired(existing.expiresAt)) return null
    const lock = { expiresAt: Date.now() + ttlMs, threadId, token: randomToken() }
    this.locks.set(threadId, lock)
    return lock
  }

  private liveList(key: string) {
    const list: ChatStateList = this.lists.get(key) ?? { nextExpiry: Infinity, items: [] }
    if (isExpired(list.nextExpiry)) {
      list.nextExpiry = Infinity
      list.items = list.items.filter(item => {
        if (isExpired(item.expiresAt)) return false
        list.nextExpiry = Math.min(list.nextExpiry, item.expiresAt)
        return true
      })
    }
    return list
  }

  async appendToList(key: string, value: unknown, options?: { maxLength?: number; ttlMs?: number }): Promise<void> {
    this.ensureConnected()
    const expiresAt = options?.ttlMs ? Date.now() + options.ttlMs : Infinity
    const list = this.liveList(key)
    list.items.push({ expiresAt, value })
    list.nextExpiry = Math.min(list.nextExpiry, expiresAt)
    if (options?.maxLength && options.maxLength > 0 && list.items.length > options.maxLength) {
      list.items = list.items.slice(-options.maxLength)
    }
    this.lists.set(key, list)
  }

  async connect(): Promise<void> {
    this.connected = true
  }

  async delete(key: string): Promise<void> {
    this.ensureConnected()
    this.cache.delete(key)
    this.lists.delete(key)
  }

  async dequeue(threadId: string): Promise<QueueEntry | null> {
    this.ensureConnected()
    const queue = (this.queues.get(threadId) || []).filter((entry) => !isExpired(entry.expiresAt))
    const entry = queue.shift() || null
    this.queues.set(threadId, queue)
    return entry
  }

  async disconnect(): Promise<void> {
    this.connected = false
  }

  async enqueue(threadId: string, entry: QueueEntry, maxSize: number): Promise<number> {
    this.ensureConnected()
    const queue = (this.queues.get(threadId) || []).filter((item) => !isExpired(item.expiresAt))
    queue.push(entry)
    const trimmed = maxSize > 0 ? queue.slice(-maxSize) : queue
    this.queues.set(threadId, trimmed)
    return trimmed.length
  }

  async queuePeek(threadId: string): Promise<QueueEntry | null> {
    this.ensureConnected()
    return (this.queues.get(threadId) || []).find((entry) => !isExpired(entry.expiresAt)) || null
  }

  async queueReplaceHead(threadId: string, expected: QueueEntry | null, replacement: QueueEntry[], maxSize: number): Promise<boolean> {
    this.ensureConnected()
    const queue = (this.queues.get(threadId) || []).filter((entry) => !isExpired(entry.expiresAt))
    if (JSON.stringify(queue[0] || null) !== JSON.stringify(expected)) return false
    const next = [...replacement, ...queue.slice(expected === null ? 0 : 1)]
    this.queues.set(threadId, maxSize > 0 ? next.slice(-maxSize) : next)
    return true
  }

  async extendLock(lock: Lock, ttlMs: number): Promise<boolean> {
    this.ensureConnected()
    const existing = this.locks.get(lock.threadId)
    if (!existing || existing.token !== lock.token || isExpired(existing.expiresAt)) return false
    existing.expiresAt = Date.now() + ttlMs
    return true
  }

  async forceReleaseLock(threadId: string): Promise<void> {
    this.ensureConnected()
    this.locks.delete(threadId)
  }

  async get<T = unknown>(key: string, parse?: (value: unknown) => T): Promise<T | null> {
    this.ensureConnected()
    const item = this.cache.get(key)
    if (!item || isExpired(item.expiresAt)) {
      this.cache.delete(key)
      return null
    }
    if (parse) return parse(item.value)
    // SAFETY: MemoryState returns the exact value previously written under this key.
    return item.value as T
  }

  async getList<T = unknown>(key: string, parse?: (value: unknown) => T): Promise<T[]> {
    this.ensureConnected()
    return this.liveList(key).items.map((item) => {
      if (parse) return parse(item.value)
      // SAFETY: MemoryState returns the exact list values previously appended under this key.
      return item.value as T
    })
  }

  async isSubscribed(threadId: string): Promise<boolean> {
    this.ensureConnected()
    return this.subscriptions.has(threadId)
  }

  async queueDepth(threadId: string): Promise<number> {
    this.ensureConnected()
    const queue = (this.queues.get(threadId) || []).filter((entry) => !isExpired(entry.expiresAt))
    this.queues.set(threadId, queue)
    return queue.length
  }

  async releaseLock(lock: Lock): Promise<void> {
    this.ensureConnected()
    const existing = this.locks.get(lock.threadId)
    if (existing?.token === lock.token) this.locks.delete(lock.threadId)
  }

  async set<T = unknown>(key: string, value: T, ttlMs?: number): Promise<void> {
    this.ensureConnected()
    this.cache.set(key, { expiresAt: ttlMs ? Date.now() + ttlMs : undefined, value })
  }

  async setIfNotExists(key: string, value: unknown, ttlMs?: number): Promise<boolean> {
    this.ensureConnected()
    const existing = this.cache.get(key)
    if (existing && !isExpired(existing.expiresAt)) return false
    this.cache.set(key, { expiresAt: ttlMs ? Date.now() + ttlMs : undefined, value })
    return true
  }

  async subscribe(threadId: string): Promise<void> {
    this.ensureConnected()
    this.subscriptions.add(threadId)
  }

  async unsubscribe(threadId: string): Promise<void> {
    this.ensureConnected()
    this.subscriptions.delete(threadId)
  }

  private ensureConnected(): void {
    if (!this.connected) {
      throw agentDiagnostics.AGENT_R0787({ message: "[vitehub] In-memory Chat State is not connected. Call connect() before using state." })
    }
  }
}

const inMemoryChatStates = new Map<string, StateAdapter>()

function getInMemoryChatState(key: string): StateAdapter {
  let state = inMemoryChatStates.get(key)
  if (!state) {
    state = new ViteHubInMemoryChatStateAdapter()
    inMemoryChatStates.set(key, state)
  }
  return state
}

function withChatStateScope(state: StateAdapter, channelPrefix: string, agentPrefix: string): StateAdapter {
  const key = (value: string) => chatStateScopedKey(value, agentPrefix, channelPrefix)
  const lock = (value: Lock) => ({ ...value, threadId: key(value.threadId) })
  const scoped: StateAdapter & { durable: boolean } = {
    durable: isDurableAgentState(state),
    async acquireLock(threadId, ttlMs) {
      const acquired = await state.acquireLock(key(threadId), ttlMs)
      return acquired ? { ...acquired, threadId } : null
    },
    appendToList: (listKey, value, options) => state.appendToList(key(listKey), value, options),
    connect: () => state.connect(),
    delete: (cacheKey) => state.delete(key(cacheKey)),
    dequeue: (threadId) => state.dequeue(key(threadId)),
    disconnect: async () => {},
    enqueue: (threadId, entry, maxSize) => state.enqueue(key(threadId), entry, maxSize),
    extendLock: (value, ttlMs) => state.extendLock(lock(value), ttlMs),
    forceReleaseLock: (threadId) => state.forceReleaseLock(key(threadId)),
    get: (cacheKey) => state.get(key(cacheKey)),
    getList: (listKey) => state.getList(key(listKey)),
    isSubscribed: (threadId) => state.isSubscribed(key(threadId)),
    queueDepth: (threadId) => state.queueDepth(key(threadId)),
    releaseLock: (value) => state.releaseLock(lock(value)),
    set: (cacheKey, value, ttlMs) => state.set(key(cacheKey), value, ttlMs),
    setIfNotExists: (cacheKey, value, ttlMs) => state.setIfNotExists(key(cacheKey), value, ttlMs),
    subscribe: (threadId) => state.subscribe(key(threadId)),
    unsubscribe: (threadId) => state.unsubscribe(key(threadId)),
  }
  // SAFETY: Atomic queue methods are feature-detected on the runtime state adapter below.
  const atomic = state as Partial<ReturnType<typeof requireAtomicAgentStateQueue>>
  if (typeof atomic.queuePeek === "function" && typeof atomic.queueReplaceHead === "function") {
    Object.assign(scoped, {
      queuePeek: (threadId: string) => atomic.queuePeek!.call(state, key(threadId)),
      queueReplaceHead: (threadId: string, expected: QueueEntry | null, replacement: QueueEntry[], maxSize: number) =>
        atomic.queueReplaceHead!.call(state, key(threadId), expected, replacement, maxSize),
    })
  }
  // SAFETY: State may implement these optional methods; each is checked before forwarding.
  const leaseState = state as Partial<AtomicAgentStateLockAdapter>
  if (typeof leaseState.mutateWithLock === "function") {
    Object.assign(scoped, {
      mutateWithLock: (held: Lock, mutations: readonly AgentStateCacheMutation[]) => leaseState.mutateWithLock!.call(state, lock(held), mutations.map(mutation => ({ ...mutation, key: key(mutation.key) }))),
      ...(typeof leaseState.acquireLockWith === "function" ? {
        acquireLockWith: async (
          threadId: string,
          ttlMs: number,
          mutations: readonly AgentStateCacheMutation[],
          keys: readonly string[],
          onContentionMutations?: readonly AgentStateCacheMutation[],
        ) => {
          const scopedContention = onContentionMutations?.map(mutation => ({ ...mutation, key: key(mutation.key) }))
          const result = await leaseState.acquireLockWith!.call(
            state,
            key(threadId),
            ttlMs,
            mutations.map(mutation => ({ ...mutation, key: key(mutation.key) })),
            keys.map(key),
            scopedContention,
          )
          return { ...result, lock: result.lock ? { ...result.lock, threadId } : null }
        },
      } : {}),
      ...(typeof leaseState.releaseLockWith === "function" ? {
        releaseLockWith: (held: Lock, mutations: readonly AgentStateCacheMutation[], keys: readonly string[]) =>
          leaseState.releaseLockWith!.call(state, lock(held), mutations.map(mutation => ({ ...mutation, key: key(mutation.key) })), keys.map(key)),
      } : {}),
      ...(typeof leaseState.getMany === "function" ? {
        getMany: (keys: readonly string[]) => leaseState.getMany!.call(state, keys.map(key)),
      } : {}),
      ...(typeof leaseState.getLists === "function" ? {
        getLists: (keys: readonly string[]) => leaseState.getLists!.call(state, keys.map(key)),
      } : {}),
      ...(typeof leaseState.forCacheLocks === "function" ? {
        forCacheLocks: () => requireAtomicAgentStateLock(withChatStateScope(leaseState.forCacheLocks!.call(state), channelPrefix, agentPrefix)),
      } : {}),
    })
  }
  else {
    if (typeof leaseState.getMany === "function") {
      Object.assign(scoped, {
        getMany: (keys: readonly string[]) => leaseState.getMany!.call(state, keys.map(key)),
      })
    }
    if (typeof leaseState.getLists === "function") {
      Object.assign(scoped, {
        getLists: (keys: readonly string[]) => leaseState.getLists!.call(state, keys.map(key)),
      })
    }
  }
  return scoped
}

export function stateResolverOwnsScope(state: unknown): boolean {
  if (typeof state === "function") {
    // SAFETY: The surrounding route guards establish this record shape before the value crosses the internal boundary.
    return (state as typeof state & { ownsScope?: boolean }).ownsScope !== false
  }
  return isRuntimeRecord(state) && typeof state.resolve === "function"
}

export async function resolveChatState(
  options: AgentChatOptions | undefined,
  context: ViteAgentRouteRuntimeContext,
  registration: AgentWebhookRegistrationDefinition,
  handlerOptions: AgentChannelWebhookRouteOptions,
): Promise<{ state: StateAdapter; titleKeyPrefix: string }> {
  const agentName = routeAgentIdentity(handlerOptions)?.name || context.agentIdentity?.name || "agent"
  const origin = chatRegistrationOrigin(registration)
  const agentKeyPrefix = chatStateAgentPrefix(agentName)
  const stateKeyPrefix = chatStateChannelPrefix(agentName, origin)
  const state = await resolveMaybe(
    // SAFETY: Chat route state resolvers accept ViteAgentRouteRuntimeConfig at this boundary.
    (options?.state ?? handlerOptions.state) as AgentChatStateResolver<ViteAgentRouteRuntimeConfig> | undefined,
    // SAFETY: The route augments context with chat scoping metadata for the state resolver.
    {
      ...context,
      chat: {
        agentName,
        stateKeyPrefix,
      },
    } as never,
  )
  if (!state) {
    return {
      state: withChatStateScope(getInMemoryChatState(agentName), stateKeyPrefix, agentKeyPrefix),
      titleKeyPrefix: "",
    }
  }
  if (options?.state === undefined && !stateResolverOwnsScope(handlerOptions.state)) {
    return {
      state: withChatStateScope(state, stateKeyPrefix, agentKeyPrefix),
      titleKeyPrefix: "",
    }
  }
  return { state, titleKeyPrefix: stateKeyPrefix }
}
