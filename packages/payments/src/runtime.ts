/**
 * The runtime of Payments: `checkout()`, `get()`, the webhook route, and in development the local pay page. A
 * completion event marks the order paid and claims it in one statement, then runs `onPaid` while the request waits. The
 * route answers 200 only when the order is fulfilled or refunded. When `onPaid` throws, when another claim holds the
 * order or took it after the lease ended, or when the process stops, Stripe gets no 200 and sends the event again, so
 * Stripe's retries deliver `onPaid` with the Database alone and no Queue or Schedule. A paid session in another
 * currency, which Adaptive Pricing gives on Stripe API versions before 2025-03-31, gets 200 and no `onPaid`: the order
 * stays open with the reason in `lastError`, and offers no checkout URL, so the payer cannot pay again. The local pay
 * page calls the same completion code with a session that it builds itself, with no signed event, and exists only when
 * the generated handler passes `local` on a development server. Its URL carries the return URLs, so a reload of the
 * development server between checkout and Pay keeps them. The first `onPaid` run of an order that throws sends
 * `payment.failed` to the listeners, such as Webhooks; later runs of the same order do not.
 */
import { verifyViteHubStripeSignature } from "@vite-hub/internal/secret"
import { logFailure } from "@vite-hub/internal/runtime/request-log"
import { emitRunFailed, toRunFailedError } from "@vite-hub/runtime/internal/run-failed"
import { registerViteHubUserData } from "@vite-hub/internal/runtime/user-data"

import { createPaymentsStore, paymentsClaimMs } from "./database.ts"
import { isPaymentsDefinition } from "./define.ts"
import { paymentsErrors } from "./errors.ts"
import { formatAmount } from "./money.ts"
import { readServerEnv } from "./server-env.ts"
import { createStripeSession, parseStripeEvent, readStripeSessionState, sessionEmail, sessionPaymentIntent } from "./stripe.ts"
import { paymentsTableNames } from "./table-names.ts"

import type { CheckoutPayer, PaymentRecord, PaymentsDatabase, PaymentsStore } from "./database.ts"
import type { StripeCheckoutSession, StripeEvent } from "./stripe.ts"
import type { Result, ResultError } from "@vite-hub/runtime"

import type { Checkout, CheckoutInput, Payment, PaymentsDefinition, PaymentStatus } from "./types.ts"

export interface PaymentsRuntimeOptions {
  /** The default export of `server/payments.ts`. */
  definition: unknown
  useDatabase: (name?: string) => { db: PaymentsDatabase }
  /** The route below the app base, such as `/_vitehub/payments`. */
  route?: string
  /** A development server: without a Stripe secret key, `checkout()` sends the payer to the local pay page. */
  local?: boolean
  fetch?: typeof fetch
  now?: () => number
  claimMs?: number
}

export interface PaymentsRuntime {
  checkout: (input: CheckoutInput) => Promise<Result<Checkout>>
  get: (order: string) => Promise<Result<Payment>>
  list: (options?: { status?: PaymentStatus, limit?: number }) => Promise<Payment[]>
  /** Runs `onPaid` now for a paid order that no claim holds. A fulfilled order returns unchanged. An open, failed, held, or refunded order is an error: a refunded order never runs `onPaid` again. */
  retry: (order: string) => Promise<Result<Payment>>
  fetch: (request: Request) => Promise<Response>
  registerUserData: (app: unknown) => void
}

const installedKey = Symbol.for("vitehub.payments.installed")
// SAFETY: The slot is shared through globalThis, because the app's `vite-hub/payments` import and the generated handler can load two copies of this module.
const scope = globalThis as typeof globalThis & { [installedKey]?: PaymentsRuntime }

export function installedPayments(): PaymentsRuntime | undefined {
  return scope[installedKey]
}

const secretKeyEnv = "STRIPE_SECRET_KEY"
const webhookSecretEnv = "STRIPE_WEBHOOK_SECRET"
const fail = (error: ResultError): [ResultError, undefined] => [error, undefined]
const ok = <T>(value: T): Result<T> => [undefined, value]

function failed(error: unknown): [ResultError, undefined] {
  if (paymentsErrors.is(error)) return fail(error)
  throw error
}

const forgottenUserError = "onPaid failed. The user of this order was deleted, so the error message is not sent."
const currencyPattern = /^[a-z]{3}$/
const paidStatuses = new Set<PaymentStatus>(["paid", "fulfilled", "refunded"])
const webProtocols = new Set(["http:", "https:"])

function json(status: number, body: Record<string, unknown>): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } })
}

function inputIssue(input: CheckoutInput): string | undefined {
  if (typeof input?.order !== "string" || !input.order || input.order.length > 200) return "`order` must be a string of 1 to 200 characters."
  if (!Number.isSafeInteger(input.amount) || input.amount < 0) return "`amount` must be a whole number of 0 or more, in the smallest currency unit."
  if (typeof input.currency !== "string" || !currencyPattern.test(input.currency.toLowerCase())) return "`currency` must be a three-letter ISO 4217 code, such as `eur`."
  if (typeof input.name !== "string" || !input.name.trim()) return "`name` must be the line that the payer sees."
  for (const key of ["successUrl", "cancelUrl"] as const) {
    if (typeof input[key] !== "string" || !URL.canParse(input[key])) return `\`${key}\` must be an absolute URL.`
  }
  return undefined
}

async function sessionHash(value: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)))
  return Array.from(digest.slice(0, 12), byte => byte.toString(16).padStart(2, "0")).join("")
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`)
}

function localPage(row: PaymentRecord, action: string): string {
  const price = formatAmount(row.amount, row.currency)
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Local payment</title></head>
<body style="font-family:system-ui;max-width:28rem;margin:4rem auto;padding:0 1rem">
<p>Local payment. Stripe is not called, and no money moves.</p>
<h1>${escapeHtml(row.name)}</h1><p>${escapeHtml(price)}, order ${escapeHtml(row.order)}, status ${row.status}</p>
<form method="post" action="${escapeHtml(action)}"><button name="action" value="pay">Pay</button> <button name="action" value="cancel">Cancel</button></form>
</body></html>`
}

export function createPaymentsRuntime(options: PaymentsRuntimeOptions): PaymentsRuntime {
  if (!isPaymentsDefinition(options.definition)) throw paymentsErrors.PAYMENTS_DEFINITION_INVALID({ message: "`server/payments.ts` must default-export `definePayments({ provider, onPaid })`." })
  const definition: PaymentsDefinition = options.definition
  const { onPaid } = definition.options
  const route = options.route ?? "/_vitehub/payments"
  const now = options.now ?? Date.now
  const claimMs = options.claimMs ?? paymentsClaimMs
  const store: PaymentsStore = createPaymentsStore(() => options.useDatabase().db)

  /** Stripe gets the payer fields of this call, not those of the row, so a call after a refused session can correct them. */
  async function createSession(row: PaymentRecord, payer: CheckoutPayer, input: CheckoutInput) {
    const secretKey = readServerEnv(secretKeyEnv)
    if (secretKey) {
      return await createStripeSession(secretKey, { ...row, ...payer, attempt: row.checkoutAttempt, successUrl: input.successUrl, cancelUrl: input.cancelUrl, params: input.stripe }, options.fetch)
    }
    if (!options.local) throw paymentsErrors.PAYMENTS_NOT_CONFIGURED({ variable: secretKeyEnv })
    for (const key of ["successUrl", "cancelUrl"] as const) {
      if (!webProtocols.has(new URL(input[key]).protocol)) throw paymentsErrors.PAYMENTS_INPUT_INVALID({ message: `\`${key}\` must be an http or https URL for a local payment.` })
    }
    const id = `cs_local_${await sessionHash(`${row.order}:${row.checkoutAttempt}`)}`
    const returns = new URLSearchParams({ success: input.successUrl.replaceAll("{CHECKOUT_SESSION_ID}", id), cancel: input.cancelUrl })
    return { id, url: new URL(`${route}/local/${id}?${returns}`, input.successUrl).href, expiresAt: now() + 86_400_000 }
  }

  /** The clock can be wrong and an event can be late, so only Stripe can say that a session expired. A local session has no Stripe. */
  async function sessionState(session: string): Promise<"complete" | "expired" | "open"> {
    if (session.startsWith("cs_local_")) return "expired"
    const secretKey = readServerEnv(secretKeyEnv)
    if (!secretKey) throw paymentsErrors.PAYMENTS_NOT_CONFIGURED({ variable: secretKeyEnv })
    return await readStripeSessionState(secretKey, session, options.fetch)
  }

  async function checkout(input: CheckoutInput): Promise<Result<Checkout>> {
    const issue = inputIssue(input)
    if (issue) return fail(paymentsErrors.PAYMENTS_INPUT_INVALID({ message: issue }))
    const currency = input.currency.toLowerCase()
    const payer: CheckoutPayer = { name: input.name.trim(), email: input.email ?? null, user: input.user ?? null }
    try {
      await store.open({ order: input.order, amount: input.amount, currency, ...payer }, now())
      for (let round = 0; round < 4; round++) {
        const row = await store.get(input.order)
        if (!row) break
        if (paidStatuses.has(row.status)) return fail(paymentsErrors.PAYMENTS_ALREADY_PAID({ order: row.order }))
        if (row.amount !== input.amount || row.currency !== currency) return fail(paymentsErrors.PAYMENTS_ORDER_CHANGED({ order: row.order }))
        if (row.status === "failed") {
          await store.reopen(row.order, row.checkoutAttempt, now())
          continue
        }
        if (row.session) {
          if (!row.sessionUrl) return fail(paymentsErrors.PAYMENTS_PROCESSING({ order: row.order }))
          if (row.sessionExpiresAt !== null && row.sessionExpiresAt <= now()) {
            const state = await sessionState(row.session)
            if (state === "complete") {
              await store.processing(row.session, now())
              return fail(paymentsErrors.PAYMENTS_PROCESSING({ order: row.order }))
            }
            if (state === "expired") {
              await store.reopen(row.order, row.checkoutAttempt, now())
              continue
            }
          }
          return ok({ url: row.sessionUrl, session: row.session })
        }
        const session = await createSession(row, payer, input)
        if (await store.setSession(row.order, row.checkoutAttempt, session, payer, now())) return ok({ url: session.url, session: session.id })
      }
      return fail(paymentsErrors.PAYMENTS_STORE_FAILED({ action: "start a checkout: the order changed during the call" }))
    }
    catch (error) {
      return failed(error)
    }
  }

  /**
   * `lost`: the lease ended while `onPaid` ran, and another run took the order, so this run cannot mark it fulfilled. It
   * is `done` only when the order is fulfilled or refunded.
   */
  async function runOnPaid(row: PaymentRecord, token: string): Promise<{ outcome: "done" | "lost" } | { outcome: "threw", error: unknown }> {
    try {
      await onPaid({ ...publicPayment(row), paidAmount: row.paidAmount ?? row.amount })
    }
    catch (error) {
      await store.release(row.order, token, error instanceof Error ? error.message : String(error), now())
      logFailure({ error, field: "payments", fields: { order: row.order, attempt: row.attempts }, message: "onPaid failed. Stripe sends the event again." }, () => console.error("[vitehub] payments: onPaid failed for an order. Stripe sends the event again.", error))
      // A run that crashed stores no error, so the next run that throws still alerts. A deleted user has no stored error either.
      if (row.attempts === 1 || (row.lastError === null && row.forgottenAt === null)) {
        const failure = toRunFailedError(error)
        const current = await store.get(row.order).catch(() => undefined)
        await emitRunFailed({ event: "payment.failed", order: row.order, error: current?.forgottenAt === null ? failure : { ...failure, message: forgottenUserError }, failedAt: new Date(now()).toISOString() })
      }
      return { outcome: "threw", error }
    }
    if (await store.finish(row.order, token, now())) return { outcome: "done" }
    const current = await store.get(row.order)
    if (current?.status === "fulfilled" || current?.status === "refunded") return { outcome: "done" }
    console.error(`[vitehub] payments: onPaid of order ${JSON.stringify(row.order)} returned after its ${claimMs / 60_000}-minute claim ended, and another run took the order. It stays paid.`)
    return { outcome: "lost" }
  }

  async function complete(session: StripeCheckoutSession): Promise<Response> {
    const row = await store.bySession(session.id)
    if (!row) return json(200, { received: true, ignored: "unknown session" })
    if (session.currency && session.currency.toLowerCase() !== row.currency) {
      const reason = `Stripe reported the payment in ${session.currency.toLowerCase()}, not ${row.currency}, so onPaid did not run. Check the payment in the Stripe Dashboard.`
      await store.hold(session.id, reason, now())
      console.error(`[vitehub] payments: order ${JSON.stringify(row.order)}: ${reason}`)
      return json(200, { received: true, held: "currency mismatch" })
    }
    const token = crypto.randomUUID()
    const paid = { paidAmount: session.amount_total ?? row.amount, email: sessionEmail(session), paymentIntent: sessionPaymentIntent(session) }
    const claimed = await store.claim(session.id, paid, token, now(), claimMs)
    if (!claimed) {
      const current = await store.bySession(session.id)
      if (current?.status === "paid") return json(409, { error: "onPaid runs for this order" })
      if (current?.status === "refunded") await store.paidRefunded(session.id, paid, now())
      return json(200, { received: true, duplicate: true })
    }
    const result = await runOnPaid(claimed, token)
    if (result.outcome === "threw") return json(500, { error: "onPaid failed" })
    return result.outcome === "lost" ? json(409, { error: "the claim ended before onPaid returned" }) : json(200, { received: true })
  }

  async function apply(event: StripeEvent): Promise<Response> {
    if (event.kind === "completed" && event.session.payment_status !== "paid" && event.session.payment_status !== "no_payment_required") {
      await store.processing(event.session.id, now())
      return json(200, { received: true, waiting: true })
    }
    if (event.kind === "completed" || event.kind === "succeeded") return await complete(event.session)
    if (event.kind === "failed") {
      await store.fail(event.session.id, now())
      return json(200, { received: true })
    }
    if (event.kind === "refunded") {
      await store.refund(event, now())
      return json(200, { received: true })
    }
    return json(200, { received: true, ignored: event.type })
  }

  async function webhook(request: Request): Promise<Response> {
    const secret = readServerEnv(webhookSecretEnv)
    if (!secret) return json(503, { error: `${webhookSecretEnv} is not set` })
    const body = new Uint8Array(await request.arrayBuffer())
    if (!await verifyViteHubStripeSignature(secret, request.headers.get("stripe-signature"), body)) return json(400, { error: "bad signature" })
    const event = parseStripeEvent(new TextDecoder().decode(body))
    if (!event) return json(400, { error: "not a Stripe event" })
    return await apply(event)
  }

  async function local(request: Request, id: string): Promise<Response> {
    const row = await store.bySession(id)
    if (!row) return new Response("No local payment has this session.", { status: 404 })
    const { search, searchParams: returns } = new URL(request.url)
    if (request.method === "GET") return new Response(localPage(row, `${route}/local/${id}${search}`), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } })
    if (request.method !== "POST") return new Response(null, { status: 405, headers: { allow: "GET, POST" } })
    const action = (await request.formData()).get("action")
    const destination = URL.parse(returns.get(action === "pay" ? "success" : "cancel") ?? "/", request.url)
    if (!destination || !webProtocols.has(destination.protocol)) return new Response("Invalid return URL.", { status: 400 })
    if (action !== "pay") return Response.redirect(destination, 303)
    const response = await complete({ id, payment_status: "paid", amount_total: row.amount, currency: row.currency })
    if (!response.ok) return new Response("onPaid failed. Read the server log, then press Pay again.", { status: response.status })
    return Response.redirect(destination, 303)
  }

  async function routeRequest(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname
    const index = path.lastIndexOf(route)
    const rest = index >= 0 ? path.slice(index + route.length) : ""
    try {
      if (rest === "/webhook") return request.method === "POST" ? await webhook(request) : new Response(null, { status: 405, headers: { allow: "POST" } })
      const localSession = /^\/local\/(cs_local_[0-9a-f]+)$/.exec(rest)?.[1]
      if (options.local && localSession) return await local(request, localSession)
      return new Response(null, { status: 404 })
    }
    catch (error) {
      console.error("[vitehub] payments: the route failed.", error)
      return json(500, { error: "payments failed" })
    }
  }

  const runtime: PaymentsRuntime = {
    checkout,
    async get(order) {
      try {
        const row = await store.get(order)
        return row ? ok(publicPayment(row)) : fail(paymentsErrors.PAYMENTS_NOT_FOUND({ order }))
      }
      catch (error) {
        return failed(error)
      }
    },
    list: listOptions => store.list(listOptions),
    async retry(order) {
      try {
        const token = crypto.randomUUID()
        const claimed = await store.claimOrder(order, token, now(), claimMs)
        if (!claimed) {
          const row = await store.get(order)
          if (!row) return fail(paymentsErrors.PAYMENTS_NOT_FOUND({ order }))
          if (row.status === "fulfilled") return ok(publicPayment(row))
          return fail(paymentsErrors.PAYMENTS_RETRY_REFUSED({ order, reason: retryRefusal(row) }))
        }
        const result = await runOnPaid(claimed, token)
        if (result.outcome === "threw") return fail(paymentsErrors.PAYMENTS_ON_PAID_FAILED({ order, cause: result.error }))
        if (result.outcome === "lost") return fail(paymentsErrors.PAYMENTS_RETRY_REFUSED({ order, reason: "onPaid returned after its claim ended, and another run took the order. It stays paid" }))
        const row = await store.get(order)
        return row ? ok(publicPayment(row)) : fail(paymentsErrors.PAYMENTS_NOT_FOUND({ order }))
      }
      catch (error) {
        return failed(error)
      }
    },
    fetch: routeRequest,
    registerUserData(app) {
      registerViteHubUserData(app, { owner: "payments", tables: Object.values(paymentsTableNames), delete: user => store.forgetUser(user, now()) })
    },
  }
  return runtime
}

function retryRefusal(row: PaymentRecord): string {
  if (row.status === "refunded") return "it is refunded, so onPaid does not run"
  if (row.status === "paid") return `another run holds it${row.claimedUntil ? ` until ${new Date(row.claimedUntil).toISOString()}` : ""}`
  return row.status === "failed" ? "its checkout failed or expired, and it is not paid" : "it is not paid yet"
}

function publicPayment(row: PaymentRecord): Payment {
  const { checkoutAttempt: _attempt, sessionUrl: _url, sessionExpiresAt: _expires, claimToken: _token, claimedUntil: _until, forgottenAt: _forgotten, ...payment } = row
  return payment
}

/** Creates the runtime and makes it the one that `payments` of `vite-hub/payments` calls. */
export function installPayments(options: PaymentsRuntimeOptions): PaymentsRuntime {
  const runtime = createPaymentsRuntime(options)
  scope[installedKey] = runtime
  return runtime
}
