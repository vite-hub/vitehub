/**
 * User subscriptions: a signed-in user of the app subscribes their own HTTPS URL to the events that the app exports.
 *
 * A subscription is a member endpoint with the agent `subscription`. Its URL, secret, events, scope, and state live in the
 * sealed text of that row, so this module adds no table and no ledger: Webhooks still keeps every attempt. The app owns
 * the policy. `configureUserSubscriptions()` takes the exported events, the exact trusted hosts, the quota, and an
 * `authorize` callback that says whether a user may see a resource now. Webhooks asks it on create, update, activate, and
 * resume, and again before each post, each retry, and each redeliver, so a revoked user gets no more events.
 *
 * Invariants: the owner always comes from the verified caller, never from input. A subscription gets events only when
 * its state is `active`, and a changed URL goes back to `unverified`. The URL and the secret never leave this module,
 * except the signing secret that a create or a rotation returns once. This module never stores event data.
 */
import { signWebhook } from "@vite-hub/env"

import { subscriptionAgent } from "./database.ts"
import { webhooksErrors } from "./errors.ts"
import { listMemberDeliveries } from "./members.ts"
import { sealEndpoint, unsealSubscription } from "./sealing.ts"
import { cacheEventSubscriptions, configureMemberSubscriptions, readAuthorizeContext, userSubscriptionPolicyKey } from "./subscriptions.ts"
import { checkWebhookUrl, outsideHosts, resolveWebhookUrl } from "./url-guard.ts"
import { installedWebhooks, memberWebhookPrefix, ownsMemberEndpoint, postOnce, requireMemberEndpoints, webhookProofHeader, webhookTimeoutMs } from "./runtime.ts"

import type { HubPackageEvent } from "@vite-hub/runtime/internal/hub-events"
import type { MemberLastDelivery, StoredMemberEndpoint, WebhookDelivery } from "./database.ts"
import type { MemberCaller } from "./runtime.ts"
import type { SubscriptionMeta } from "./sealing.ts"
import type { MemberAuthorization, MemberAuthorizeRequest, MemberSubscriptionPolicy, OpenedSubscription } from "./subscriptions.ts"

export { subscriptionAgent }

/** The resource that an event is about, such as `{ kind: "page", id: "/guide" }` for a comment. */
export interface UserSubscriptionSubject {
  kind: string
  id: string
}

/** Why the app is asked. `send`, `retry`, `redeliver`, and `flush` run before a post. */
export type UserSubscriptionPhase = "create" | "update" | "activate" | "resume" | "send" | "retry" | "redeliver" | "flush" | "test"

/** What `authorize` gets. `subject` is the resource of the event or of the requested scope, or `undefined` for the whole app. */
export interface UserSubscriptionAccess {
  owner: string
  phase: UserSubscriptionPhase
  event?: string
  subject?: UserSubscriptionSubject
}

export interface UserSubscriptionPolicy {
  /** The events that a user may subscribe to, by exact name. Nothing else is exported. */
  events: readonly string[]
  /** The exact hosts that a subscription URL may use, such as `hooks.example.com`. An empty list turns subscriptions off. */
  trustedHosts: readonly string[]
  /** How many subscriptions one user may have. Default: 5. Maximum: 50. */
  maxPerUser?: number
  /**
   * Finds the resource that an event is about from its data, such as the page of a comment thread. Use the real lookup
   * of the app. An event with no resource gives `undefined`.
   */
  subject?: (event: { name: string, data: unknown }) => UserSubscriptionSubject | undefined | Promise<UserSubscriptionSubject | undefined>
  /**
   * Whether `owner` may read `subject` now. A throw defers a post and denies a change. Without `subject`, it asks about
   * the whole app.
   */
  authorize: (access: UserSubscriptionAccess) => boolean | Promise<boolean>
  /** The policy for the other member endpoints of the app, such as paired agents. Its trusted hosts stay apart from `trustedHosts`. */
  members?: MemberSubscriptionPolicy
}

const policyKey = userSubscriptionPolicyKey
const defaultLimit = 5
const maxLimit = 50
const challengeGapMs = 10_000

export function userSubscriptionPolicy(): UserSubscriptionPolicy | undefined {
  const value: unknown = Reflect.get(globalThis, policyKey)
  // SAFETY: only configureUserSubscriptions() writes this process slot.
  return value === undefined ? undefined : value as UserSubscriptionPolicy
}

function sameSubject(left: UserSubscriptionSubject | undefined, right: UserSubscriptionSubject | undefined): boolean {
  return left !== undefined && right !== undefined && left.kind === right.kind && left.id === right.id
}

function acceptsEvent(subscription: SubscriptionMeta, event: string, emittedAt: unknown): boolean {
  return subscription.state === "active" && subscription.events.includes(event)
    && subscription.activeSince !== undefined && typeof emittedAt === "number" && emittedAt > subscription.activeSince
}

function cancel(reason: string): MemberAuthorization {
  return { action: "cancel", reason }
}

async function authorizeDelivery(policy: UserSubscriptionPolicy, request: MemberAuthorizeRequest): Promise<MemberAuthorization> {
  const installed = installedWebhooks()
  const context = readAuthorizeContext(request)
  const stored = context?.stored ?? await installed?.endpoints?.find(request.endpoint.id)
  if (!installed || !stored?.sealed) return cancel("the subscription is gone")
  let opened: OpenedSubscription | undefined = context?.opened
  if (!opened) {
    const [error, unsealed] = await unsealSubscription({ ...stored, sealed: stored.sealed }, installed.developmentKey)
    if (error) return cancel("the subscription cannot be opened")
    opened = unsealed
  }
  const { subscription } = opened
  const { body } = request
  if (!body || typeof body !== "object" || !("occurredAt" in body) || !("data" in body)) return cancel("the delivery is missing its event")
  if (!policy.events.includes(request.event) || !acceptsEvent(subscription, request.event, body.occurredAt)) return cancel("the event is outside the active subscription")
  if (!URL.canParse(opened.url) || outsideHosts(new URL(opened.url), policy.trustedHosts)) return cancel("the host is not trusted now")
  const subject = await policy.subject?.({ name: request.event, data: body.data })
  if (subscription.scope.subject && !sameSubject(subscription.scope.subject, subject)) return cancel("the event is outside the scope")
  const allowed = await policy.authorize({ owner: stored.owner, phase: request.phase === "create" ? "send" : request.phase, event: request.event, ...subject ? { subject } : {} })
  if (allowed !== true) return cancel("access was not confirmed")
  const current = await installed.endpoints?.find(stored.id)
  if (current?.sealed !== stored.sealed || current.disabledAt !== null) return cancel("the subscription changed during authorization")
  return { action: "allow", url: opened.url, secret: opened.secret }
}

async function listAllSubscriptions(endpoints: ReturnType<typeof requireMemberEndpoints>["endpoints"], owner?: string, options?: { enabledOnly?: boolean }): Promise<StoredMemberEndpoint[]> {
  const rows: StoredMemberEndpoint[] = []
  let after: { createdAt: number, id: string } | undefined
  for (;;) {
    const page = await endpoints.list({ agent: subscriptionAgent, ...owner === undefined ? {} : { owner }, ...options?.enabledOnly ? { enabledOnly: true } : {}, ...after ? { after } : {} })
    rows.push(...page)
    const last = page.at(-1)
    if (page.length < 500 || !last) return rows
    after = { createdAt: last.createdAt, id: last.id }
  }
}

const subscriptionUnsealConcurrency = 16

async function subscriptionIds(policy: UserSubscriptionPolicy, event: HubPackageEvent): Promise<string[]> {
  const installed = installedWebhooks()
  if (!installed?.endpoints || !policy.events.includes(event.name)) return []
  const subject = await policy.subject?.({ name: event.name, data: event.data })
  const rows = await listAllSubscriptions(installed.endpoints, undefined, { enabledOnly: true })
  const matches: Array<{ endpoint: StoredMemberEndpoint, opened: OpenedSubscription } | undefined> = Array.from({ length: rows.length })
  let cursor = 0
  const worker = async (): Promise<void> => {
    while (cursor < rows.length) {
      const index = cursor++
      const row = rows[index]!
      if (row.disabledAt !== null || !row.sealed || row.agent !== subscriptionAgent) continue
      const [error, opened] = await unsealSubscription({ ...row, sealed: row.sealed }, installed.developmentKey)
      if (error) continue
      const { subscription } = opened
      if (!acceptsEvent(subscription, event.name, event.emittedAt)) continue
      if (subscription.scope.subject && !sameSubject(subscription.scope.subject, subject)) continue
      matches[index] = { endpoint: row, opened }
    }
  }
  await Promise.all(Array.from({ length: Math.min(subscriptionUnsealConcurrency, rows.length) }, worker))
  const ids: string[] = []
  const preloaded = new Map<string, { endpoint: StoredMemberEndpoint, opened: OpenedSubscription }>()
  for (const match of matches) {
    if (!match) continue
    ids.push(match.endpoint.id)
    preloaded.set(match.endpoint.id, match)
  }
  if (preloaded.size > 0) cacheEventSubscriptions(event, preloaded)
  return ids
}

/**
 * Turns on user subscriptions, or off with `undefined`. Call it from a server plugin with the Vite plugin contribution
 * `vitehub: { webhooks: { memberEndpoints: true, events: true, reason } }`. It replaces `configureMemberSubscriptions()`:
 * pass the old policy as `members`.
 */
export function configureUserSubscriptions(policy: UserSubscriptionPolicy | undefined): void {
  if (!policy?.trustedHosts.length) {
    Reflect.set(globalThis, policyKey, undefined)
    configureMemberSubscriptions(policy?.members)
    return
  }
  if (!policy.events.length || policy.events.some(name => !name || name.endsWith(".failed"))) throw webhooksErrors.WEBHOOKS_SUBSCRIPTIONS_CONFIG_INVALID({ problem: "`events` needs exact names and no `*.failed` event" })
  if (policy.trustedHosts.some(host => !/^[a-z0-9.-]+$/i.test(host))) throw webhooksErrors.WEBHOOKS_SUBSCRIPTIONS_CONFIG_INVALID({ problem: "`trustedHosts` needs bare host names" })
  Reflect.set(globalThis, policyKey, policy)
  const { members } = policy
  configureMemberSubscriptions({
    ...members?.trustedHosts ? { trustedHosts: members.trustedHosts } : {},
    authorize: async request => request.endpoint.agent === subscriptionAgent ? await authorizeDelivery(policy, request) : await members?.authorize?.(request) ?? { action: "allow" },
    events: {
      matches: name => policy.events.includes(name) || members?.events?.matches(name) === true,
      endpoints: async event => [...new Set([...await subscriptionIds(policy, event), ...members?.events?.matches(event.name) ? await members.events.endpoints(event) : []])],
    },
  })
}

/** What a user reads about a subscription. Never the URL, the secret, or event data. */
export interface UserSubscription {
  id: string
  name: string
  /** The host of the URL, never the path or the query. */
  host: string
  events: string[]
  scope: SubscriptionMeta["scope"]
  state: SubscriptionMeta["state"]
  verifiedAt: number | null
  /** An admin disabled it. The user cannot enable it. */
  disabled: boolean
  createdAt: number
  updatedAt: number
  last: MemberLastDelivery | null
}

/** What the user may choose from. `enabled` is false when the app has not configured subscriptions. */
export interface UserSubscriptionOptions {
  enabled: boolean
  events: readonly string[]
  hosts: readonly string[]
  limit: number
}

export function userSubscriptionOptions(): UserSubscriptionOptions {
  const policy = userSubscriptionPolicy()
  return { enabled: policy !== undefined, events: policy?.events ?? [], hosts: policy?.trustedHosts ?? [], limit: Math.min(policy?.maxPerUser ?? defaultLimit, maxLimit) }
}

function requirePolicy(): UserSubscriptionPolicy {
  const policy = userSubscriptionPolicy()
  if (!policy) throw webhooksErrors.WEBHOOKS_SUBSCRIPTIONS_OFF()
  return policy
}

function invalid(problem: string): never {
  throw webhooksErrors.WEBHOOKS_SUBSCRIPTION_INVALID({ problem })
}

function requireCaller(caller: MemberCaller | undefined): MemberCaller {
  if (!caller) throw webhooksErrors.WEBHOOKS_SUBSCRIPTION_NO_OWNER()
  return caller
}

async function permitted(policy: UserSubscriptionPolicy, access: UserSubscriptionAccess): Promise<void> {
  let allowed = false
  try {
    allowed = await policy.authorize(access) === true
  }
  catch (error) {
    console.error("[vitehub] The subscription authorization failed.", error)
    invalid("the app could not confirm your access now")
  }
  if (!allowed) throw webhooksErrors.WEBHOOKS_MEMBER_DENIED({ reason: access.subject ? "you cannot read this resource" : "you cannot read this app" })
}

interface Fields {
  name: string
  url: string
  events: string[]
  scope: SubscriptionMeta["scope"]
}

function checkFields(policy: UserSubscriptionPolicy, fields: Fields): void {
  if (!fields.name.trim() || fields.name.length > 120) invalid("the name needs 1 to 120 characters")
  if (!fields.events.length || fields.events.length > 50) invalid("choose at least one event")
  const unknown = fields.events.filter(name => !policy.events.includes(name))
  if (unknown.length) invalid(`the app does not export ${unknown.map(name => JSON.stringify(name)).join(", ")}`)
  const { subject } = fields.scope
  if (subject && (!subject.kind || subject.kind.length > 64 || !subject.id || subject.id.length > 512)) invalid("the scope names a resource that is too long or empty")
}

async function checkUrl(policy: UserSubscriptionPolicy, url: string): Promise<URL> {
  if (typeof url !== "string" || url.length > 2048) invalid("the URL is too long")
  const [refused, checked] = await checkWebhookUrl(url, { hosts: policy.trustedHosts })
  if (refused) throw refused
  return checked
}

function randomToken(bytes: number): string {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(bytes)))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "")
}

interface Opened {
  stored: StoredMemberEndpoint & { sealed: string }
  url: string
  secret: string
  meta: SubscriptionMeta
}

async function openOwned(caller: MemberCaller, id: string): Promise<Opened> {
  const installed = requireMemberEndpoints()
  const stored = await installed.endpoints.find(id)
  if (!stored?.sealed || stored.agent !== subscriptionAgent || !ownsMemberEndpoint(stored, caller)) throw webhooksErrors.WEBHOOKS_ENDPOINT_NOT_FOUND({ match: `the id ${JSON.stringify(id)} among your subscriptions` })
  const [error, opened] = await unsealSubscription({ ...stored, sealed: stored.sealed }, installed.developmentKey)
  if (error) throw error
  return { stored: { ...stored, sealed: stored.sealed }, url: opened.url, secret: opened.secret, meta: opened.subscription }
}

async function openActiveOwned(caller: MemberCaller | undefined, id: string): Promise<Opened> {
  const opened = await openOwned(requireCaller(caller), id)
  if (opened.stored.disabledAt !== null) throw webhooksErrors.WEBHOOKS_ENDPOINT_DISABLED({ id: opened.stored.id })
  return opened
}

async function write(opened: Opened, change: { name?: string, url?: string, secret?: string, meta: SubscriptionMeta }): Promise<Opened> {
  const installed = requireMemberEndpoints()
  const url = change.url ?? opened.url
  const secret = change.secret ?? opened.secret
  const [error, sealed] = await sealEndpoint(opened.stored, { url, secret }, installed.developmentKey, change.meta)
  if (error) throw error
  const stored = await installed.endpoints.replace(opened.stored.id, opened.stored.sealed, { name: change.name ?? opened.stored.name, host: new URL(url).host, sealed, updatedAt: Date.now() })
  if (!stored) return await lost(opened)
  return { stored: { ...stored, sealed }, url, secret, meta: change.meta }
}

async function save(opened: Opened, change: { name?: string, url?: string, secret?: string, meta: SubscriptionMeta }): Promise<UserSubscription> {
  const written = await write(opened, change)
  return view(written.stored, written.meta, null)
}

async function lost(opened: Opened): Promise<never> {
  const now = await requireMemberEndpoints().endpoints.find(opened.stored.id)
  if (!now) throw webhooksErrors.WEBHOOKS_ENDPOINT_NOT_FOUND({ match: `the id ${JSON.stringify(opened.stored.id)} among your subscriptions` })
  if (now.disabledAt !== null) throw webhooksErrors.WEBHOOKS_ENDPOINT_DISABLED({ id: now.id })
  return invalid("the subscription changed while you worked on it, so read it again and retry")
}

function view(stored: StoredMemberEndpoint, meta: SubscriptionMeta, last: MemberLastDelivery | null): UserSubscription {
  return { id: stored.id, name: stored.name, host: stored.host ?? "", events: meta.events, scope: meta.scope, state: meta.state, verifiedAt: meta.verifiedAt ?? null, disabled: stored.disabledAt !== null, createdAt: stored.createdAt, updatedAt: stored.updatedAt, last }
}

/** The subscriptions of the caller, oldest first, and what the app lets them choose. */
export async function listUserSubscriptions(caller: MemberCaller | undefined): Promise<{ options: UserSubscriptionOptions, subscriptions: UserSubscription[] }> {
  const options = userSubscriptionOptions()
  if (!options.enabled || !caller) return { options, subscriptions: [] }
  const installed = requireMemberEndpoints()
  const rows = (await listAllSubscriptions(installed.endpoints, caller.id))
    .filter(row => row.owner === caller.id && row.agent === subscriptionAgent && ownsMemberEndpoint(row, caller))
  const results = await installed.store.memberResults(rows.map(row => `${memberWebhookPrefix}${row.id}`))
  const subscriptions: UserSubscription[] = []
  for (const row of rows) {
    if (!row.sealed) continue
    const [error, opened] = await unsealSubscription({ ...row, sealed: row.sealed }, installed.developmentKey)
    if (!error) subscriptions.push(view(row, opened.subscription, results.get(`${memberWebhookPrefix}${row.id}`) ?? null))
  }
  return { options, subscriptions }
}

/** The input of a create. `scope.subject` limits it to one resource. */
export interface CreateUserSubscriptionInput {
  name: string
  url: string
  events: string[]
  scope?: SubscriptionMeta["scope"]
}

/**
 * Creates an unverified subscription for the caller and returns it with its signing secret, shown only now. Test it, then
 * activate it. It gets no event before that.
 */
export async function createUserSubscription(caller: MemberCaller | undefined, input: CreateUserSubscriptionInput, who: { name?: string } = {}): Promise<{ subscription: UserSubscription, secret: string }> {
  const policy = requirePolicy()
  const owner = requireCaller(caller)
  const fields: Fields = { name: input.name.trim(), url: input.url, events: [...new Set(input.events)], scope: input.scope ?? {} }
  checkFields(policy, fields)
  const url = await checkUrl(policy, fields.url)
  await permitted(policy, { owner: owner.id, phase: "create", ...fields.scope.subject ? { subject: fields.scope.subject } : {} })
  const limit = userSubscriptionOptions().limit
  const installed = requireMemberEndpoints()
  const now = Date.now()
  const id = `whe_${crypto.randomUUID()}`
  const secret = `whsec_${randomToken(32)}`
  const meta: SubscriptionMeta = { events: fields.events, scope: fields.scope, state: "unverified" }
  const [keyError, sealed] = await sealEndpoint({ id, owner: owner.id }, { url: url.href, secret }, installed.developmentKey, meta)
  if (keyError) throw keyError
  const stored: StoredMemberEndpoint = {
    id, owner: owner.id, ownerName: who.name?.trim() || null, ownerEmail: owner.verifiedConsoleEmail ?? null, name: fields.name,
    address: `subscription:${crypto.randomUUID()}`, kind: "url", agent: subscriptionAgent, host: url.host, sealed, disabledAt: null, disabledBy: null, createdAt: now, updatedAt: now,
  }
  if (!await installed.endpoints.insertWithin(stored, limit)) invalid(`you can have ${limit} subscriptions`)
  return { subscription: view(stored, meta, null), secret }
}

/** The fields that an update may change. A new `url`, or `rotateSecret`, sends the subscription back to `unverified`. */
export interface UpdateUserSubscriptionInput {
  id: string
  name?: string
  url?: string
  events?: string[]
  scope?: SubscriptionMeta["scope"]
  rotateSecret?: boolean
}

export async function updateUserSubscription(caller: MemberCaller | undefined, input: UpdateUserSubscriptionInput): Promise<{ subscription: UserSubscription, secret?: string }> {
  const policy = requirePolicy()
  const opened = await openActiveOwned(caller, input.id)
  const fields: Fields = { name: input.name?.trim() ?? opened.stored.name, url: input.url ?? opened.url, events: input.events ? [...new Set(input.events)] : opened.meta.events, scope: input.scope ?? opened.meta.scope }
  checkFields(policy, fields)
  const url = await checkUrl(policy, fields.url)
  await permitted(policy, { owner: opened.stored.owner, phase: "update", ...fields.scope.subject ? { subject: fields.scope.subject } : {} })
  const reverify = url.href !== opened.url || input.rotateSecret === true
  const secret = input.rotateSecret ? `whsec_${randomToken(32)}` : undefined
  const meta: SubscriptionMeta = { ...opened.meta, events: fields.events, scope: fields.scope }
  const subjectChanged = (meta.scope.subject || opened.meta.scope.subject) && !sameSubject(meta.scope.subject, opened.meta.scope.subject)
  if (reverify) {
    meta.state = "unverified"
    delete meta.verifiedAt
    delete meta.activeSince
  }
  else if (meta.state === "active" && (subjectChanged || meta.events.some(name => !opened.meta.events.includes(name)))) {
    meta.activeSince = Date.now()
  }
  const subscription = await save(opened, { name: fields.name, url: url.href, ...secret ? { secret } : {}, meta })
  return { subscription, ...secret ? { secret } : {} }
}

async function hmacHex(secret: string, text: string): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"])
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text)))
}

async function proofMatches(secret: string, challenge: string, proof: string | undefined): Promise<boolean> {
  if (!proof || !/^[0-9a-f]{64}$/i.test(proof.trim())) return false
  const expected = await hmacHex(secret, challenge)
  const given = Uint8Array.from(proof.trim().match(/../g) ?? [], pair => Number.parseInt(pair, 16))
  let difference = 0
  for (const [index, byte] of expected.entries()) difference |= byte ^ (given[index] ?? 0)
  return difference === 0
}

/** The result of a test. `reason` never holds the URL, the path, or the receiver's answer. */
export interface UserSubscriptionTest {
  verified: boolean
  reason?: string
  subscription: UserSubscription
}

/**
 * Posts a short-lived challenge to the URL, signed with the secret, and waits for the receiver to answer 2xx with
 * `x-vitehub-proof`: the hex HMAC-SHA256 of the challenge text, keyed with the secret. A good proof makes the
 * subscription `verified`. It does not activate it.
 */
export async function testUserSubscription(caller: MemberCaller | undefined, id: string): Promise<UserSubscriptionTest> {
  const policy = requirePolicy()
  const opened = await openActiveOwned(caller, id)
  const now = Date.now()
  if (opened.meta.testedAt !== undefined && now - opened.meta.testedAt < challengeGapMs) invalid("wait a few seconds between tests")
  await permitted(policy, { owner: opened.stored.owner, phase: "test", ...opened.meta.scope.subject ? { subject: opened.meta.scope.subject } : {} })
  const claimed = await write(opened, { meta: { ...opened.meta, testedAt: now } })
  const challenge = randomToken(24)
  const body = JSON.stringify({ type: "webhooks.verification", challenge, expiresAt: now + webhookTimeoutMs })
  const [refused, resolved] = await resolveWebhookUrl(opened.url, { hosts: policy.trustedHosts })
  let verified = false
  let reason: string | undefined
  if (refused) reason = "the URL is not allowed now"
  else {
    try {
      const signed = await signWebhook(body, { provider: "github", secret: opened.secret })
      const headers = { ...signed, "content-type": "application/json", "user-agent": "ViteHub-Webhooks", "x-vitehub-event": "webhooks.verification", "x-vitehub-delivery": `chl_${crypto.randomUUID()}` }
      const answer = await postOnce(resolved, body, headers, AbortSignal.timeout(webhookTimeoutMs))
      if (answer.status < 200 || answer.status >= 300) reason = `the receiver answered HTTP ${answer.status}`
      else if (!await proofMatches(opened.secret, challenge, answer.proof)) reason = `the receiver did not send a valid ${webhookProofHeader}`
      else verified = true
    }
    catch {
      reason = "the receiver did not answer in time"
    }
  }
  const state = verified && claimed.meta.state === "unverified" ? "verified" : claimed.meta.state
  return { verified, ...reason ? { reason } : {}, subscription: await save(claimed, { meta: { ...claimed.meta, state, ...verified ? { verifiedAt: now } : {} } }) }
}

async function move(caller: MemberCaller | undefined, id: string, from: SubscriptionMeta["state"], to: SubscriptionMeta["state"], phase: UserSubscriptionPhase | undefined, problem: string): Promise<UserSubscription> {
  const policy = requirePolicy()
  const opened = await openActiveOwned(caller, id)
  if (opened.meta.state !== from) invalid(problem)
  if (phase) await permitted(policy, { owner: opened.stored.owner, phase, ...opened.meta.scope.subject ? { subject: opened.meta.scope.subject } : {} })
  return await save(opened, { meta: { ...opened.meta, state: to, ...to === "active" ? { activeSince: Date.now() } : {} } })
}

/** Makes a verified subscription active, so it gets events. The app checks the access again. */
export const activateUserSubscription = (caller: MemberCaller | undefined, id: string) => move(caller, id, "verified", "active", "activate", "test the URL and get a valid proof before you activate")

/** Stops events and keeps the proof. */
export const pauseUserSubscription = (caller: MemberCaller | undefined, id: string) => move(caller, id, "active", "paused", undefined, "only an active subscription can pause")

/** Starts a paused subscription again. The app checks the access again. */
export const resumeUserSubscription = (caller: MemberCaller | undefined, id: string) => move(caller, id, "paused", "active", "resume", "only a paused subscription can resume")

/** Removes the subscription. Its waiting deliveries are cancelled when they come due. */
export async function deleteUserSubscription(caller: MemberCaller | undefined, id: string): Promise<{ id: string }> {
  const opened = await openOwned(requireCaller(caller), id)
  const removed = await requireMemberEndpoints().endpoints.remove(opened.stored.owner, opened.stored.id)
  if (!removed) throw webhooksErrors.WEBHOOKS_ENDPOINT_NOT_FOUND({ match: `the id ${JSON.stringify(id)}` })
  return { id }
}

/** The deliveries to one subscription of the caller, newest first, with no body. */
export async function listUserSubscriptionDeliveries(caller: MemberCaller | undefined, input: { id: string, limit?: number, before?: { createdAt: number, id: string } }): Promise<WebhookDelivery[]> {
  const opened = await openOwned(requireCaller(caller), input.id)
  const [error, found] = await listMemberDeliveries(opened.stored.owner, { endpointId: opened.stored.id, ...input.limit ? { limit: input.limit } : {}, ...input.before ? { before: input.before } : {} })
  if (error) throw error
  return (found?.deliveries ?? []).map(delivery => ({ ...delivery, body: null }))
}
