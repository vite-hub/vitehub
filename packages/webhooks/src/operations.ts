import { defineOperation } from "@vite-hub/internal/operations"
import * as v from "valibot"

import { webhooksErrors } from "./errors.ts"

import type { AnyOperation, OperationDefinition, OperationInit, OperationRunContext } from "@vite-hub/internal/operations"
import type { Result } from "@vite-hub/runtime"
import type { ListMemberEndpointsOptions, ListWebhookDeliveriesOptions, MemberEndpoint, WebhookDelivery } from "./database.ts"
import type { MemberEndpointWithLastDelivery, SendToMemberEndpointResult } from "./members.ts"
import type { MemberCaller, SendWebhookResult, WebhookInfo } from "./runtime.ts"
import type { UserSubscription, UserSubscriptionOptions, UserSubscriptionTest } from "./user-subscriptions.ts"

const runtime = () => import("./runtime.ts")
const members = () => import("./members.ts")
const subscriptions = () => import("./user-subscriptions.ts")

const statuses: Readonly<Record<string, number>> = {
  WEBHOOKS_BODY_INVALID: 400,
  WEBHOOKS_DATABASE_MISSING: 409,
  WEBHOOKS_DELIVERY_ACTIVE: 409,
  WEBHOOKS_DELIVERY_NOT_FOUND: 404,
  WEBHOOKS_DELIVERY_NOT_OWNER: 403,
  WEBHOOKS_DELIVERY_NOT_PENDING: 409,
  WEBHOOKS_ENDPOINT_DISABLED: 409,
  WEBHOOKS_ENDPOINT_NOT_FOUND: 404,
  WEBHOOKS_ENDPOINTS_OFF: 409,
  WEBHOOKS_KEY_INVALID: 409,
  WEBHOOKS_KEY_UNSET: 409,
  WEBHOOKS_NOT_FOUND: 404,
  WEBHOOKS_NOT_INSTALLED: 409,
  WEBHOOKS_SECRET_UNSET: 409,
  WEBHOOKS_MEMBER_DENIED: 403,
  WEBHOOKS_STORE_FAILED: 500,
  WEBHOOKS_SUBSCRIPTION_INVALID: 400,
  WEBHOOKS_SUBSCRIPTION_NO_OWNER: 403,
  WEBHOOKS_SUBSCRIPTIONS_OFF: 409,
  WEBHOOKS_URL_INVALID: 409,
  WEBHOOKS_URL_REFUSED: 400,
  WEBHOOKS_URL_UNSET: 409,
  WEBHOOKS_WAKE_FAILED: 502,
}

function failure(error: unknown): unknown {
  return webhooksErrors.is(error) ? Object.assign(error, { status: statuses[error.code] ?? 500 }) : error
}

async function unwrap<T>(run: () => Promise<Result<T, string>>): Promise<T> {
  let result: Result<T, string>
  try {
    result = await run()
  }
  catch (error) {
    throw failure(error)
  }
  if (result[0]) throw failure(result[0])
  return result[1]
}

function defineWebhooksOperation<Input, Output>(definition: Omit<OperationInit<Input, Output> & { name: string }, "section" | "user">, options: { user?: true } = {}): OperationDefinition<Input, Output> {
  return defineOperation({ ...definition, section: "webhooks", ...options.user ? {} : { user: false as const } })
}

async function memberCaller(context: OperationRunContext): Promise<MemberCaller | undefined> {
  const { request, user } = context.app
  if (!user || context.app.access.via === "cli" || context.app.surface === "cli") return undefined
  if (context.app.access.via !== "console") return { id: user.id }
  const email = user.email?.trim().toLowerCase()
  if (!request || user.emailVerified !== true || !email) return undefined
  const id = await (await runtime()).installedWebhooks()?.resolveVerifiedOwner?.(email, request)
  return id ? { id, verifiedConsoleEmail: email } : undefined
}

/**
 * One member endpoint, as `webhooks.endpoints` lists it for admins: no URL, no secret, and no email. `mine` is true
 * when the caller owns it, so the Console shows Redeliver only on the caller's own deliveries.
 */
export type MemberEndpointRow = Omit<MemberEndpointWithLastDelivery, "ownerEmail"> & { mine: boolean }

/** What the Disable and Enable operations return. */
export type MemberEndpointChange = Pick<MemberEndpoint, "id" | "owner" | "disabledAt" | "disabledBy">

function endpointChange(endpoint: MemberEndpoint): MemberEndpointChange {
  return { id: endpoint.id, owner: endpoint.owner, disabledAt: endpoint.disabledAt, disabledBy: endpoint.disabledBy }
}

function personLabel(context: OperationRunContext): string {
  const { user } = context.app
  if (!user) return context.app.surface === "cli" ? "the CLI" : "an admin"
  return [user.name, user.email].find((value): value is string => typeof value === "string" && value.trim() !== "") ?? user.id
}

const webhookName = v.pipe(v.string(), v.minLength(1), v.description("The webhook name, the file name of server/webhooks/<name>.ts."))
const deliveryId = v.pipe(v.string(), v.minLength(1), v.description("The delivery id, such as whd_..."))
const limit = v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(500), v.description("At most this many, from 1 to 500. Default: 100.")))

const list = defineWebhooksOperation<Record<string, never>, WebhookInfo[]>({
  cli: { default: true },
  description: "List the webhooks of the app: the names of their URL and secret variables, whether each is set, the URL host, the signature, and the debounce. Never the URL path, the query, or the secret.",
  input: v.strictObject({}),
  kind: "read",
  mcp: { catalog: true },
  name: "webhooks.list",
  run: async () => {
    const { listWebhooks } = await runtime()
    try {
      return listWebhooks()
    }
    catch (error) {
      throw failure(error)
    }
  },
})

const deliveries = defineWebhooksOperation<ListWebhookDeliveriesOptions, WebhookDelivery[]>({
  description: "List webhook deliveries, newest first, with their state, attempts, last status, and last error. A member delivery names its endpoint as @<endpoint id>; owner lists the member's deliveries across endpoint reconnections.",
  input: v.strictObject({
    webhook: v.optional(v.pipe(v.string(), v.minLength(1), v.description("The webhook name, or @<endpoint id> for a member endpoint."))),
    owner: v.optional(v.pipe(v.string(), v.minLength(1), v.description("The member who owns the endpoint, such as the Auth user id."))),
    state: v.optional(v.picklist(["pending", "sending", "sent", "dead", "cancelled"])),
    limit,
    before: v.optional(v.pipe(v.strictObject({ createdAt: v.number(), id: v.string() }), v.description("The createdAt and id of the last delivery of the previous page."))),
  }),
  kind: "read",
  mcp: { catalog: true },
  name: "webhooks.deliveries",
  run: async input => unwrap(async () => (await runtime()).listWebhookDeliveries(input)),
})

const pending = defineWebhooksOperation<{ webhook?: string, limit?: number }, WebhookDelivery[]>({
  description: "List the pending webhook deliveries, the soonest due first: the debounce timers that wait now.",
  input: v.strictObject({ webhook: v.optional(webhookName), limit }),
  kind: "read",
  mcp: { catalog: true },
  name: "webhooks.pending",
  run: async input => unwrap(async () => (await runtime()).listPendingWebhookDeliveries(input)),
})

const get = defineWebhooksOperation<{ id: string }, WebhookDelivery>({
  cli: { positional: ["id"] },
  description: "Show one webhook delivery with its body.",
  input: v.strictObject({ id: deliveryId }),
  kind: "read",
  mcp: { catalog: true },
  name: "webhooks.get",
  run: async input => unwrap(async () => (await runtime()).getWebhookDelivery(input.id)),
})

const test = defineWebhooksOperation<{ name: string, body?: unknown }, SendWebhookResult>({
  cli: { positional: ["name"] },
  description: "Send a test delivery to a webhook now, without its debounce, with the event webhooks.test. The body is a JSON value; the default is { test: true, webhook: <name> }.",
  input: v.strictObject({ name: webhookName, body: v.optional(v.unknown()) }),
  kind: "write",
  mcp: { catalog: true },
  name: "webhooks.test",
  run: async input => unwrap(async () => (await runtime()).testWebhook(input.name, input.body === undefined ? {} : { body: input.body })),
  report: (_output, input) => `Sent a test delivery to the webhook ${input.name}.`,
})

const flush = defineWebhooksOperation<{ id: string }, WebhookDelivery>({
  cli: { positional: ["id"] },
  description: "Deliver a pending webhook delivery now, without the rest of its debounce. A member delivery goes out only for the member who owns its endpoint.",
  input: v.strictObject({ id: deliveryId }),
  kind: "write",
  mcp: { catalog: true },
  name: "webhooks.flush",
  report: (_output, input) => `Delivered the webhook delivery ${input.id}.`,
  run: async (input, ctx) => unwrap(async () => (await runtime()).flushWebhookDelivery(input.id, { resolveCaller: () => memberCaller(ctx) })),
}, { user: true })

const cancel = defineWebhooksOperation<{ id: string }, WebhookDelivery>({
  cli: { positional: ["id"] },
  description: "Cancel a pending webhook delivery, so it is never sent.",
  input: v.strictObject({ id: deliveryId }),
  kind: "write",
  mcp: { catalog: true },
  name: "webhooks.cancel",
  run: async input => unwrap(async () => (await runtime()).cancelWebhookDelivery(input.id)),
  report: (_output, input) => `Cancelled the webhook delivery ${input.id}.`,
})

const redeliver = defineWebhooksOperation<{ id: string, subscriptionId?: string }, SendWebhookResult | SendToMemberEndpointResult>({
  cli: { positional: ["id"] },
  description: "Send a sent, dead, or cancelled webhook delivery again now, as a new delivery with the same body and event. A member delivery goes out again only for the member who owns its endpoint; anyone else gets 403.",
  input: v.strictObject({ id: deliveryId, subscriptionId: v.optional(v.pipe(v.string(), v.minLength(1), v.description("For a personal subscription, pass its id as well as the delivery id."))) }),
  scope: input => input.subscriptionId ? "personal" : undefined,
  kind: "write",
  mcp: { catalog: true },
  name: "webhooks.redeliver",
  report: (_output, input) => `Sent the webhook delivery ${input.id} again.`,
  run: async (input, ctx) => unwrap(async () => (await runtime()).redeliverWebhookDelivery(input.id, { resolveCaller: () => memberCaller(ctx), subscriptionId: input.subscriptionId })),
}, { user: true })

const endpointId = v.pipe(v.string(), v.minLength(1), v.description("The member endpoint id, such as whe_..."))

const endpoints = defineWebhooksOperation<ListMemberEndpointsOptions, MemberEndpointRow[]>({
  description: "List the member endpoints, where each member's agent gets their sends: the owner, the agent, the URL host, and the newest delivery. Never the URL path, the query, the secret, or the owner's email.",
  input: v.strictObject({
    limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(500), v.description("Page size, from 1 to 500. Default: 500."))),
    after: v.optional(v.pipe(v.strictObject({ createdAt: v.number(), id: endpointId }), v.description("The createdAt and id of the last endpoint of the previous page."))),
  }),
  kind: "read",
  mcp: { catalog: true },
  name: "webhooks.endpoints",
  run: async (input, ctx) => {
    const { listMemberEndpoints } = await members()
    const { ownsMemberEndpoint } = await runtime()
    const rows = await unwrap(async () => listMemberEndpoints(input))
    const caller = await memberCaller(ctx)
    return rows.map(({ ownerEmail, ...row }) => ({ ...row, mine: ownsMemberEndpoint({ owner: row.owner, ownerEmail }, caller) }))
  },
}, { user: true })

const disableEndpoint = defineWebhooksOperation<{ id: string }, MemberEndpointChange>({
  cli: { positional: ["id"] },
  description: "Disable a member endpoint, so the member's sends stop until an admin enables it or the member connects again.",
  input: v.strictObject({ id: endpointId }),
  kind: "write",
  mcp: { catalog: true },
  name: "webhooks.disable-endpoint",
  report: (_output, input) => `Disabled the member endpoint ${input.id}.`,
  run: async (input, ctx) => endpointChange(await unwrap(async () => (await members()).disableMemberEndpoint(input.id, { by: personLabel(ctx) }))),
}, { user: true })

const enableEndpoint = defineWebhooksOperation<{ id: string }, MemberEndpointChange>({
  cli: { positional: ["id"] },
  description: "Enable a member endpoint that an admin disabled, so the member's sends go out again.",
  input: v.strictObject({ id: endpointId }),
  kind: "write",
  mcp: { catalog: true },
  name: "webhooks.enable-endpoint",
  run: async input => endpointChange(await unwrap(async () => (await members()).enableMemberEndpoint(input.id))),
  report: (_output, input) => `Enabled the member endpoint ${input.id}.`,
})

async function mine<T>(run: (caller: MemberCaller | undefined, context: OperationRunContext) => Promise<T>, context: OperationRunContext): Promise<T> {
  try {
    return await run(await memberCaller(context), context)
  }
  catch (error) {
    throw failure(error)
  }
}

const subscriptionId = v.pipe(v.string(), v.minLength(1), v.description("The subscription id, such as whe_..."))
const subscriptionEvents = v.pipe(v.array(v.pipe(v.string(), v.minLength(1), v.maxLength(120))), v.minLength(1), v.maxLength(50), v.description("The exported events to send, by exact name. `webhooks.subscriptions` lists them."))
const subscriptionScope = v.pipe(v.strictObject({
  subject: v.optional(v.pipe(v.strictObject({ kind: v.pipe(v.string(), v.minLength(1), v.maxLength(64)), id: v.pipe(v.string(), v.minLength(1), v.maxLength(512)) }), v.description("Only events about this resource, such as { kind: \"page\", id: \"/guide\" } for a comments page."))),
}), v.description("Without a subject, the subscription covers every resource that you may read."))
const subscriptionName = v.pipe(v.string(), v.minLength(1), v.maxLength(120))
const subscriptionUrl = v.pipe(v.string(), v.minLength(1), v.maxLength(2048), v.description("An https URL on a host that the app trusts. It is never shown again."))

function defineSubscriptionOperation<Input, Output>(definition: Omit<OperationInit<Input, Output> & { name: string }, "section" | "user" | "scope">): OperationDefinition<Input, Output> {
  return defineWebhooksOperation({ ...definition, scope: () => "personal" }, { user: true })
}

const subscriptionsList = defineSubscriptionOperation<Record<string, never>, { options: UserSubscriptionOptions, subscriptions: UserSubscription[] }>({
  description: "List your own event subscriptions and what the app lets you choose: the exported events, the trusted hosts, and your limit. Never a URL, a secret, or event data. Only the signed-in app user sees their own.",
  input: v.strictObject({}),
  kind: "read",
  mcp: { catalog: true },
  name: "webhooks.subscriptions",
  run: async (_input, ctx) => mine(async caller => (await subscriptions()).listUserSubscriptions(caller), ctx),
})

const subscriptionCreate = defineSubscriptionOperation<{ name: string, url: string, events: string[], scope?: { subject?: { kind: string, id: string } } }, { subscription: UserSubscription, secret: string }>({
  description: "Create your own event subscription, not yet active. It returns the signing secret once. Then run webhooks.subscription-test, and webhooks.subscription-activate. The owner is you, never an input.",
  input: v.strictObject({ name: subscriptionName, url: subscriptionUrl, events: subscriptionEvents, scope: v.optional(subscriptionScope) }),
  kind: "write",
  mcp: { catalog: true },
  name: "webhooks.subscription-create",
  run: async (input, ctx) => mine(async caller => (await subscriptions()).createUserSubscription(caller, input, ctx.app.user?.name ? { name: ctx.app.user.name } : {}), ctx),
  report: () => "Created the subscription. Copy the signing secret now: it is shown once.",
})

const subscriptionUpdate = defineSubscriptionOperation<{ id: string, name?: string, url?: string, events?: string[], scope?: { subject?: { kind: string, id: string } }, rotateSecret?: boolean }, { subscription: UserSubscription, secret?: string }>({
  description: "Change one of your subscriptions. A new URL, or rotateSecret, makes it unverified and stops its events until you test and activate it again. A rotated secret is returned once.",
  input: v.strictObject({ id: subscriptionId, name: v.optional(subscriptionName), url: v.optional(subscriptionUrl), events: v.optional(subscriptionEvents), scope: v.optional(subscriptionScope), rotateSecret: v.optional(v.boolean()) }),
  kind: "write",
  mcp: { catalog: true },
  name: "webhooks.subscription-update",
  run: async (input, ctx) => mine(async caller => (await subscriptions()).updateUserSubscription(caller, input), ctx),
  report: (_output, input) => `Changed the subscription ${input.id}.`,
})

const subscriptionTest = defineSubscriptionOperation<{ id: string }, UserSubscriptionTest>({
  description: "Send a short-lived signed challenge to the URL of one of your subscriptions. The receiver answers 2xx with the header x-vitehub-proof: the hex HMAC-SHA256 of the challenge, keyed with the secret. A valid proof verifies it. It does not activate it.",
  input: v.strictObject({ id: subscriptionId }),
  kind: "write",
  mcp: { catalog: true },
  name: "webhooks.subscription-test",
  run: async (input, ctx) => mine(async caller => (await subscriptions()).testUserSubscription(caller, input.id), ctx),
  report: (_output, input) => `Sent a test challenge to the subscription ${input.id}.`,
})

const subscriptionActivate = defineSubscriptionOperation<{ id: string }, UserSubscription>({
  description: "Activate a verified subscription of yours, so it gets its events. The app checks your access again.",
  input: v.strictObject({ id: subscriptionId }),
  kind: "write",
  mcp: { catalog: true },
  name: "webhooks.subscription-activate",
  run: async (input, ctx) => mine(async caller => (await subscriptions()).activateUserSubscription(caller, input.id), ctx),
  report: (_output, input) => `Activated the subscription ${input.id}.`,
})

const subscriptionPause = defineSubscriptionOperation<{ id: string }, UserSubscription>({
  description: "Pause an active subscription of yours. It keeps its proof and gets no events.",
  input: v.strictObject({ id: subscriptionId }),
  kind: "write",
  mcp: { catalog: true },
  name: "webhooks.subscription-pause",
  run: async (input, ctx) => mine(async caller => (await subscriptions()).pauseUserSubscription(caller, input.id), ctx),
  report: (_output, input) => `Paused the subscription ${input.id}.`,
})

const subscriptionResume = defineSubscriptionOperation<{ id: string }, UserSubscription>({
  description: "Resume a paused subscription of yours. The app checks your access again.",
  input: v.strictObject({ id: subscriptionId }),
  kind: "write",
  mcp: { catalog: true },
  name: "webhooks.subscription-resume",
  run: async (input, ctx) => mine(async caller => (await subscriptions()).resumeUserSubscription(caller, input.id), ctx),
  report: (_output, input) => `Resumed the subscription ${input.id}.`,
})

const subscriptionDelete = defineSubscriptionOperation<{ id: string }, { id: string }>({
  description: "Delete one of your subscriptions. Its waiting deliveries are cancelled.",
  input: v.strictObject({ id: subscriptionId }),
  kind: "destructive",
  mcp: { catalog: true },
  name: "webhooks.subscription-delete",
  run: async (input, ctx) => mine(async caller => (await subscriptions()).deleteUserSubscription(caller, input.id), ctx),
  report: (_output, input) => `Deleted the subscription ${input.id}.`,
})

const subscriptionDeliveries = defineSubscriptionOperation<{ id: string, limit?: number, before?: { createdAt: number, id: string } }, WebhookDelivery[]>({
  description: "List the deliveries to one of your subscriptions, newest first, with state, attempts, and last status, never the body. Redeliver one with webhooks.redeliver using the subscriptionId and delivery id.",
  input: v.strictObject({ id: subscriptionId, limit, before: v.optional(v.pipe(v.strictObject({ createdAt: v.number(), id: v.string() }), v.description("The createdAt and id of the last delivery of the previous page."))) }),
  kind: "read",
  mcp: { catalog: true },
  name: "webhooks.subscription-deliveries",
  run: async (input, ctx) => mine(async caller => (await subscriptions()).listUserSubscriptionDeliveries(caller, input), ctx),
})

/**
 * The `webhooks.*` operations. The Console, `vitehub webhooks`, and MCP run them on the app's operation RPC, `POST
 * /_vitehub/rpc/<operation>`.
 */
export const webhooksOperations: readonly AnyOperation[] = [list, deliveries, pending, get, test, flush, cancel, redeliver, endpoints, disableEndpoint, enableEndpoint, subscriptionsList, subscriptionCreate, subscriptionUpdate, subscriptionTest, subscriptionActivate, subscriptionPause, subscriptionResume, subscriptionDelete, subscriptionDeliveries]
