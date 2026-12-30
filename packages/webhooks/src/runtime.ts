import { signWebhook } from "@vite-hub/env"
import { onRunFailed } from "@vite-hub/runtime/internal/run-failed"

import { failureSubscription, isWebhookDefinition, resolveWebhooksRetention } from "./define.ts"
import { jsonStringify, tryStore, webhooksErrors } from "./errors.ts"
import { memberBodyLabel, sealedMemberBodyPrefix, unsealEndpoint, unsealWebhooksText } from "./sealing.ts"
import { webhooksQueueName } from "./queue-name.ts"
import { readTrimmedString, serverEnv } from "./server-env.ts"
import { subscriptionAgent } from "./database.ts"
import { gateMemberClaim, memberSubscriptionPolicy, registerWebhooksEventListener } from "./subscriptions.ts"
import { resolveWebhookUrl } from "./url-guard.ts"

import type { LookupAddress } from "node:dns"
import type { Duration, Result, ResultError } from "@vite-hub/runtime"
import type { RunFailedEvent } from "@vite-hub/runtime/internal/run-failed"
import type { ResolvedWebhooksRetention, WebhookDefinition, WebhookEventName, WebhookSignature, WebhooksRetention } from "./define.ts"
import type { ListWebhookDeliveriesOptions, MemberEndpoint, StoredMemberEndpoint, WebhookDelivery, WebhookDeliveryStore, WebhookEndpointStore, WebhooksDatabase } from "./database.ts"
import type { SendWebhookErrorCode, WebhookDeliveryErrorCode } from "./errors.ts"
import type { SendToMemberEndpointResult } from "./members.ts"
import type { EndpointTarget } from "./sealing.ts"
import type { MemberAuthorizePhase, MemberGate, PreloadedMemberContext } from "./subscriptions.ts"
import type { ResolvedWebhookUrl } from "./url-guard.ts"

export { webhooksQueueName } from "./queue-name.ts"

/** Attempts of one delivery before it is `dead`: one delivery and three retries, as Cloudflare Queues does by default. */
export const webhookMaxAttempts = 4

/** How long a receiver has to answer. */
export const webhookTimeoutMs = 10_000

const claimLeaseMs = webhookTimeoutMs + 60_000

/** The Queue job of a delivery. Only the wake of the latest revision delivers, so an older wake does nothing. */
export interface WebhookWake {
  id: string
  revision: number
}

/** Sends a wake to the `vitehub-webhooks` Queue. `useQueue(name).send()` of `@vite-hub/queue` fits. */
export type WebhookWakeSender = (wake: WebhookWake, options: { delay: Duration }) => Promise<readonly [unknown, unknown]>

/** What the generated server code of a ViteHub app passes. */
export interface InstallWebhooksOptions {
  /** The default export of each `server/webhooks/<name>.ts`, by name. */
  webhooks: Record<string, unknown>
  /** Where deliveries live: `createDrizzleWebhookStore()` from `@vite-hub/webhooks/database`. */
  store: WebhookDeliveryStore
  resolveVerifiedOwner?: (email: string, request: Request) => Promise<string | undefined>
  /**
   * Sends a wake to the Queue. Without it, which is fine for an app with only member endpoints, a member delivery that
   * fails is not tried again.
   */
  wake?: WebhookWakeSender
  /** Where member endpoints live: `createDrizzleWebhookEndpointStore()`. Without it, member endpoints are off. */
  endpoints?: WebhookEndpointStore
  /** The project-local key that the generated development registry reads. */
  developmentKey?: string
  /** How long finished deliveries stay. Default: sent and cancelled ones 7 days, dead ones 30 days. */
  retention?: WebhooksRetention
}

/** The webhooks of the running app. */
export interface InstalledWebhooks {
  webhooks: ReadonlyMap<string, WebhookDefinition>
  store: WebhookDeliveryStore
  wake: WebhookWakeSender | undefined
  endpoints: WebhookEndpointStore | undefined
  developmentKey: string | undefined
  resolveVerifiedOwner: InstallWebhooksOptions["resolveVerifiedOwner"]
  retention: ResolvedWebhooksRetention
}

/** One webhook, as the CLI and the Console list it. It names the variables, never their values. */
export interface WebhookInfo {
  name: string
  /** The name of the variable with the URL. */
  url: string
  /** The name of the variable with the secret. */
  secret: string
  signature: WebhookSignature
  debounceMs: number
  /** The events that ViteHub sends to this webhook by itself. */
  events: readonly WebhookEventName[]
  /** Whether this server has a value for `url` and for `secret`. */
  urlSet: boolean
  secretSet: boolean
  /** The host of the URL, such as `t3.example.com`, when it is set and valid. Never the path or the query, which can hold a token. */
  host: string | null
}

/** What `sendWebhook()` returns. `id` is the delivery: sends that a debounce collapses return the same id. */
export interface SendWebhookResult {
  id: string
  status: "pending"
}

const installedKey = Symbol.for("vitehub.webhooks.installed")

/** The webhooks that `installWebhooks()` installed in this process. */
export function installedWebhooks(): InstalledWebhooks | undefined {
  const value: unknown = Reflect.get(globalThis, installedKey)
  // SAFETY: only installWebhooks() writes this process slot.
  return value === undefined ? undefined : value as InstalledWebhooks
}

/**
 * Installs the webhooks of the app for `sendWebhook()`, the Queue handler, and the delivery functions. The generated
 * server code of a ViteHub app calls it when the server starts. A test calls it with its own store and wake sender.
 */
export function installWebhooks(options: InstallWebhooksOptions): InstalledWebhooks {
  const webhooks = new Map<string, WebhookDefinition>()
  for (const [name, definition] of Object.entries(options.webhooks)) {
    if (!isWebhookDefinition(definition)) {
      throw webhooksErrors.WEBHOOKS_DEFINITION_INVALID({ message: `[vitehub] server/webhooks/${name} must default-export defineWebhook({ url, secret }).` })
    }
    webhooks.set(name, definition)
  }
  const retention = resolveWebhooksRetention(options.retention)
  const installed: InstalledWebhooks = { webhooks, store: options.store, wake: options.wake, endpoints: options.endpoints, developmentKey: options.developmentKey, resolveVerifiedOwner: options.resolveVerifiedOwner, retention }
  Reflect.set(globalThis, installedKey, installed)
  if (!Reflect.get(globalThis, listenerKey)) Reflect.set(globalThis, listenerKey, onRunFailed(sendRunFailed))
  registerWebhooksEventListener()
  return installed
}

const listenerKey = Symbol.for("vitehub.webhooks.runFailedListener")

/**
 * The body of an event that ViteHub sends by itself, such as `workflow.failed`. `text` is one line that a person reads,
 * so a Slack incoming webhook shows it as the message.
 */
export type WebhookEventBody = RunFailedEvent & { text: string }

function failedSubject(event: RunFailedEvent): string {
  switch (event.event) {
    case "invocation.failed": return event.agent ?? event.invocationId
    case "workflow.failed": return event.workflow
    case "schedule.failed": return event.schedule
    case "queue.failed": return event.queue
    case "payment.failed": return "payments"
  }
}

function failedLine(event: RunFailedEvent): string {
  switch (event.event) {
    case "invocation.failed": return `The Agent Invocation ${event.invocationId}${event.agent ? ` of ${JSON.stringify(event.agent)}` : ""}`
    case "workflow.failed": return `The Workflow run ${event.runId} of ${JSON.stringify(event.workflow)}`
    case "schedule.failed": return `The Schedule run ${event.runId} of ${JSON.stringify(event.schedule)}`
    case "queue.failed": return `The Queue job ${event.jobId} of ${JSON.stringify(event.queue)}`
    case "payment.failed": return `The onPaid run of the order ${JSON.stringify(event.order)}`
  }
}

function toWebhookEventBody(event: RunFailedEvent): WebhookEventBody {
  return { ...event, text: `${failedLine(event)} failed: ${event.error.message}` }
}

async function sendRunFailed(event: RunFailedEvent): Promise<void> {
  const installed = installedWebhooks()
  if (!installed) return
  if (event.event === "queue.failed" && event.queue === webhooksQueueName) return
  const body = toWebhookEventBody(event)
  for (const [name, definition] of installed.webhooks) {
    if (!definition.events.includes(failureSubscription(event.event))) continue
    const key = definition.debounceMs > 0 ? `${event.event}:${failedSubject(event)}` : null
    const [error] = await enqueue(name, body, { event: event.event, key, delayMs: definition.debounceMs })
    if (error) console.error(`[vitehub] The webhook ${name} did not store the ${event.event} event.`, error)
  }
}

function requireInstalled(): InstalledWebhooks {
  const installed = installedWebhooks()
  if (!installed) throw webhooksErrors.WEBHOOKS_NOT_INSTALLED()
  return installed
}

/** The installed webhooks with member endpoints on. */
export function requireMemberEndpoints(): InstalledWebhooks & { endpoints: WebhookEndpointStore } {
  const installed = installedWebhooks()
  if (!installed?.endpoints) throw webhooksErrors.WEBHOOKS_ENDPOINTS_OFF()
  return { ...installed, endpoints: installed.endpoints }
}

/**
 * The Database that keeps the deliveries: the one that `useDatabase()` of `@vite-hub/database/runtime/registry` returns
 * without a name. That is the Database that `vitehub database generate` adds the table to: `default`, else the only one.
 * The registry also holds a placeholder `default` that throws, so code must not pick from it by name.
 */
export function selectDefaultDatabase(useDatabase: () => { db: WebhooksDatabase }): WebhooksDatabase {
  try {
    return useDatabase().db
  }
  catch (cause) {
    throw webhooksErrors.WEBHOOKS_DATABASE_MISSING({ cause })
  }
}

type Target = { url: string, secret: string, signature: WebhookSignature, guard?: boolean, hosts?: readonly string[] }
type TargetError = ReturnType<typeof webhooksErrors.WEBHOOKS_URL_UNSET | typeof webhooksErrors.WEBHOOKS_URL_INVALID | typeof webhooksErrors.WEBHOOKS_SECRET_UNSET>
type WakeError = ReturnType<typeof webhooksErrors.WEBHOOKS_WAKE_FAILED>

function resolveTarget(name: string, definition: WebhookDefinition): [TargetError, undefined] | [undefined, Target] {
  const env = serverEnv()
  const url = readTrimmedString(env, definition.url)
  if (!url) return [webhooksErrors.WEBHOOKS_URL_UNSET({ name: definition.url, webhook: name }), undefined]
  if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol)) return [webhooksErrors.WEBHOOKS_URL_INVALID({ name: definition.url, webhook: name }), undefined]
  const secret = readTrimmedString(env, definition.secret)
  if (!secret) return [webhooksErrors.WEBHOOKS_SECRET_UNSET({ name: definition.secret, webhook: name }), undefined]
  return [undefined, { url, secret, signature: definition.signature }]
}

/** A member delivery names its endpoint as `@<endpoint id>` in the `webhook` column. */
export const memberWebhookPrefix = "@"

async function resolveMemberTarget(installed: InstalledWebhooks, id: string, preloaded?: StoredMemberEndpoint): Promise<[string, undefined] | [undefined, Target]> {
  const endpoint = preloaded ?? await installed.endpoints?.find(id)
  if (!endpoint) return [`No member endpoint has the id ${JSON.stringify(id)}.`, undefined]
  if (endpoint.disabledAt !== null) return [`The member endpoint ${id} is disabled.`, undefined]
  if (endpoint.sealed === null) return [`The member endpoint ${id} is an inbox, so it takes no posts.`, undefined]
  const [error, target] = await unsealEndpoint({ ...endpoint, sealed: endpoint.sealed }, installed.developmentKey)
  if (error) return [error.message, undefined]
  return [undefined, { ...target, signature: "github", guard: true }]
}

/**
 * Who asks for an action on a member delivery, such as Redeliver. `id` is an app user. A ViteHub Console account is
 * not an app user, so the operation first resolves its verified email to a current app user id.
 */
export type MemberCaller = { id: string, verifiedConsoleEmail?: string }

/**
 * Whether `caller` has the app user id of the owner. Console callers must also match the email set at connect time.
 */
export function ownsMemberEndpoint(endpoint: Pick<MemberEndpoint, "owner" | "ownerEmail">, caller: MemberCaller | undefined): boolean {
  return caller?.id === endpoint.owner && (caller.verifiedConsoleEmail === undefined || caller.verifiedConsoleEmail === endpoint.ownerEmail)
}

/**
 * Claims a member delivery and posts it now, or keeps it for the inbox when `target` is `undefined`. When the app has a
 * Queue, the delivery also gets a wake, as `sendWebhook()` does. So a delivery that a stopped server left in `sending`
 * is posted again once its claim ends, and a failed post is tried again: its status is `"pending"`. Without Queue, a
 * failed post is `"failed"`. A new delivery gets its wake before the claim, so a stop at any later point leaves one.
 * With `takeOver`, it claims a `sending` delivery only when a stopped server left it, and wakes only after it wins.
 */
export async function deliverMemberDelivery(installed: InstalledWebhooks, delivery: { id: string, revision: number, webhook: string }, target: EndpointTarget | undefined, options: { takeOver?: boolean, phase?: MemberAuthorizePhase, preloaded?: PreloadedMemberContext } = {}): Promise<[WakeError, undefined] | [undefined, SendToMemberEndpointResult]> {
  const { store } = installed
  const wakeQueue = async () => target && installed.wake ? await wake(installed, delivery, webhookTimeoutMs) : undefined
  let wakeError = options.takeOver ? undefined : await wakeQueue()
  const now = Date.now()
  const claim = options.takeOver
    ? await store.claimExpired?.(delivery.id, delivery.revision, now, now - claimLeaseMs)
    : await store.claim(delivery.id, delivery.revision, now, 0)
  if (!claim) return [undefined, { id: delivery.id, status: "pending" }]
  if (options.takeOver) wakeError = await wakeQueue()
  return postMemberClaim(installed, claim, target, async () => wakeError, options.phase ?? claimPhase(claim, options.takeOver === true), options.preloaded)
}

/**
 * Posts a claimed member delivery now, or keeps it for the inbox when `target` is `undefined`. A failed post is tried
 * again through the Queue when the app has one, so its status is `"pending"`; without Queue it is `"failed"`.
 */
export async function deliverMemberClaim(installed: InstalledWebhooks, claim: WebhookDelivery, target: EndpointTarget | undefined): Promise<[WakeError, undefined] | [undefined, SendToMemberEndpointResult]> {
  return postMemberClaim(installed, claim, target, () => wake(installed, claim, webhookTimeoutMs), claimPhase(claim, false))
}

function claimPhase(claim: WebhookDelivery, takeOver: boolean): MemberAuthorizePhase {
  if (claim.event === webhookTestEvent) return "test"
  return takeOver || claim.attempts > 1 ? "retry" : "send"
}

async function postMemberClaim(installed: InstalledWebhooks, claim: WebhookDelivery, target: EndpointTarget | undefined, wakeRetry: () => Promise<WakeError | undefined>, phase: MemberAuthorizePhase, preloaded?: PreloadedMemberContext): Promise<[WakeError, undefined] | [undefined, SendToMemberEndpointResult]> {
  const { store } = installed
  const gate = await gateMemberClaim(installed, claim, phase, preloaded)
  if (!gate.go) return gate.wakeError ? [gate.wakeError, undefined] : [undefined, { id: claim.id, status: gate.status }]
  if (!target) {
    await store.sent(claim, { status: null, error: null }, Date.now())
    return [undefined, { id: claim.id, status: "inbox" }]
  }
  const result = await postDelivery(claim, { ...gate.target ?? target, signature: "github", guard: true, hosts: gate.hosts }, installed.developmentKey, gate.body)
  if (result.ok) {
    await store.sent(claim, { status: result.status, error: null }, Date.now())
    return [undefined, { id: claim.id, status: "sent" }]
  }
  const retry = installed.wake !== undefined && !result.final && claim.attempts < webhookMaxAttempts
  const wakeError = retry ? await wakeRetry() : undefined
  const state = await store.failed(claim, { status: result.status, error: result.failure, retryAt: result.retryAt }, Date.now(), !retry || wakeError !== undefined)
  if (wakeError) return [wakeError, undefined]
  return [undefined, { id: claim.id, status: state === "pending" ? "pending" : "failed" }]
}

export function createDeliveryId(): string {
  return `whd_${crypto.randomUUID()}`
}

export async function wake(installed: InstalledWebhooks, delivery: { id: string, revision: number, webhook: string }, delayMs: number): Promise<WakeError | undefined> {
  if (!installed.wake) return webhooksErrors.WEBHOOKS_WAKE_FAILED({ webhook: delivery.webhook, cause: new Error("The app has no Queue.") })
  try {
    const [error] = await installed.wake({ id: delivery.id, revision: delivery.revision }, { delay: `${Math.ceil(Math.max(0, delayMs) / 1000)}s` })
    return error === undefined ? undefined : webhooksErrors.WEBHOOKS_WAKE_FAILED({ webhook: delivery.webhook, cause: error })
  }
  catch (cause) {
    return webhooksErrors.WEBHOOKS_WAKE_FAILED({ webhook: delivery.webhook, cause })
  }
}

async function enqueue(name: string, body: unknown, options: { event: string, key: string | null, delayMs: number }): Promise<Result<SendWebhookResult, SendWebhookErrorCode>> {
  const installed = requireInstalled()
  const definition = installed.webhooks.get(name)
  if (!definition) throw webhooksErrors.WEBHOOKS_NOT_FOUND({ name: JSON.stringify(name) })
  const [targetError] = resolveTarget(name, definition)
  if (targetError) return [targetError, undefined]
  const text = jsonStringify(body)
  if (text === undefined) return [webhooksErrors.WEBHOOKS_BODY_INVALID({ webhook: name }), undefined]
  const now = Date.now()
  const [recordError, recorded] = await tryStore(async () => [undefined, await installed.store.record({
    id: createDeliveryId(),
    webhook: name,
    key: options.key,
    event: options.event,
    body: text,
    dueAt: now + options.delayMs,
    now,
  })])
  if (recordError) return [recordError, undefined]
  const wakeError = await wake(installed, { ...recorded, webhook: name }, options.delayMs)
  if (wakeError) return [wakeError, undefined]
  return [undefined, { id: recorded.id, status: "pending" }]
}

/** Sends a body to a webhook. `sendWebhook()` of `@vite-hub/webhooks` calls it with a typed name. */
export async function sendDynamicWebhook(name: string, body: unknown, options: { event: string, key?: string }): Promise<Result<SendWebhookResult, SendWebhookErrorCode>> {
  const debounceMs = requireInstalled().webhooks.get(name)?.debounceMs ?? 0
  return enqueue(name, body, { event: options.event, key: debounceMs > 0 ? options.key ?? name : null, delayMs: debounceMs })
}

/** The event of a test delivery. */
export const webhookTestEvent = "webhooks.test"

/**
 * Sends a test delivery to a webhook now, without its debounce and apart from the pending sends, with the event
 * `webhooks.test`. Use it to check the URL, the secret, and the receiver. The default body is
 * `{ test: true, webhook: name }`. An unknown name throws.
 */
export async function testWebhook(name: string, options: { body?: unknown } = {}): Promise<Result<SendWebhookResult, SendWebhookErrorCode>> {
  return enqueue(name, options.body === undefined ? { test: true, webhook: name } : options.body, { event: webhookTestEvent, key: null, delayMs: 0 })
}

/** How many finished deliveries one wake or one member send deletes at most. */
export const webhookPruneBatch = 100

const webhookPruneIntervalMs = 60_000
const prunedAt = new WeakMap<WebhookDeliveryStore, number>()

/**
 * Deletes one batch of finished deliveries that are older than the retention. After a full batch, the next wake or member send
 * continues pruning. Otherwise the store waits one minute. A failure is logged and does not stop the delivery.
 */
export async function pruneWebhookDeliveries(installed: InstalledWebhooks, now = Date.now()): Promise<number> {
  const { sentMs, deadMs } = installed.retention
  if (sentMs === null && deadMs === null) return 0
  const last = prunedAt.get(installed.store)
  if (last !== undefined && now >= last && now - last < webhookPruneIntervalMs) return 0
  prunedAt.set(installed.store, now)
  try {
    const count = await installed.store.prune({
      sentBefore: sentMs === null ? null : now - sentMs,
      deadBefore: deadMs === null ? null : now - deadMs,
      limit: webhookPruneBatch,
      memberEndpoints: installed.endpoints !== undefined,
    })
    if (count === webhookPruneBatch && prunedAt.get(installed.store) === now) prunedAt.delete(installed.store)
    return count
  }
  catch (error) {
    console.error("[vitehub] Webhooks did not delete old deliveries.", error)
    return 0
  }
}

function isWake(value: unknown): value is WebhookWake {
  return typeof value === "object" && value !== null
    && typeof Reflect.get(value, "id") === "string" && Number.isInteger(Reflect.get(value, "revision"))
}

function describeFailure(error: unknown): string {
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) return `no answer within ${webhookTimeoutMs / 1000} seconds`
  const cause: unknown = error instanceof Error ? error.cause : undefined
  const code = typeof cause === "object" && cause !== null ? Reflect.get(cause, "code") : undefined
  return typeof code === "string" ? `network error ${code}` : "network error"
}

/**
 * The Queue handler of `vitehub-webhooks`. It posts the delivery of a wake when the wake carries the latest revision and
 * the delivery is due. A 2xx answer marks it `sent`. A 410 stops delivery. A 429 or 503 can set the earliest retry
 * with Retry-After. A wake that is out of date does nothing.
 */
export async function deliverWebhookWake(payload: unknown): Promise<void> {
  if (!isWake(payload)) {
    console.error("[vitehub] The webhooks Queue got a job that is not a delivery wake. It skips the job.")
    return
  }
  const installed = requireInstalled()
  const { store } = installed
  const now = Date.now()
  await pruneWebhookDeliveries(installed, now)
  const pending = await store.claim(payload.id, payload.revision, now, store.claimExpired ? 0 : now - claimLeaseMs)
  let takeOver: WebhookDelivery | undefined
  if (!pending) {
    let current = await store.get(payload.id)
    if (store.claimExpired && current?.revision === payload.revision && current.state === "sending" && current.updatedAt < now - claimLeaseMs) {
      takeOver = await store.claimExpired(payload.id, payload.revision, now, now - claimLeaseMs)
      if (!takeOver) current = await store.get(payload.id)
    }
    if (!takeOver) {
      if (current?.revision === payload.revision && (current.state === "sending" || current.state === "pending")) {
        const next = current.state === "sending" ? current.updatedAt + claimLeaseMs + 1 : current.dueAt
        const error = await wake(installed, current, Math.min(next - Date.now(), 3_600_000))
        if (error) throw error
      }
      return
    }
  }
  const claim = pending ?? takeOver!
  if (takeOver) {
    const error = await wake(installed, takeOver, claimLeaseMs + 1)
    if (error) throw error
  }
  const member = claim.webhook.startsWith(memberWebhookPrefix)
  const gate: MemberGate = member ? await gateMemberClaim(installed, claim, claimPhase(claim, takeOver !== undefined)) : { go: true }
  if (!gate.go) {
    if (gate.wakeError) throw gate.wakeError
    return
  }
  const [targetError, target] = member
    ? gate.target
      ? [undefined, { ...gate.target, signature: "github" as const, guard: true, hosts: gate.hosts }]
      : await resolveMemberTarget(installed, claim.webhook.slice(memberWebhookPrefix.length), gate.endpoint)
    : resolveFileTarget(installed, claim.webhook)
  if (targetError !== undefined) {
    await store.failed(claim, { status: null, error: targetError }, Date.now(), true)
    return
  }
  const result = await postDelivery(claim, member ? { ...target, ...gate.target, hosts: gate.hosts } : target, installed.developmentKey, member ? gate.body : undefined)
  if (result.ok) {
    await store.sent(claim, { status: result.status, error: null }, Date.now())
    return
  }
  const dead = result.final || claim.attempts >= webhookMaxAttempts
  const state = await store.failed(claim, { status: result.status, error: result.failure, retryAt: result.retryAt }, Date.now(), dead)
  if (state === "pending") throw webhooksErrors.WEBHOOKS_DELIVERY_FAILED({ reason: result.failure, webhook: claim.webhook })
}

function resolveFileTarget(installed: InstalledWebhooks, name: string): [string, undefined] | [undefined, Target] {
  const definition = installed.webhooks.get(name)
  if (!definition) return [`No webhook is named ${JSON.stringify(name)} in this build.`, undefined]
  const [error, target] = resolveTarget(name, definition)
  return error ? [error.message, undefined] : [undefined, target]
}

/** One attempt. `final` means a retry cannot help, such as a URL that the guard refuses. */
export type PostResult =
  | { ok: true, status: number }
  | { ok: false, status: number | null, failure: string, final: boolean, retryAt?: number }

function postResult(status: number, retryAfter: string | null | undefined): PostResult {
  if (status >= 200 && status < 300) return { ok: true, status }
  const failure = { ok: false, status, failure: `HTTP ${status}`, final: status === 410 } as const
  if (!retryAfter || (status !== 429 && status !== 503)) return failure
  const now = Date.now()
  const retryAt = /^\d+$/.test(retryAfter) ? now + Number(retryAfter) * 1000 : Date.parse(retryAfter)
  if (!Number.isSafeInteger(retryAt) || retryAt <= now) return failure
  return { ...failure, retryAt }
}

/** The proof that a receiver signs with the subscription secret. */
export const webhookProofHeader = "x-vitehub-proof"

interface WebhookResponse {
  status: number
  proof?: string
  retryAfter?: string
}

async function postWithCheckedAddresses(url: URL, addresses: LookupAddress[], body: string, headers: Record<string, string>, signal: AbortSignal): Promise<WebhookResponse> {
  const { request } = await import("node:https")
  return new Promise((resolve, reject) => {
    const outgoing = request(url, {
      agent: false,
      method: "POST",
      headers: { ...headers, "content-length": String(Buffer.byteLength(body)) },
      signal,
      lookup(_hostname, options, callback) {
        const candidates = addresses.filter(address => !options.family || address.family === options.family)
        const first = candidates[0]
        if (!first) callback(new Error("No checked address matches the requested family."), "", 0)
        else if (options.all) callback(null, candidates)
        else callback(null, first.address, first.family)
      },
    }, (response) => {
      const status = response.statusCode ?? 0
      const proof = response.headers[webhookProofHeader]
      response.destroy()
      resolve({ status, retryAfter: response.headers["retry-after"], proof: typeof proof === "string" ? proof : undefined })
    })
    outgoing.on("error", reject)
    outgoing.end(body)
  })
}

/** Posts `body` once to a URL that the guard checked, with no redirect, and reads the status, proof and retry delay. */
export async function postOnce(checked: ResolvedWebhookUrl, body: string, headers: Record<string, string>, signal: AbortSignal): Promise<WebhookResponse> {
  if (checked.addresses) return await postWithCheckedAddresses(checked.url, checked.addresses, body, headers, signal)
  const response = await fetch(checked.url, { method: "POST", body, headers, redirect: "manual", signal })
  await response.body?.cancel().catch(() => {})
  return { status: response.status, retryAfter: response.headers.get("retry-after") ?? undefined, proof: response.headers.get(webhookProofHeader) ?? undefined }
}

/** Posts a claimed delivery once, signed, with a 10 second timeout and no redirects. */
export async function postDelivery(claim: WebhookDelivery, target: Target, developmentKey?: string, bodyOverride?: string): Promise<PostResult> {
  let checked: ResolvedWebhookUrl | undefined
  if (target.guard) {
    const [refused, resolved] = await resolveWebhookUrl(target.url, target.hosts ? { hosts: target.hosts } : {})
    if (refused) return { ok: false, status: null, failure: refused.message, final: true }
    checked = resolved
  }
  const sealed = bodyOverride === undefined ? sealedMemberBody(claim) : undefined
  let body = bodyOverride ?? JSON.stringify(claim.body)
  if (sealed !== undefined) {
    const [error, opened] = await unsealWebhooksText(memberBodyLabel(claim.webhook, claim.event), sealed, developmentKey)
    if (error) return { ok: false, status: null, failure: error.message, final: true }
    body = opened
  }
  try {
    const signed = await signWebhook(body, { provider: target.signature, secret: target.secret })
    const headers = {
      ...signed,
      "content-type": "application/json",
      "user-agent": "ViteHub-Webhooks",
      "x-vitehub-delivery": claim.id,
      "x-vitehub-event": claim.event,
      "x-vitehub-events": String(claim.count),
    }
    const signal = AbortSignal.timeout(webhookTimeoutMs)
    const { status, retryAfter } = await postOnce(checked ?? { url: new URL(target.url) }, body, headers, signal)
    return postResult(status, retryAfter)
  }
  catch (error) {
    return { ok: false, status: null, failure: describeFailure(error), final: false }
  }
}

const deliveryErrorCodes: readonly string[] = [
  "WEBHOOKS_DATABASE_MISSING",
  "WEBHOOKS_DELIVERY_ACTIVE",
  "WEBHOOKS_DELIVERY_NOT_FOUND",
  "WEBHOOKS_DELIVERY_NOT_OWNER",
  "WEBHOOKS_DELIVERY_NOT_PENDING",
  "WEBHOOKS_ENDPOINT_DISABLED",
  "WEBHOOKS_ENDPOINT_NOT_FOUND",
  "WEBHOOKS_KEY_INVALID",
  "WEBHOOKS_KEY_UNSET",
  "WEBHOOKS_MEMBER_DENIED",
  "WEBHOOKS_STORE_FAILED",
  "WEBHOOKS_WAKE_FAILED",
] satisfies readonly WebhookDeliveryErrorCode[]

function isDeliveryError(error: unknown): error is ResultError<WebhookDeliveryErrorCode> {
  return webhooksErrors.is(error) && deliveryErrorCodes.includes(error.code)
}

async function attempt<T>(run: (installed: InstalledWebhooks) => Promise<T>): Promise<Result<T, WebhookDeliveryErrorCode>> {
  const installed = requireInstalled()
  try {
    return [undefined, await run(installed)]
  }
  catch (error) {
    if (isDeliveryError(error)) return [error, undefined]
    throw error
  }
}

/** Every webhook of the app, with the names of its variables and whether they are set. */
export function listWebhooks(): WebhookInfo[] {
  const installed = requireInstalled()
  const env = serverEnv()
  return [...installed.webhooks].sort(([left], [right]) => left.localeCompare(right)).map(([name, definition]) => {
    const url = readTrimmedString(env, definition.url)
    return {
      name,
      url: definition.url,
      secret: definition.secret,
      signature: definition.signature,
      debounceMs: definition.debounceMs,
      events: definition.events,
      urlSet: url !== undefined,
      secretSet: readTrimmedString(env, definition.secret) !== undefined,
      host: url !== undefined && URL.canParse(url) ? new URL(url).host || null : null,
    }
  })
}

/** Deliveries, newest first. */
export function listWebhookDeliveries(options?: ListWebhookDeliveriesOptions): Promise<Result<WebhookDelivery[], WebhookDeliveryErrorCode>> {
  return attempt(async installed => (await installed.store.list(options)).map(inspectDelivery))
}

/** Pending deliveries, the soonest due first: the debounce timers that run now. */
export function listPendingWebhookDeliveries(options?: { webhook?: string, limit?: number }): Promise<Result<WebhookDelivery[], WebhookDeliveryErrorCode>> {
  return attempt(async installed => (await installed.store.pending(options)).map(inspectDelivery))
}

async function findDelivery(installed: InstalledWebhooks, id: string): Promise<WebhookDelivery> {
  const delivery = await installed.store.get(id)
  if (!delivery) throw webhooksErrors.WEBHOOKS_DELIVERY_NOT_FOUND({ id: JSON.stringify(id) })
  return delivery
}

export function getWebhookDelivery(id: string): Promise<Result<WebhookDelivery, WebhookDeliveryErrorCode>> {
  return attempt(async installed => inspectDelivery(await findDelivery(installed, id)))
}

export function sealedMemberBody(delivery: WebhookDelivery): string | undefined {
  if (delivery.webhook.startsWith(memberWebhookPrefix) && typeof delivery.body === "string" && delivery.body.startsWith(sealedMemberBodyPrefix)) {
    return delivery.body.slice(sealedMemberBodyPrefix.length)
  }
}

export function inspectDelivery(delivery: WebhookDelivery): WebhookDelivery {
  return sealedMemberBody(delivery) === undefined ? delivery : { ...delivery, body: null }
}

/** What the delivery functions that send take. */
export interface WebhookDeliveryActionOptions {
  /** Who asks. A delivery to a member endpoint goes out again only for its owner: see `ownsMemberEndpoint()`. */
  caller?: MemberCaller
  resolveCaller?: () => Promise<MemberCaller | undefined>
}

async function ownedMemberEndpoint(installed: InstalledWebhooks, delivery: WebhookDelivery, options: WebhookDeliveryActionOptions) {
  const id = delivery.webhook.slice(memberWebhookPrefix.length)
  const endpoint = await installed.endpoints?.find(id)
  if (!endpoint) throw webhooksErrors.WEBHOOKS_ENDPOINT_NOT_FOUND({ match: `the id ${JSON.stringify(id)}` })
  if (!ownsMemberEndpoint(endpoint, options.resolveCaller ? await options.resolveCaller() : options.caller)) {
    throw webhooksErrors.WEBHOOKS_DELIVERY_NOT_OWNER({ id: JSON.stringify(delivery.id) })
  }
  return endpoint
}

/**
 * Delivers a pending delivery now, without the rest of its debounce. A pending member delivery, which waits for a
 * Queue retry, goes out only for its owner, so pass `caller`.
 */
export function flushWebhookDelivery(id: string, options: WebhookDeliveryActionOptions = {}): Promise<Result<WebhookDelivery, WebhookDeliveryErrorCode>> {
  return attempt(async (installed) => {
    const current = await findDelivery(installed, id)
    if (current.webhook.startsWith(memberWebhookPrefix)) {
      const endpoint = await ownedMemberEndpoint(installed, current, options)
      if (endpoint.disabledAt !== null) throw webhooksErrors.WEBHOOKS_ENDPOINT_DISABLED({ id: endpoint.id })
      if (endpoint.agent === subscriptionAgent || memberSubscriptionPolicy()?.authorize) {
        const target = await openMemberTarget(installed, endpoint)
        const claim = await installed.store.claim(id, current.revision, Date.now(), 0, "flush")
        if (!claim) throw webhooksErrors.WEBHOOKS_DELIVERY_NOT_PENDING({ id: JSON.stringify(id), state: (await findDelivery(installed, id)).state })
        const recovery = installed.wake && target ? await wake(installed, claim, webhookTimeoutMs) : undefined
        const [error, result] = await postMemberClaim(installed, claim, target, async () => recovery, "flush", { endpoint })
        if (error) throw error
        if (result.status === "cancelled") throw webhooksErrors.WEBHOOKS_MEMBER_DENIED({ reason: "access was not confirmed" })
        return inspectDelivery(await findDelivery(installed, id))
      }
    }
    const delivery = await installed.store.due(id, Date.now())
    if (!delivery) {
      const current = await findDelivery(installed, id)
      throw webhooksErrors.WEBHOOKS_DELIVERY_NOT_PENDING({ id: JSON.stringify(id), state: current.state })
    }
    const error = await wake(installed, delivery, 0)
    if (error) throw error
    return inspectDelivery(delivery)
  })
}

/** Cancels a pending delivery. Its wake then does nothing. */
export function cancelWebhookDelivery(id: string): Promise<Result<WebhookDelivery, WebhookDeliveryErrorCode>> {
  return attempt(async (installed) => {
    const delivery = await installed.store.cancel(id, Date.now())
    if (delivery) return inspectDelivery(delivery)
    const current = await findDelivery(installed, id)
    throw webhooksErrors.WEBHOOKS_DELIVERY_NOT_PENDING({ id: JSON.stringify(id), state: current.state })
  })
}

/**
 * Sends a sent, dead, or cancelled delivery again, now, as a new delivery with a new id. It keeps the body, the event,
 * and the count. The webhook must still exist.
 *
 * A delivery to a member endpoint goes out again only for the owner of the endpoint, so pass `caller`. Anyone else gets
 * `WEBHOOKS_DELIVERY_NOT_OWNER`. It posts in the request, as `sendToMemberEndpoint()` does, and returns its status.
 */
export function redeliverWebhookDelivery(id: string, options: WebhookDeliveryActionOptions & { subscriptionId?: string } = {}): Promise<Result<SendWebhookResult | SendToMemberEndpointResult, WebhookDeliveryErrorCode>> {
  return attempt(async (installed): Promise<SendWebhookResult | SendToMemberEndpointResult> => {
    const source = await findDelivery(installed, id)
    const endpoint = source.webhook.startsWith(memberWebhookPrefix) ? await ownedMemberEndpoint(installed, source, options) : undefined
    if (options.subscriptionId !== undefined && (endpoint?.agent !== subscriptionAgent || endpoint.id !== options.subscriptionId)) {
      throw webhooksErrors.WEBHOOKS_DELIVERY_NOT_FOUND({ id: JSON.stringify(id) })
    }
    if (source.state === "pending" || source.state === "sending") throw webhooksErrors.WEBHOOKS_DELIVERY_ACTIVE({ id: JSON.stringify(id), state: source.state })
    if (endpoint) return await redeliverToMember(installed, source, endpoint)
    if (!installed.webhooks.has(source.webhook)) throw webhooksErrors.WEBHOOKS_NOT_FOUND({ name: JSON.stringify(source.webhook) })
    const now = Date.now()
    const recorded = await installed.store.record({ id: createDeliveryId(), webhook: source.webhook, key: null, event: source.event, body: JSON.stringify(source.body), count: source.count, dueAt: now, now })
    const error = await wake(installed, { ...recorded, webhook: source.webhook }, 0)
    if (error) throw error
    return { id: recorded.id, status: "pending" as const }
  })
}

async function openMemberTarget(installed: InstalledWebhooks, endpoint: MemberEndpoint & { sealed: string | null }): Promise<EndpointTarget | undefined> {
  if (endpoint.sealed === null) return
  const [keyError, target] = await unsealEndpoint({ ...endpoint, sealed: endpoint.sealed }, installed.developmentKey)
  if (keyError) throw keyError
  return target
}

async function redeliverToMember(installed: InstalledWebhooks, source: WebhookDelivery, endpoint: StoredMemberEndpoint): Promise<SendToMemberEndpointResult> {
  if (endpoint.disabledAt !== null) throw webhooksErrors.WEBHOOKS_ENDPOINT_DISABLED({ id: endpoint.id })
  const target = await openMemberTarget(installed, endpoint)
  const now = Date.now()
  const recorded = await installed.store.record({ id: createDeliveryId(), webhook: source.webhook, owner: endpoint.owner, key: null, event: source.event, body: JSON.stringify(source.body), count: source.count, dueAt: now, now })
  const [wakeError, result] = await deliverMemberDelivery(installed, { ...recorded, webhook: source.webhook }, target, { phase: "redeliver", preloaded: { endpoint } })
  if (wakeError) throw wakeError
  return result
}
