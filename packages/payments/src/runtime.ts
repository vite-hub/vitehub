/**
 * The runtime of Payments: `checkout()`, `get()`, the webhook route, and in development the local pay page. A
 * completion event marks the order paid and claims it in one statement, then runs `onPaid` while the request waits. The
 * route answers 200 only after `onPaid` returned. When `onPaid` throws, when another claim holds the order, or when the
 * process stops, Stripe gets no 200 and sends the event again, so Stripe's retries deliver `onPaid` with the Database
 * alone and no Queue or Schedule. The local pay page runs the same code with an event that it builds itself, and
 * exists only when the generated handler passes `local` on a development server.
 */
import { verifyViteHubStripeSignature } from "@vite-hub/internal/secret"
import { logFailure } from "@vite-hub/internal/runtime/request-log"
import { registerViteHubUserData } from "@vite-hub/internal/runtime/user-data"

import { createPaymentsStore, paymentsClaimMs } from "./database.ts"
import { isPaymentsDefinition } from "./define.ts"
import { paymentsDiagnostics } from "./errors.ts"
import { formatAmount } from "./money.ts"
import { readServerEnv } from "./server-env.ts"
import { createStripeSession, parseStripeEvent, readStripeSessionState, sessionEmail, sessionPaymentIntent } from "./stripe.ts"
import { paymentsTableNames } from "./table-names.ts"

import type { PaymentRecord, PaymentsDatabase, PaymentsStore } from "./database.ts"
import type { StripeCheckoutSession, StripeEvent } from "./stripe.ts"
import type { Checkout, CheckoutInput, Payment, PaymentsDefinition, PaymentsResult, PaymentStatus } from "./types.ts"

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
  checkout: (input: CheckoutInput) => Promise<PaymentsResult<Checkout>>
  get: (order: string) => Promise<PaymentsResult<Payment>>
  list: (options?: { status?: PaymentStatus, limit?: number }) => Promise<Payment[]>
  /** Runs `onPaid` now for a paid order that no claim holds. */
  retry: (order: string) => Promise<PaymentsResult<Payment>>
  fetch: (request: Request) => Promise<Response>
  registerUserData: (app: unknown) => void
}

const installedKey = Symbol.for("vitehub.payments.installed")
// SAFETY: The slot is shared through globalThis, because the app's `vite-hub/payments` import and the generated handler can load two copies of this module.
const scope = globalThis as typeof globalThis & { [installedKey]?: PaymentsRuntime }

export function installedPayments(): PaymentsRuntime | undefined {
  return scope[installedKey]
}

const fail = (error: Error): [Error, undefined] => [error, undefined]
const ok = <T>(value: T): PaymentsResult<T> => [undefined, value]
const currencyPattern = /^[a-z]{3}$/
const paidStatuses = new Set<PaymentStatus>(["paid", "fulfilled", "refunded"])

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
  if (!isPaymentsDefinition(options.definition)) throw paymentsDiagnostics.PAYMENTS_DEFINITION_INVALID({ message: "`server/payments.ts` must default-export `definePayments({ provider, onPaid })`." })
  const definition: PaymentsDefinition = options.definition
  const { provider, onPaid } = definition.options
  const route = options.route ?? "/_vitehub/payments"
  const now = options.now ?? Date.now
  const claimMs = options.claimMs ?? paymentsClaimMs
  const store: PaymentsStore = createPaymentsStore(() => options.useDatabase().db)
  const localReturns = new Map<string, { successUrl: string, cancelUrl: string }>()

  async function createSession(row: PaymentRecord, input: CheckoutInput) {
    const secretKey = readServerEnv(provider.secretKeyEnv)
    if (secretKey) {
      return await createStripeSession(secretKey, { ...row, attempt: row.checkoutAttempt, successUrl: input.successUrl, cancelUrl: input.cancelUrl, params: input.stripe }, options.fetch)
    }
    if (!options.local) throw paymentsDiagnostics.PAYMENTS_NOT_CONFIGURED({ variable: provider.secretKeyEnv })
    const id = `cs_local_${await sessionHash(`${row.order}:${row.checkoutAttempt}`)}`
    localReturns.set(id, { successUrl: input.successUrl.replaceAll("{CHECKOUT_SESSION_ID}", id), cancelUrl: input.cancelUrl })
    return { id, url: `${route}/local/${id}`, expiresAt: now() + 86_400_000 }
  }

  /** The clock can be wrong and an event can be late, so only Stripe can say that a session expired. A local session has no Stripe. */
  async function sessionState(session: string): Promise<"complete" | "expired" | "open"> {
    if (session.startsWith("cs_local_")) return "expired"
    const secretKey = readServerEnv(provider.secretKeyEnv)
    if (!secretKey) throw paymentsDiagnostics.PAYMENTS_NOT_CONFIGURED({ variable: provider.secretKeyEnv })
    return await readStripeSessionState(secretKey, session, options.fetch)
  }

  async function checkout(input: CheckoutInput): Promise<PaymentsResult<Checkout>> {
    const issue = inputIssue(input)
    if (issue) return fail(paymentsDiagnostics.PAYMENTS_INPUT_INVALID({ message: issue }))
    const currency = input.currency.toLowerCase()
    try {
      await store.open({ order: input.order, amount: input.amount, currency, name: input.name.trim(), email: input.email ?? null, user: input.user ?? null }, now())
      for (let round = 0; round < 4; round++) {
        const row = await store.get(input.order)
        if (!row) break
        if (paidStatuses.has(row.status)) return fail(paymentsDiagnostics.PAYMENTS_ALREADY_PAID({ order: row.order }))
        if (row.amount !== input.amount || row.currency !== currency) return fail(paymentsDiagnostics.PAYMENTS_ORDER_CHANGED({ order: row.order }))
        if (row.status === "failed") {
          await store.reopen(row.order, row.checkoutAttempt, now())
          continue
        }
        if (row.session) {
          if (!row.sessionUrl) return fail(paymentsDiagnostics.PAYMENTS_PROCESSING({ order: row.order }))
          if (row.sessionExpiresAt !== null && row.sessionExpiresAt <= now()) {
            const state = await sessionState(row.session)
            if (state === "complete") {
              await store.processing(row.session, now())
              return fail(paymentsDiagnostics.PAYMENTS_PROCESSING({ order: row.order }))
            }
            if (state === "expired") {
              await store.reopen(row.order, row.checkoutAttempt, now())
              continue
            }
          }
          return ok({ url: row.sessionUrl, session: row.session })
        }
        const session = await createSession(row, input)
        if (await store.setSession(row.order, row.checkoutAttempt, session, now())) return ok({ url: session.url, session: session.id })
      }
      return fail(paymentsDiagnostics.PAYMENTS_STORE_FAILED({ action: "start a checkout: the order changed during the call" }))
    }
    catch (error) {
      return fail(error instanceof Error ? error : new Error(String(error)))
    }
  }

  async function runOnPaid(row: PaymentRecord, token: string): Promise<{ ok: true } | { ok: false, error: unknown }> {
    try {
      await onPaid({ order: row.order, amount: row.paidAmount ?? row.amount, currency: row.currency, email: row.email, name: row.name, attempt: row.attempts })
    }
    catch (error) {
      await store.release(row.order, token, error instanceof Error ? error.message : String(error), now())
      logFailure({ error, field: "payments", fields: { order: row.order, attempt: row.attempts }, message: "onPaid failed. Stripe sends the event again." }, () => console.error("[vitehub] payments: onPaid failed for an order. Stripe sends the event again.", error))
      return { ok: false, error }
    }
    await store.finish(row.order, token, now())
    return { ok: true }
  }

  async function complete(session: StripeCheckoutSession): Promise<Response> {
    const row = await store.bySession(session.id)
    if (!row) return json(200, { received: true, ignored: "unknown session" })
    if (session.currency && session.currency.toLowerCase() !== row.currency) {
      console.error(`[vitehub] payments: the session of order ${JSON.stringify(row.order)} is in ${session.currency}, not ${row.currency}.`)
      return json(400, { error: "currency mismatch" })
    }
    const token = crypto.randomUUID()
    const claimed = await store.claim(session.id, { paidAmount: session.amount_total ?? row.amount, email: sessionEmail(session), paymentIntent: sessionPaymentIntent(session) }, token, now(), claimMs)
    if (!claimed) {
      const current = await store.bySession(session.id)
      if (current?.status === "paid") return json(409, { error: "onPaid runs for this order" })
      return json(200, { received: true, duplicate: true })
    }
    const result = await runOnPaid(claimed, token)
    return result.ok ? json(200, { received: true }) : json(500, { error: "onPaid failed" })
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
      await store.refund(event.paymentIntent, event.refundedAmount, now())
      return json(200, { received: true })
    }
    return json(200, { received: true, ignored: event.type })
  }

  async function webhook(request: Request): Promise<Response> {
    const secret = readServerEnv(provider.webhookSecretEnv)
    if (!secret) return json(503, { error: `${provider.webhookSecretEnv} is not set` })
    const body = new Uint8Array(await request.arrayBuffer())
    if (!await verifyViteHubStripeSignature(secret, request.headers.get("stripe-signature"), body)) return json(400, { error: "bad signature" })
    const event = parseStripeEvent(new TextDecoder().decode(body))
    if (!event) return json(400, { error: "not a Stripe event" })
    return await apply(event)
  }

  async function local(request: Request, id: string): Promise<Response> {
    const row = await store.bySession(id)
    if (!row) return new Response("No local payment has this session.", { status: 404 })
    if (request.method === "GET") return new Response(localPage(row, `${route}/local/${id}`), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } })
    if (request.method !== "POST") return new Response(null, { status: 405, headers: { allow: "GET, POST" } })
    const back = localReturns.get(id) ?? { successUrl: "/", cancelUrl: "/" }
    const action = (await request.formData()).get("action")
    if (action !== "pay") return Response.redirect(new URL(back.cancelUrl, request.url), 303)
    const response = await complete({ id, payment_status: "paid", amount_total: row.amount, currency: row.currency })
    if (!response.ok) return new Response("onPaid failed. Read the server log, then press Pay again.", { status: response.status })
    return Response.redirect(new URL(back.successUrl, request.url), 303)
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
        return row ? ok(publicPayment(row)) : fail(paymentsDiagnostics.PAYMENTS_NOT_FOUND({ order }))
      }
      catch (error) {
        return fail(error instanceof Error ? error : new Error(String(error)))
      }
    },
    list: listOptions => store.list(listOptions),
    async retry(order) {
      try {
        const token = crypto.randomUUID()
        const claimed = await store.claimOrder(order, token, now(), claimMs)
        if (!claimed) {
          const row = await store.get(order)
          return row ? ok(publicPayment(row)) : fail(paymentsDiagnostics.PAYMENTS_NOT_FOUND({ order }))
        }
        const result = await runOnPaid(claimed, token)
        if (!result.ok) return fail(result.error instanceof Error ? result.error : new Error(String(result.error)))
        const row = await store.get(order)
        return row ? ok(publicPayment(row)) : fail(paymentsDiagnostics.PAYMENTS_NOT_FOUND({ order }))
      }
      catch (error) {
        return fail(error instanceof Error ? error : new Error(String(error)))
      }
    },
    fetch: routeRequest,
    registerUserData(app) {
      registerViteHubUserData(app, { owner: "payments", tables: Object.values(paymentsTableNames), delete: user => store.forgetUser(user, now()) })
    },
  }
  return runtime
}

function publicPayment(row: PaymentRecord): Payment {
  const { checkoutAttempt: _attempt, sessionUrl: _url, sessionExpiresAt: _expires, claimToken: _token, claimedUntil: _until, ...payment } = row
  return payment
}

/** Creates the runtime and makes it the one that `payments` of `vite-hub/payments` calls. */
export function installPayments(options: PaymentsRuntimeOptions): PaymentsRuntime {
  const runtime = createPaymentsRuntime(options)
  scope[installedKey] = runtime
  return runtime
}
