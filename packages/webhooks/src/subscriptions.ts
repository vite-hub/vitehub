/**
 * Webhooks as the attempt ledger of Events and of member subscriptions.
 *
 * `installWebhooks()` registers the package listener `@webhooks` for `vite-hub/events`. It sends an event once to each
 * webhook of `server/webhooks/` that lists it, and once to each member endpoint that the app's subscriptions name. A
 * retry of the fan-out finds the same delivery, because its key is the event id.
 *
 * The app owns who may subscribe. `configureMemberSubscriptions()` takes an `authorize` callback that Webhooks calls
 * before each real post to a member endpoint, so a send never uses an old permission. This module owns no user policy,
 * no quota, and no table of subscriptions. It also never reads a failed run: `onRunFailed()` sends those.
 */
import { registerHubEventListener } from "@vite-hub/runtime/internal/hub-events"

import { subscriptionAgent } from "./database.ts"
import { isExclusiveFailureEvent } from "./define.ts"
import { jsonStringify, webhooksErrors } from "./errors.ts"
import { sendToLoadedMemberEndpoint, sendToMemberEndpoint, toMemberEndpoint } from "./members.ts"
import { memberBodyLabel, unsealWebhooksText } from "./sealing.ts"
import { createDeliveryId, installedWebhooks, memberWebhookPrefix, sealedMemberBody, wake } from "./runtime.ts"

import type { HubPackageEvent } from "@vite-hub/runtime/internal/hub-events"
import type { MemberEndpoint, StoredMemberEndpoint, WebhookDelivery } from "./database.ts"
import type { InstalledWebhooks } from "./runtime.ts"
import type { EndpointTarget, SubscriptionMeta } from "./sealing.ts"

export type OpenedSubscription = EndpointTarget & { subscription: SubscriptionMeta }

export interface PreloadedMemberContext {
  endpoint?: StoredMemberEndpoint
  openedSubscription?: OpenedSubscription
  plainBodyJson?: string
}

const eventSubscriptions = new WeakMap<object, Map<string, { endpoint: StoredMemberEndpoint, opened: OpenedSubscription }>>()
const authorizeContext = new WeakMap<MemberAuthorizeRequest, { stored: StoredMemberEndpoint, opened?: OpenedSubscription }>()

export function cacheEventSubscriptions(event: object, entries: Map<string, { endpoint: StoredMemberEndpoint, opened: OpenedSubscription }>): void {
  eventSubscriptions.set(event, entries)
}

export function readAuthorizeContext(request: MemberAuthorizeRequest): { stored: StoredMemberEndpoint, opened?: OpenedSubscription } | undefined {
  return authorizeContext.get(request)
}

/** Why Webhooks asks the app: `create` an endpoint, or a `send`, a queued `retry`, a `test`, a `flush`, or a `redeliver`. */
export type MemberAuthorizePhase = "create" | "send" | "retry" | "test" | "flush" | "redeliver"

/** What `authorize` gets. `endpoint` never holds the URL or the secret. `body` is the opened JSON of the delivery. */
export interface MemberAuthorizeRequest {
  phase: MemberAuthorizePhase
  endpoint: MemberEndpoint
  event: string
  delivery?: { id: string, key: string | null }
  body?: unknown
}

/**
 * The answer of `authorize`. `allow` may replace the target (`url` with `secret`) or the `body` with their current
 * values. `cancel` ends the delivery as `cancelled`. `defer` keeps it pending and tries `delayMs` later, 60 seconds by
 * default, with no attempt spent. A callback that throws counts as `defer`. Without Queue a deferral cancels.
 */
export type MemberAuthorization =
  | { action: "allow", url?: string, secret?: string, body?: unknown }
  | { action: "cancel", reason?: string }
  | { action: "defer", delayMs?: number }

/** A member subscription of the app: which events reach which endpoints, and who may receive them. */
export interface MemberSubscriptionPolicy {
  /** Checks the member's current access. Without it, a member delivery needs no check, as before. */
  authorize?: (request: MemberAuthorizeRequest) => MemberAuthorization | Promise<MemberAuthorization>
  /**
   * The exact hosts that a member post may use. A host matches itself only. With `authorize` on Cloudflare Workers,
   * which cannot resolve names, no host passes when this is missing.
   */
  trustedHosts?: readonly string[]
  /** Subscriptions to events of `vite-hub/events`. `matches` runs on every emit, so keep it cheap. */
  events?: {
    matches: (name: string) => boolean
    /** The ids of the member endpoints that get this event now. Webhooks sends once per endpoint and event id. */
    endpoints: (event: HubPackageEvent) => readonly string[] | Promise<readonly string[]>
  }
}

const policyKey = Symbol.for("vitehub.webhooks.memberPolicy")

/** The process slot of `configureUserSubscriptions()`. Without a policy there, no user subscription gets a post. */
export const userSubscriptionPolicyKey = Symbol.for("vitehub.webhooks.userSubscriptions")

function userSubscriptionHosts(): readonly string[] | undefined {
  const value: unknown = Reflect.get(globalThis, userSubscriptionPolicyKey)
  const hosts = typeof value === "object" && value !== null ? Reflect.get(value, "trustedHosts") : undefined
  // SAFETY: only configureUserSubscriptions() writes this slot, with `trustedHosts` as a list of names.
  return Array.isArray(hosts) ? hosts as readonly string[] : undefined
}

/**
 * Sets the member subscription policy of this process, or clears it with `undefined`. Call it from a server plugin. A
 * plugin that needs the events adds `vitehub: { webhooks: { memberEndpoints: true, events: true, reason } }`.
 */
export function configureMemberSubscriptions(policy: MemberSubscriptionPolicy | undefined): void {
  Reflect.set(globalThis, policyKey, policy)
}

export function memberSubscriptionPolicy(): MemberSubscriptionPolicy | undefined {
  const value: unknown = Reflect.get(globalThis, policyKey)
  // SAFETY: only configureMemberSubscriptions() writes this process slot.
  return value === undefined ? undefined : value as MemberSubscriptionPolicy
}

const defaultDeferMs = 60_000
const maxDeferMs = 24 * 60 * 60 * 1000

function isWorkers(): boolean {
  return globalThis.navigator?.userAgent === "Cloudflare-Workers"
}

function reasonText(reason: string | undefined): string {
  return reason?.trim().slice(0, 200) || "access was not confirmed"
}

async function decide(policy: MemberSubscriptionPolicy, request: MemberAuthorizeRequest): Promise<MemberAuthorization> {
  try {
    return await policy.authorize?.(request) ?? { action: "cancel", reason: "the app gave no answer" }
  }
  catch (error) {
    console.error("[vitehub] The member authorization failed.", error)
    return { action: "defer" }
  }
}

/** The result of the check before a post: go on with these values, or the delivery is already settled. */
export type MemberGate =
  | { go: true, endpoint?: StoredMemberEndpoint, target?: EndpointTarget, body?: string, hosts?: readonly string[] }
  | { go: false, status: "cancelled" | "pending", wakeError?: ReturnType<typeof webhooksErrors.WEBHOOKS_WAKE_FAILED> }

/**
 * Asks the app before Webhooks posts a claimed member delivery. It reads the endpoint again, so a removed or disabled
 * one cancels. Without a configured `authorize`, it lets the post go on unchanged, except for a user subscription, which
 * is cancelled when the app no longer configures user subscriptions.
 */
export async function gateMemberClaim(installed: InstalledWebhooks, claim: WebhookDelivery, phase: MemberAuthorizePhase, preloaded?: PreloadedMemberContext): Promise<MemberGate> {
  const policy = memberSubscriptionPolicy()
  const { store } = installed
  const cancel = async (reason: string): Promise<MemberGate> => {
    await store.cancelClaimed(claim, reason, Date.now())
    return { go: false, status: "cancelled" }
  }
  const endpoint = preloaded?.endpoint?.agent === subscriptionAgent ? preloaded.endpoint : await installed.endpoints?.find(claim.webhook.slice(memberWebhookPrefix.length))
  if (endpoint?.agent === subscriptionAgent && (!policy?.authorize || !userSubscriptionHosts())) return await cancel("user subscriptions are off")
  if (!endpoint || endpoint.disabledAt !== null) return await cancel("the endpoint is removed or disabled")
  if (!policy?.authorize) {
    return { go: true, endpoint, hosts: policy?.trustedHosts, ...preloaded?.plainBodyJson === undefined ? {} : { body: preloaded.plainBodyJson } }
  }
  const userHosts = userSubscriptionHosts()
  let openedText = preloaded?.plainBodyJson
  let body: unknown = openedText === undefined ? claim.body : JSON.parse(openedText)
  if (openedText === undefined) {
    const sealed = sealedMemberBody(claim)
    if (sealed !== undefined) {
      const [error, opened] = await unsealWebhooksText(memberBodyLabel(claim.webhook, claim.event), sealed, installed.developmentKey)
      if (error) return await cancel("the sealed body cannot be opened")
      openedText = opened
      body = JSON.parse(opened)
    }
  }
  const request: MemberAuthorizeRequest = { phase, endpoint: toMemberEndpoint(endpoint), event: claim.event, delivery: { id: claim.id, key: claim.key }, body }
  authorizeContext.set(request, { stored: endpoint, ...preloaded?.openedSubscription ? { opened: preloaded.openedSubscription } : {} })
  const decision = await decide(policy, request)
  if (decision.action === "cancel") return await cancel(`not authorized: ${reasonText(decision.reason)}`)
  if (decision.action === "defer") {
    const delayMs = Math.min(maxDeferMs, Math.max(1000, decision.delayMs ?? defaultDeferMs))
    if (!installed.wake) return await cancel("deferred authorization requires Queue")
    const wakeError = await wake(installed, claim, delayMs)
    if (wakeError) {
      await store.cancelClaimed(claim, "Queue could not schedule the deferred authorization", Date.now())
      return { go: false, status: "cancelled", wakeError }
    }
    await store.release(claim, Date.now() + delayMs, Date.now())
    return { go: false, status: "pending" }
  }
  const hosts = endpoint.agent === subscriptionAgent ? userHosts : policy.trustedHosts ?? (isWorkers() ? [] : undefined)
  const replaced = decision.url !== undefined || decision.secret !== undefined
  if (replaced && (typeof decision.url !== "string" || typeof decision.secret !== "string")) return await cancel("the app gave a target without both a URL and a secret")
  let json: string | undefined = openedText
  if (decision.body !== undefined) {
    json = jsonStringify(decision.body)
    if (json === undefined) return await cancel("the app gave a body that is not JSON")
  }
  return { go: true, endpoint, hosts, ...replaced ? { target: { url: decision.url ?? "", secret: decision.secret ?? "" } } : {}, ...json === undefined ? {} : { body: json } }
}

/** Asks the app before `createMemberEndpoint()` stores an endpoint. A refusal gives `WEBHOOKS_MEMBER_DENIED`. */
export async function authorizeMemberCreate(endpoint: MemberEndpoint): Promise<ReturnType<typeof webhooksErrors.WEBHOOKS_MEMBER_DENIED> | undefined> {
  const policy = memberSubscriptionPolicy()
  if (!policy?.authorize) return undefined
  const decision = await decide(policy, { phase: "create", endpoint, event: "" })
  if (decision.action === "allow") return undefined
  return webhooksErrors.WEBHOOKS_MEMBER_DENIED({ reason: decision.action === "cancel" ? reasonText(decision.reason) : "the app could not confirm access now" })
}

function eventBody(event: Pick<HubPackageEvent, "id" | "name" | "data" | "emittedAt">): { id: string, event: string, occurredAt: number, data: unknown } {
  return { id: event.id, event: event.name, occurredAt: event.emittedAt, data: event.data }
}

async function deliverToWebhooks(installed: InstalledWebhooks, event: HubPackageEvent, errors: unknown[]): Promise<void> {
  const text = JSON.stringify(eventBody(event))
  for (const [name, definition] of installed.webhooks) {
    if (!definition.events.includes(event.name)) continue
    try {
      const now = Date.now()
      const recorded = await installed.store.recordOnce({ id: createDeliveryId(), webhook: name, key: event.id, keepTerminal: true, event: event.name, body: text, dueAt: now, now })
      if (recorded.state !== "pending") continue
      const wakeError = await wake(installed, { ...recorded, webhook: name }, 0)
      if (wakeError) errors.push(wakeError)
    }
    catch (error) {
      errors.push(error)
    }
  }
}

const workersOpenConnectionLimit = 6

async function deliverToMembers(installed: InstalledWebhooks, policy: MemberSubscriptionPolicy, event: HubPackageEvent, errors: unknown[]): Promise<void> {
  if (!policy.events?.matches(event.name)) return
  const ids = new Set(await policy.events.endpoints(event)).values()
  const preloaded = eventSubscriptions.get(event)
  eventSubscriptions.delete(event)
  const payload = eventBody(event)
  const deliver = async (): Promise<void> => {
    for (const id of ids) {
      const cached = preloaded?.get(id)
      const endpoint = cached?.endpoint ?? await installed.endpoints?.find(id)
      if (!endpoint || endpoint.disabledAt !== null) continue
      const [error] = await sendToLoadedMemberEndpoint(
        installed,
        endpoint,
        payload,
        { event: event.name, key: event.id, endpointId: id, sealBody: true, keepTerminal: true },
        cached ? { openedSubscription: cached.opened } : undefined,
      )
      if (error) errors.push(error)
    }
  }
  for (const lane of await Promise.allSettled(Array.from({ length: workersOpenConnectionLimit }, deliver))) {
    if (lane.status === "rejected") errors.push(lane.reason)
  }
}

/**
 * Sends an event to one member endpoint through the ledger, sealed, once per endpoint and event id. A second call with
 * the same event returns the delivery of the first. It asks `authorize` before the post, as every member send does.
 */
export function sendMemberEvent(owner: string, endpointId: string, event: Pick<HubPackageEvent, "id" | "name" | "data" | "emittedAt">): ReturnType<typeof sendToMemberEndpoint> {
  return sendToMemberEndpoint(owner, eventBody(event), { event: event.name, key: event.id, endpointId, sealBody: true, keepTerminal: true })
}

async function handleHubEvent(event: HubPackageEvent): Promise<void> {
  const installed = installedWebhooks()
  if (!installed) throw webhooksErrors.WEBHOOKS_NOT_INSTALLED()
  const errors: unknown[] = []
  await deliverToWebhooks(installed, event, errors)
  const policy = memberSubscriptionPolicy()
  if (policy) await deliverToMembers(installed, policy, event, errors).catch((error: unknown) => errors.push(error))
  if (errors.length) throw errors.length === 1 ? errors[0] : new AggregateError(errors, `[vitehub] Webhooks could not store ${errors.length} deliveries of ${event.name}.`)
}

function takesEvent(name: string): boolean {
  if (isExclusiveFailureEvent(name)) return false
  for (const definition of installedWebhooks()?.webhooks.values() ?? []) if (definition.events.includes(name)) return true
  return memberSubscriptionPolicy()?.events?.matches(name) === true
}

/** Registers `@webhooks` for `vite-hub/events`. `installWebhooks()` calls it. */
export function registerWebhooksEventListener(): void {
  registerHubEventListener("@webhooks", { matches: takesEvent, handler: handleHubEvent })
}
