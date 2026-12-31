import { channelErrors } from "../error-diagnostics.ts"

import type { WebhookStateAdapter } from "./state.ts"

export interface WebhookQueueDelivery {
  /** Earliest time the delivery may run. Defaults to `enqueuedAt`. */
  availableAt?: number
  concurrencyGroup: string
  concurrencyKey?: string
  concurrencyLimit: number
  channelDeliveryId?: string
  /** A later queued delivery with the same key in the same scope supersedes this one. */
  debounceKey?: string
  deliveryId: string
  enqueuedAt: number
  invocation?: {
    /** The name of the Agent that the selected task runs. Unset when the Agent that owns the trigger runs it. */
    agentName?: string
    input: unknown
    run?: unknown
    /** The Channel trigger that admitted a queued dispatch item. Its `failed` callback runs for the item. */
    trigger?: string
    /** The key of the trigger task that `invoke` selected. */
    task?: string
    /** Whether the trigger had preparation that must run before execution. */
    requiresPrepare?: true
    /** Ordering marker owned by a queued Channel dispatch item. */
    order?: { key: string, version: number, previous?: number }
  }
  leaseTtlMs: number
  rehydrate?: true
  request: {
    body: string
    headers: Record<string, string>
    method: string
    url: string
  }
  scope: string
  webhookId: string
  /** Persisted terminal failure and notification claim. */
  failure?: { error: string, attempts: number, invocationStarted?: false, notificationStarted?: true, publicErrorCode?: "TIMEOUT" }
}

export interface WebhookQueueLease extends WebhookQueueDelivery {
  attempts: number
  leaseExpiresAt: number
  leaseToken: string
}

export interface WebhookQueueStateAdapter extends WebhookStateAdapter {
  claimWebhookDelivery(scope: string): Promise<WebhookQueueLease | null>
  claimWebhookSteering(delivery: WebhookQueueDelivery, leaseToken: string, leaseExpiresAt: number): Promise<boolean>
  /** Completes the queued deliveries in one scope with this debounce key and returns them. Started deliveries keep running. */
  cancelWebhookDeliveries?: (scope: string, debounceKey: string) => Promise<WebhookQueueDelivery[]>
  completeWebhookDelivery(scope: string, deliveryId: string, leaseToken: string): Promise<boolean>
  /** Claims notification permanently; uncertain callback effects must not be replayed. */
  beginWebhookFailureNotification?: (scope: string, deliveryId: string, leaseToken: string) => Promise<boolean>
  markWebhookDeliveryFailure?: (scope: string, deliveryId: string, leaseToken: string, failure: { error: string, attempts: number, invocationStarted?: false, publicErrorCode?: "TIMEOUT" }) => Promise<boolean>
  enqueueWebhookDelivery(delivery: WebhookQueueDelivery, options?: { absoluteAvailableAt?: boolean }): Promise<boolean>
  /** Completed queue rows retain their Channel identity until the superseded journal event is persisted. */
  pendingWebhookDeliverySettlements?: (scope: string) => Promise<{ channelDeliveryId: string, deliveryId: string }[]>
  completeWebhookDeliverySettlement?: (scope: string, deliveryId: string) => Promise<void>
  extendWebhookDeliveryLease(scope: string, deliveryId: string, leaseToken: string, ttlMs: number): Promise<boolean>
  retryWebhookDelivery(scope: string, deliveryId: string, leaseToken: string, availableAt: number, options?: { incrementAttempts?: boolean }): Promise<boolean>
  /** Lists the deliveries in one scope that are not complete, in queue order. */
  webhookDeliveries(scope: string): Promise<WebhookQueueDelivery[]>
  /** Lists only queued deliveries in one scope, in queue order. */
  queuedWebhookDeliveries(scope: string): Promise<WebhookQueueDelivery[]>
  webhookDeliveryScopes(): Promise<string[]>
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return typeof value === "object" && value !== null && Object.values(value).every((entry) => typeof entry === "string")
}

export function parseWebhookQueueDelivery(serialized: string): WebhookQueueDelivery {
  const value: unknown = JSON.parse(serialized)
  if (
    typeof value !== "object" || value === null ||
    !("concurrencyGroup" in value) ||
    typeof value.concurrencyGroup !== "string" ||
    ("concurrencyKey" in value && value.concurrencyKey !== undefined && typeof value.concurrencyKey !== "string") ||
    !("concurrencyLimit" in value) ||
    typeof value.concurrencyLimit !== "number" ||
    ("channelDeliveryId" in value && value.channelDeliveryId !== undefined && typeof value.channelDeliveryId !== "string") ||
    !("deliveryId" in value) ||
    typeof value.deliveryId !== "string" ||
    !("enqueuedAt" in value) ||
    typeof value.enqueuedAt !== "number" ||
    ("availableAt" in value && value.availableAt !== undefined && typeof value.availableAt !== "number") ||
    ("debounceKey" in value && value.debounceKey !== undefined && typeof value.debounceKey !== "string") ||
    !("leaseTtlMs" in value) ||
    typeof value.leaseTtlMs !== "number" ||
    !("scope" in value) ||
    typeof value.scope !== "string" ||
    !("webhookId" in value) ||
    typeof value.webhookId !== "string" ||
    !("request" in value) ||
    typeof value.request !== "object" || value.request === null ||
    !("body" in value.request) ||
    typeof value.request.body !== "string" ||
    !("headers" in value.request) ||
    !isStringRecord(value.request.headers) ||
    !("method" in value.request) ||
    typeof value.request.method !== "string" ||
    !("url" in value.request) ||
    typeof value.request.url !== "string" ||
    ("invocation" in value && value.invocation !== undefined && (typeof value.invocation !== "object" || value.invocation === null || ("requiresPrepare" in value.invocation && value.invocation.requiresPrepare !== true))) ||
    ("rehydrate" in value && value.rehydrate !== undefined && value.rehydrate !== true)
  ) {
    throw channelErrors.CHANNEL_WEBHOOK_QUEUE_DELIVERY_INVALID()
  }
  // SAFETY: Every persisted webhook field with a runtime contract was validated above; invocation payloads remain unknown by design.
  return value as WebhookQueueDelivery
}

export function hasWebhookQueue<TState extends WebhookStateAdapter>(state: TState): state is TState & WebhookQueueStateAdapter {
  // SAFETY: The owning Agent runtime boundary establishes the asserted representation before this value is used.
  const candidate = state as Partial<WebhookQueueStateAdapter>
  return (
    typeof candidate.claimWebhookDelivery === "function" &&
    typeof candidate.claimWebhookSteering === "function" &&
    typeof candidate.completeWebhookDelivery === "function" &&
    typeof candidate.enqueueWebhookDelivery === "function" &&
    typeof candidate.extendWebhookDeliveryLease === "function" &&
    typeof candidate.retryWebhookDelivery === "function" &&
    typeof candidate.webhookDeliveries === "function" &&
    typeof candidate.queuedWebhookDeliveries === "function" &&
    typeof candidate.webhookDeliveryScopes === "function"
  )
}

export interface WebhookQueueRegistration<Options, TState extends WebhookStateAdapter = WebhookStateAdapter> {
  backendId: string
  options: Options
  scope: string
  state: TState & WebhookQueueStateAdapter
}

interface WebhookQueueExecution<Options, TState extends WebhookStateAdapter = WebhookStateAdapter> extends WebhookQueueRegistration<Options, TState> {
  delivery: WebhookQueueLease
  lifecycleSignal: AbortSignal
}

interface WebhookQueueRegistrar<Options, TState extends WebhookStateAdapter = WebhookStateAdapter> {
  register: (registration: WebhookQueueRegistration<Options, TState>) => Promise<boolean>
  track: (state: TState, options: Options, scopePrefix?: string) => void
}

export interface WebhookQueue<Options, TState extends WebhookStateAdapter = WebhookStateAdapter> {
  /**
   * Queues `delivery` and registers its scope. `enqueue` replaces `state.enqueueWebhookDelivery()`, such as to commit
   * Channel State writes in the same transaction. It returns whether the delivery was newly queued.
   */
  admit: (
    registration: WebhookQueueRegistration<Options, TState>,
    delivery: WebhookQueueDelivery,
    enqueue?: (delivery: WebhookQueueDelivery) => Promise<boolean>,
  ) => Promise<boolean>
  idle: () => Promise<void>
  register: (registration: WebhookQueueRegistration<Options, TState>) => Promise<boolean>
  resume: (
    discover: (registrar: WebhookQueueRegistrar<Options, TState>) => Promise<void>,
    options?: { scopePrefix?: string },
  ) => () => Promise<void>
  stop: () => Promise<void>
}

interface WebhookQueueOwnerOptions<Options, TState extends WebhookStateAdapter = WebhookStateAdapter> {
  execute: (execution: WebhookQueueExecution<Options, TState>) => Promise<number | undefined>
  settleSuperseded?: (registration: WebhookQueueRegistration<Options, TState>) => Promise<void>
  resolveBackendId?: (state: TState & WebhookQueueStateAdapter) => Promise<string>
  resolveWaitUntil: (options: Options) => Promise<((task: Promise<void>) => void) | undefined>
  retryMs?: number
}

interface TrackedQueueState<Options> {
  options: Options
  prefixMode?: boolean
  scopePrefix?: string
  scopes?: Map<string, string>
}


/**
 * True when a webhook queue stop caused this error. The queue keeps the delivery and runs it
 * again under the same run ID, so the stop is an interruption and not an outcome.
 */
export function isWebhookQueueStop(error: unknown): boolean {
  const seen = new Set<object>()
  for (let current = error; typeof current === "object" && current !== null && !seen.has(current); current = Reflect.get(current, "cause")) {
    seen.add(current)
    if (Reflect.get(current, "code") === "CHANNEL_WEBHOOK_QUEUE_STOPPED") return true
  }
  return false
}

const stoppingWebhookQueues = new Set<Promise<void>>()

const namedScopeOwners = new Map<string, object>()

/** Grace budget for active deliveries on stop, from VITEHUB_SHUTDOWN_DRAIN_MS. */
export function webhookQueueStopGraceMs(): number {
  const value = Number(globalThis.process?.env?.VITEHUB_SHUTDOWN_DRAIN_MS)
  return Number.isFinite(value) && value > 0 ? value : 0
}

/** Resolve once every webhook queue that is currently stopping has settled. */
export async function webhookQueueShutdown(): Promise<void> {
  while (stoppingWebhookQueues.size) await Promise.allSettled(stoppingWebhookQueues)
}

export function createWebhookQueue<Options, TState extends WebhookStateAdapter = WebhookStateAdapter>(
  ownerOptions: WebhookQueueOwnerOptions<Options, TState>,
): WebhookQueue<Options, TState> {
  const retryMs = ownerOptions.retryMs ?? 1_000
  const owner = {}
  const discovered = new Map<string, number>()
  const registrations = new Map<string, WebhookQueueRegistration<Options, TState>>()
  const trackedStates = new Map<TState & WebhookQueueStateAdapter, TrackedQueueState<Options>>()
  const draining = new Set<string>()
  const pending = new Set<string>()
  const scheduled = new Map<string, { at: number; resolve: () => void; timer: ReturnType<typeof setTimeout> }>()
  const active = new Map<Promise<number | undefined>, { controller: AbortController; queueId: string }>()
  const activeCountByQueue = new Map<string, number>()
  const drains = new Set<Promise<void>>()
  const discoveries = new Set<Promise<void>>()
  const concurrencyGroupScopes = new Map<string, Set<string>>()
  const scopeConcurrencyGroups = new Map<string, Set<string>>()
  let resuming = false
  let stopped = false

  const untrackActive = (task: Promise<number | undefined>) => {
    const entry = active.get(task)
    if (!entry) return
    active.delete(task)
    const remaining = (activeCountByQueue.get(entry.queueId) ?? 0) - 1
    if (remaining > 0) activeCountByQueue.set(entry.queueId, remaining)
    else activeCountByQueue.delete(entry.queueId)
  }

  const trackActive = (task: Promise<number | undefined>, controller: AbortController, id: string) => {
    if (active.has(task)) untrackActive(task)
    active.set(task, { controller, queueId: id })
    activeCountByQueue.set(id, (activeCountByQueue.get(id) ?? 0) + 1)
  }

  const recordScopeGroup = (id: string, group: string) => {
    let peers = concurrencyGroupScopes.get(group)
    if (!peers) {
      peers = new Set()
      concurrencyGroupScopes.set(group, peers)
    }
    peers.add(id)
    let groups = scopeConcurrencyGroups.get(id)
    if (!groups) {
      groups = new Set()
      scopeConcurrencyGroups.set(id, groups)
    }
    groups.add(group)
  }

  const clearScopeGroups = (id: string) => {
    const groups = scopeConcurrencyGroups.get(id)
    if (!groups) return
    for (const group of groups) {
      const peers = concurrencyGroupScopes.get(group)
      peers?.delete(id)
      if (peers?.size === 0) concurrencyGroupScopes.delete(group)
    }
    scopeConcurrencyGroups.delete(id)
  }

  const queueId = (registration: WebhookQueueRegistration<Options, TState>) => `${registration.backendId}:${registration.scope}`
  const ownedByOtherQueue = (id: string) => {
    const named = namedScopeOwners.get(id)
    return named !== undefined && named !== owner
  }

  let drain: (id: string, knownPending?: boolean) => Promise<void>
  const schedule = (id: string, at: number, waitUntil?: (task: Promise<void>) => void) => {
    if (stopped) return
    const existing = scheduled.get(id)
    if (existing && existing.at <= at) return
    if (existing) {
      clearTimeout(existing.timer)
      existing.resolve()
    }
    let resolveScheduled!: () => void
    const task = new Promise<void>((resolve) => {
      resolveScheduled = resolve
    })
    const timer = setTimeout(() => {
      scheduled.delete(id)
      void drain(id).finally(resolveScheduled)
    }, Math.max(0, at - Date.now()))
    timer.unref?.()
    scheduled.set(id, { at, resolve: resolveScheduled, timer })
    waitUntil?.(task)
  }

  const drainOnce = async (id: string, knownPending: boolean) => {
    const registration = registrations.get(id)
    if (stopped || !registration) return
    const firstDrainAt = discovered.get(id)
    if (firstDrainAt !== undefined) {
      if (ownedByOtherQueue(id)) {
        registrations.delete(id)
        discovered.delete(id)
        clearScopeGroups(id)
        return
      }
      if (Date.now() < firstDrainAt) {
        schedule(id, firstDrainAt)
        return
      }
    }
    if (draining.has(id)) {
      pending.add(id)
      return
    }
    draining.add(id)
    try {
      const waitUntil = await ownerOptions.resolveWaitUntil(registration.options)
      while (!stopped) {
        if (discovered.has(id) && ownedByOtherQueue(id)) {
          discovered.delete(id)
          registrations.delete(id)
          clearScopeGroups(id)
          break
        }
        try {
          await ownerOptions.settleSuperseded?.(registration)
        }
        catch (error) {
          console.error("[vitehub] Superseded webhook journal settlement failed and will be retried.", error)
          schedule(id, Date.now() + retryMs, waitUntil)
        }
        const delivery = await registration.state.claimWebhookDelivery(registration.scope)
        if (!delivery) {
          if ((knownPending || !resuming) && !activeCountByQueue.has(id)) {
            const remaining = await registration.state.webhookDeliveries(registration.scope)
            clearScopeGroups(id)
            if (remaining.length > 0) {
              const now = Date.now()
              let earliestAvailableAt: number | undefined
              for (const item of remaining) {
                recordScopeGroup(id, item.concurrencyGroup)
                const availableAt = item.availableAt ?? item.enqueuedAt
                if (availableAt > now && (earliestAvailableAt === undefined || availableAt < earliestAvailableAt)) {
                  earliestAvailableAt = availableAt
                }
              }
              if (!resuming) schedule(id, Math.min(earliestAvailableAt ?? now + retryMs, now + retryMs), waitUntil)
              else if (earliestAvailableAt !== undefined && earliestAvailableAt < now + retryMs) schedule(id, earliestAvailableAt, waitUntil)
            }
          }
          break
        }
        recordScopeGroup(id, delivery.concurrencyGroup)
        if (discovered.has(id) && ownedByOtherQueue(id)) {
          await registration.state
            .retryWebhookDelivery(registration.scope, delivery.deliveryId, delivery.leaseToken, Date.now(), { incrementAttempts: false })
            .catch(() => undefined)
          discovered.delete(id)
          registrations.delete(id)
          clearScopeGroups(id)
          break
        }
        if (stopped) {
          await registration.state
            .retryWebhookDelivery(registration.scope, delivery.deliveryId, delivery.leaseToken, Date.now(), { incrementAttempts: false })
            .catch(() => undefined)
          break
        }
        const controller = new AbortController()
        const task = ownerOptions.execute({ ...registration, delivery, lifecycleSignal: controller.signal })
        trackActive(task, controller, id)
        const trackedTask = task
          .then((retryAt) => {
            const peers = concurrencyGroupScopes.get(delivery.concurrencyGroup)
            if (peers) {
              for (const peerId of peers) {
                if (peerId !== id && registrations.has(peerId)) void drain(peerId)
              }
            }
            if (retryAt === undefined || retryAt <= Date.now()) void drain(id)
            else schedule(id, retryAt, waitUntil)
          })
          .catch((error) => {
            console.error(`[vitehub] Queued webhook delivery "${delivery.deliveryId}" stopped unexpectedly.`, error)
            schedule(id, Date.now() + retryMs, waitUntil)
          })
          .finally(() => untrackActive(task))
        waitUntil?.(trackedTask)
      }
    }
    catch (error) {
      console.error("[vitehub] Webhook queue drain failed and will be retried.", error)
      schedule(id, Date.now() + retryMs, await ownerOptions.resolveWaitUntil(registration.options))
    }
    finally {
      draining.delete(id)
      if (pending.delete(id)) void drain(id)
    }
  }

  drain = (id, knownPending = false) => {
    const task = drainOnce(id, knownPending)
    drains.add(task)
    void task.finally(() => drains.delete(task))
    return task
  }

  const add = async (registration: WebhookQueueRegistration<Options, TState>, discoveredByPrefix: boolean) => {
    if (!hasWebhookQueue(registration.state)) return false
    const id = queueId(registration)
    if (discoveredByPrefix) {
      if (ownedByOtherQueue(id)) return false
      if (registrations.has(id)) return true
      const firstDrainAt = Date.now() + retryMs
      discovered.set(id, firstDrainAt)
      registrations.set(id, registration)
      schedule(id, firstDrainAt, await ownerOptions.resolveWaitUntil(registration.options))
      return true
    }
    namedScopeOwners.set(id, owner)
    const tracked = trackedStates.get(registration.state)
    if (tracked) {
      tracked.scopes ??= new Map()
      tracked.scopes.set(registration.scope, registration.backendId)
    }
    else {
      trackedStates.set(registration.state, {
        options: registration.options,
        prefixMode: false,
        scopes: new Map([[registration.scope, registration.backendId]]),
      })
    }
    registrations.set(id, registration)
    const task = drain(id)
    const waitUntil = await ownerOptions.resolveWaitUntil(registration.options)
    waitUntil?.(task)
    return true
  }
  const register = async (registration: WebhookQueueRegistration<Options, TState>) => await add(registration, false)

  const track = (state: TState, options: Options, scopePrefix?: string) => {
    if (!hasWebhookQueue(state)) return
    const existing = trackedStates.get(state)
    trackedStates.set(state, {
      options,
      prefixMode: true,
      scopePrefix,
      ...(existing?.scopes ? { scopes: existing.scopes } : {}),
    })
  }

  const discoverTrackedScopes = async (defaultScopePrefix?: string) => {
    for (const [state, tracked] of trackedStates) {
      const persisted = new Set(await state.webhookDeliveryScopes())
      for (const id of scopeConcurrencyGroups.keys()) {
        const registration = registrations.get(id)
        if (registration?.state === state && !persisted.has(registration.scope) && !draining.has(id) && !activeCountByQueue.has(id)) clearScopeGroups(id)
      }
      if (!persisted.size) continue
      const drainedScopes = new Set<string>()
      if (tracked.scopes) {
        for (const [scope, backendId] of tracked.scopes) {
          if (!persisted.has(scope)) continue
          drainedScopes.add(scope)
          const id = `${backendId}:${scope}`
          if (registrations.has(id)) void drain(id, true)
          else await register({ backendId, options: tracked.options, scope, state })
        }
      }
      if (!tracked.prefixMode || !ownerOptions.resolveBackendId) continue
      const backendId = await ownerOptions.resolveBackendId(state)
      const scopePrefix = tracked.scopePrefix ?? defaultScopePrefix
      for (const scope of persisted) {
        if (drainedScopes.has(scope)) continue
        if (scopePrefix && !scope.startsWith(scopePrefix)) continue
        const id = `${backendId}:${scope}`
        if (ownedByOtherQueue(id)) {
          discovered.delete(id)
          registrations.delete(id)
          clearScopeGroups(id)
          continue
        }
        if (registrations.has(id)) void drain(id, true)
        else await add({ backendId, options: tracked.options, scope, state }, true)
      }
    }
  }

  const idle = async () => {
    while (drains.size || active.size) {
      await Promise.allSettled([...drains, ...active.keys()])
    }
  }

  const stop = async () => {
    stopped = true
    resuming = false
    for (const [id, named] of namedScopeOwners) {
      if (named === owner) namedScopeOwners.delete(id)
    }
    for (const timer of scheduled.values()) {
      clearTimeout(timer.timer)
      timer.resolve()
    }
    scheduled.clear()
    pending.clear()
    const stopping = (async () => {
      const graceMs = webhookQueueStopGraceMs()
      if (graceMs > 0 && active.size) {
        let timer: ReturnType<typeof setTimeout> | undefined
        await Promise.race([
          Promise.allSettled(active.keys()),
          new Promise<void>((resolve) => { timer = setTimeout(resolve, graceMs) }),
        ])
        clearTimeout(timer)
      }
      for (const { controller } of active.values()) controller.abort(channelErrors.CHANNEL_WEBHOOK_QUEUE_STOPPED())
      await Promise.allSettled(discoveries)
      await idle()
    })()
    stoppingWebhookQueues.add(stopping)
    try {
      await stopping
    }
    finally {
      stoppingWebhookQueues.delete(stopping)
    }
  }

  return {
    async admit(registration, delivery, enqueue) {
      const admitted = enqueue ? await enqueue(delivery) : await registration.state.enqueueWebhookDelivery(delivery)
      const id = queueId(registration)
      recordScopeGroup(id, delivery.concurrencyGroup)
      await register(registration)
      if (admitted && delivery.availableAt !== undefined && delivery.availableAt > Date.now()) {
        schedule(id, delivery.availableAt, await ownerOptions.resolveWaitUntil(registration.options))
      }
      return admitted
    },
    idle,
    register,
    resume(discover, resumeOptions = {}) {
      stopped = false
      resuming = true
      let discovery: Promise<void> | undefined
      let discovered = false
      const runDiscovery = async () => {
        if (stopped || discovery) return
        discovery = (async () => {
          if (!discovered) {
            await discover({ register, track })
            discovered = true
          }
          await discoverTrackedScopes(resumeOptions.scopePrefix)
        })()
          .catch(error => console.error("[vitehub] Webhook queue discovery failed and will be retried.", error))
          .finally(() => {
            discoveries.delete(discovery!)
            discovery = undefined
          })
        discoveries.add(discovery)
        await discovery
      }
      void runDiscovery()
      const timer = setInterval(() => {
        if (stopped) return
        void runDiscovery()
      }, retryMs)
      timer.unref?.()
      return async () => {
        clearInterval(timer)
        await stop()
      }
    },
    stop,
  }
}
