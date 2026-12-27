/**
 * The runtime of Payments: `checkout()`, `get()`, the webhook route, and in development the local pay page. The
 * provider opens sessions and reads events; every rule about orders and money is here, so each provider gets the same
 * ones. A paid event marks the order paid and claims it in one statement, then runs `onPaid` while the request waits.
 * The route answers 200 only when the order is fulfilled or refunded. When `onPaid` throws, when another claim holds
 * the order or took it after the lease ended, or when the process stops, the provider gets no 200 and sends the event
 * again, so its retries deliver `onPaid` with the Database alone and no Queue or Schedule. A paid session in another
 * currency, or of another amount unless the provider allows it, gets 200 and no `onPaid`: the order stays open with the
 * reason in `lastError`, and offers no URL or QR code, so the payer cannot pay again. An event of a replaced session
 * still pays its order. When two sessions of an order get paid, `onPaid` runs for the first, and `lastError` names the
 * second. The local pay page calls the same completion code with an event that it builds itself, with no signature, and
 * exists only when the generated handler passes `local` on a development server. Its URL carries the return URLs, so a
 * reload of the development server between checkout and Pay keeps them.
 * Only the first onPaid failure for an order sends payment.failed to listeners such as Webhooks.
 */
import { logFailure } from "@vite-hub/internal/runtime/request-log"
import { getViteHubErrorShape } from "@vite-hub/runtime"
import { emitRunFailed } from "@vite-hub/runtime/internal/run-failed"
import { registerViteHubUserData } from "@vite-hub/internal/runtime/user-data"

import { createPaymentsStore, paymentsClaimMs } from "./database.ts"
import { isPaymentsDefinition } from "./define.ts"
import { paymentsErrors } from "./errors.ts"
import { formatAmount } from "./money.ts"
import { paymentsTableNames } from "./table-names.ts"

import type { CheckoutPayer, PaymentRecord, PaymentsDatabase, PaymentsStore } from "./database.ts"
import type { Result, ResultError } from "@vite-hub/runtime"

import type { Checkout, CheckoutInput, Payment, PaymentEvent, PaymentsDefinition, PaymentSession, PaymentSessionState, PaymentStatus, PaymentTarget } from "./types.ts"

type PaidEvent = Extract<PaymentEvent, { kind: "paid" }>

export interface PaymentsRuntimeOptions {
  /** The default export of `server/payments.ts`. */
  definition: unknown
  useDatabase: (name?: string) => { db: PaymentsDatabase }
  /** The route below the app base, such as `/_vitehub/payments`. */
  route?: string
  /** A development server: when the provider has no keys, `checkout()` sends the payer to the local pay page. */
  local?: boolean
  now?: () => number
  claimMs?: number
}

export interface PaymentsRuntime {
  checkout: (input: CheckoutInput) => Promise<Result<Checkout>>
  sync: (order: string) => Promise<Result<Payment>>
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

const fail = (error: ResultError): [ResultError, undefined] => [error, undefined]
const ok = <T>(value: T): Result<T> => [undefined, value]

function failed(error: unknown): [ResultError, undefined] {
  if (paymentsErrors.is(error)) return fail(error)
  throw error
}

const alertMessage = "The onPaid handler threw an error."
const currencyPattern = /^[a-z]{3}$/
const paidStatuses = new Set<PaymentStatus>(["paid", "fulfilled", "refunded"])
const webProtocols = new Set(["http:", "https:"])

function json(status: number, body: Record<string, unknown>): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } })
}

function inputIssue(input: CheckoutInput, provider: string): string | undefined {
  if (typeof input?.order !== "string" || !input.order || input.order.length > 200) return "`order` must be a string of 1 to 200 characters."
  if (!Number.isSafeInteger(input.amount) || input.amount < 0) return "`amount` must be a whole number of 0 or more, in the smallest currency unit."
  if (typeof input.currency !== "string" || !currencyPattern.test(input.currency.toLowerCase())) return "`currency` must be a three-letter ISO 4217 code, such as `eur`."
  if (typeof input.name !== "string" || !input.name.trim()) return "`name` must be the line that the payer sees."
  for (const key of ["successUrl", "cancelUrl"] as const) {
    if (typeof input[key] !== "string" || !URL.canParse(input[key])) return `\`${key}\` must be an absolute URL.`
  }
  if (input.stripe && provider !== "stripe") return `\`stripe\` has options of Stripe, but the provider of the app is ${JSON.stringify(provider)}.`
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
  const price = formatAmount(row.amount, row.currency, row.provider)
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Local payment</title></head>
<body style="font-family:system-ui;max-width:28rem;margin:4rem auto;padding:0 1rem">
<p>Local payment. No payment provider is called, and no money moves.</p>
<h1>${escapeHtml(row.name)}</h1><p>${escapeHtml(price)}, order ${escapeHtml(row.order)}, status ${row.status}</p>
<form method="post" action="${escapeHtml(action)}"><button name="action" value="pay">Pay</button> <button name="action" value="cancel">Cancel</button></form>
</body></html>`
}

export function createPaymentsRuntime(options: PaymentsRuntimeOptions): PaymentsRuntime {
  if (!isPaymentsDefinition(options.definition)) throw paymentsErrors.PAYMENTS_DEFINITION_INVALID({ message: "`server/payments.ts` must default-export `definePayments({ provider, onPaid })`." })
  const definition: PaymentsDefinition = options.definition
  const { onPaid, provider } = definition.options
  const route = options.route ?? "/_vitehub/payments"
  const now = options.now ?? Date.now
  const claimMs = options.claimMs ?? paymentsClaimMs
  const store: PaymentsStore = createPaymentsStore(() => options.useDatabase().db, provider.id)

  async function callProvider<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call()
    }
    catch (cause) {
      throw paymentsErrors.is(cause) ? cause : paymentsErrors.PAYMENTS_PROVIDER_FAILED({ provider: provider.id, cause })
    }
  }

  /** The provider gets the payer fields of this call, not those of the row, so a call after a refused session can correct them. */
  async function createSession(row: PaymentRecord, payer: CheckoutPayer, input: CheckoutInput): Promise<PaymentSession> {
    const { order, amount, currency, createdAt, checkoutAttempt: attempt } = row
    const { name, email } = payer
    const { successUrl, cancelUrl, stripe } = input
    try {
      return await callProvider(() => provider.createSession({ order, attempt, amount, currency, name, email, createdAt, successUrl, cancelUrl, stripe }))
    }
    catch (error) {
      if (!options.local || !paymentsErrors.PAYMENTS_NOT_CONFIGURED.is(error)) throw error
    }
    for (const key of ["successUrl", "cancelUrl"] as const) {
      if (!webProtocols.has(new URL(input[key]).protocol)) throw paymentsErrors.PAYMENTS_INPUT_INVALID({ message: `\`${key}\` must be an http or https URL for a local payment.` })
    }
    const id = `cs_local_${await sessionHash(`${order}:${attempt}`)}`
    const returns = new URLSearchParams({ success: successUrl.replaceAll("{CHECKOUT_SESSION_ID}", id), cancel: cancelUrl })
    return { id, url: new URL(`${route}/local/${id}?${returns}`, successUrl).href, qr: null, expiresAt: now() + 86_400_000 }
  }

  /** The clock can be wrong and an event can be late, so only the provider can say that a session expired. No provider knows a local session. */
  async function sessionState(session: string): Promise<PaymentSessionState> {
    if (session.startsWith("cs_local_")) return "expired"
    const state = await callProvider(() => provider.readSession(session))
    if (typeof state === "object" && (state.session !== session || state.kind !== "paid")) throw paymentsErrors.PAYMENTS_PROVIDER_FAILED({ provider: provider.id })
    return state
  }

  async function checkout(input: CheckoutInput): Promise<Result<Checkout>> {
    const issue = inputIssue(input, provider.id)
    if (issue) return fail(paymentsErrors.PAYMENTS_INPUT_INVALID({ message: issue }))
    const currency = input.currency.toLowerCase()
    const payer: CheckoutPayer = { name: input.name.trim(), email: input.email ?? null, user: input.user ?? null }
    try {
      await store.open({ order: input.order, amount: input.amount, currency, ...payer }, now())
      let stillOpen: string | undefined
      for (let round = 0; round < 4; round++) {
        const row = await store.get(input.order)
        if (!row) break
        if (paidStatuses.has(row.status)) return fail(paymentsErrors.PAYMENTS_ALREADY_PAID({ order: row.order }))
        if (row.amount !== input.amount || row.currency !== currency) return fail(paymentsErrors.PAYMENTS_ORDER_CHANGED({ order: row.order }))
        if (row.provider !== provider.id && (row.session || row.checkoutAttempt > 1)) return fail(paymentsErrors.PAYMENTS_PROVIDER_CHANGED({ order: row.order, from: row.provider, to: provider.id }))
        if (row.status === "failed") {
          await store.reopen(row, now())
          continue
        }
        if (row.session) {
          const target = targetOf(row)
          if (!target) return fail(paymentsErrors.PAYMENTS_PROCESSING({ order: row.order }))
          if (row.sessionExpiresAt !== null && row.sessionExpiresAt <= now() && row.session !== stillOpen) {
            const state = await sessionState(row.session)
            if (typeof state === "object") {
              await complete(state)
              continue
            }
            if (state === "complete") {
              await store.processing(row.session, now())
              return fail(paymentsErrors.PAYMENTS_PROCESSING({ order: row.order }))
            }
            if (state === "expired") await store.reopen(row, now())
            else stillOpen = row.session
            continue
          }
          return ok({ ...target, session: row.session, expiresAt: row.sessionExpiresAt })
        }
        const session = await createSession(row, payer, input)
        if (await store.setSession(row.order, row.checkoutAttempt, session, payer, now())) {
          const target: PaymentTarget = session.url === null ? { url: null, qr: session.qr } : { url: session.url, qr: null }
          return ok({ ...target, session: session.id, expiresAt: session.expiresAt })
        }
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
      const released = await store.release(row.order, token, error instanceof Error ? error.message : String(error), now())
      logFailure({ error, field: "payments", fields: { order: row.order, attempt: row.attempts }, message: "onPaid failed. The provider sends the event again." }, () => console.error("[vitehub] payments: onPaid failed for an order. The provider sends the event again.", error))
      if (released && (row.attempts === 1 || !row.hadFailure)) {
        const code = getViteHubErrorShape(error)?.code
        const alertError = code && /^[A-Z][A-Z0-9_]*$/.test(code) ? { code, message: alertMessage } : { message: alertMessage }
        await emitRunFailed({ event: "payment.failed", order: row.order, error: alertError, failedAt: new Date(now()).toISOString() })
      }
      return { outcome: "threw", error }
    }
    if (await store.finish(row.order, token, now())) return { outcome: "done" }
    const current = await store.get(row.order)
    if (current?.status === "fulfilled" || current?.status === "refunded") return { outcome: "done" }
    console.error(`[vitehub] payments: onPaid of order ${JSON.stringify(row.order)} returned after its ${claimMs / 60_000}-minute claim ended, and another run took the order. It stays paid.`)
    return { outcome: "lost" }
  }

  function mismatch(event: PaidEvent, row: PaymentRecord): string | undefined {
    const currency = event.currency?.toLowerCase()
    if (currency !== row.currency) return `in ${currency ?? "an unknown currency"}, not ${row.currency}`
    const price = event.amount === null ? null : event.subtotal ?? event.amount
    if (price !== row.amount && !provider.allowAmountDifference) return `of ${price ?? "an unknown amount"}, not ${row.amount}`
    return undefined
  }

  async function secondPayment(row: PaymentRecord, event: PaidEvent): Promise<Response> {
    const reason = `The payer paid two times. The order has the payment of session ${row.session}. Refund the other payment at the provider: ${paymentName(event)}.`
    await store.note(row.order, reason, now())
    console.error(`[vitehub] payments: order ${JSON.stringify(row.order)}: ${reason}`)
    return json(200, { received: true, held: "second payment" })
  }

  async function complete(event: PaidEvent): Promise<Response> {
    const row = await store.bySession(event.session)
    if (!row) return json(200, { received: true, ignored: "unknown session" })
    if (paidStatuses.has(row.status) && isOtherPayment(event, row)) return await secondPayment(row, event)
    const difference = mismatch(event, row)
    if (difference) {
      const reason = `The provider reported a payment ${difference}, so onPaid did not run. Check the payment at the provider: ${paymentName(event)}.`
      const held = await store.hold(event.session, reason, now())
      if (!held && !paidStatuses.has(row.status)) return await complete(event)
      console.error(`[vitehub] payments: order ${JSON.stringify(row.order)}: ${reason}`)
      return json(200, { received: true, held: "amount mismatch" })
    }
    const token = crypto.randomUUID()
    if (event.refundedAmount || event.fullyRefunded) {
      const refundedAmount = event.refundedAmount ?? 0
      const full = event.fullyRefunded ?? refundedAmount >= (event.amount ?? row.amount)
      const recorded = await store.refund({ session: event.session, refundedAmount, full }, now())
      if (!recorded && full) return json(200, { received: true, ignored: "refunded session" })
    }
    const paid = { paidAmount: event.amount ?? row.amount, refundedAmount: event.refundedAmount ?? 0, email: event.email, paymentIntent: event.paymentIntent }
    const claimed = await store.claim(event.session, paid, token, now(), claimMs)
    if (!claimed) {
      const current = await store.bySession(event.session)
      if (current && isOtherPayment(event, current)) return await secondPayment(current, event)
      if (current?.status === "paid") return json(409, { error: "onPaid runs for this order" })
      if (current?.status === "refunded") await store.paidRefunded(event.session, paid, now())
      return json(200, { received: true, duplicate: true })
    }
    const result = await runOnPaid(claimed, token)
    if (result.outcome === "threw") return json(500, { error: "onPaid failed" })
    return result.outcome === "lost" ? json(409, { error: "the claim ended before onPaid returned" }) : json(200, { received: true })
  }

  async function apply(event: PaymentEvent): Promise<Response> {
    if (event.kind === "ignored") return json(200, { received: true, ignored: event.type })
    if (event.kind === "sync") {
      const row = await store.bySession(event.session)
      if (!row) return json(200, { received: true, ignored: "unknown session" })
      const state = await sessionState(event.session)
      if (typeof state !== "object") return json(409, { error: "payment is not confirmed yet" })
      return await complete(state)
    }
    if (event.kind === "paid") return await complete(event)
    if (event.kind === "processing") {
      await store.processing(event.session, now())
      return json(200, { received: true, waiting: true })
    }
    if (event.kind === "refunded") await store.refund(event, now())
    else await store.fail(event.session, now())
    return json(200, { received: true })
  }

  async function webhook(request: Request): Promise<Response> {
    try {
      const event = await provider.webhook(request)
      return event ? await apply(event) : json(400, { error: "the signature or the body of the event is wrong" })
    }
    catch (error) {
      if (paymentsErrors.PAYMENTS_NOT_CONFIGURED.is(error)) return json(503, { error: error.message })
      throw error
    }
  }

  async function local(request: Request, id: string): Promise<Response> {
    const row = await store.bySession(id)
    if (row?.session !== id) return new Response("No local payment has this session.", { status: 404 })
    const { search, searchParams: returns } = new URL(request.url)
    if (request.method === "GET") return new Response(localPage(row, `${route}/local/${id}${search}`), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } })
    if (request.method !== "POST") return new Response(null, { status: 405, headers: { allow: "GET, POST" } })
    const action = (await request.formData()).get("action")
    const destination = URL.parse(returns.get(action === "pay" ? "success" : "cancel") ?? "/", request.url)
    if (!destination || !webProtocols.has(destination.protocol)) return new Response("Invalid return URL.", { status: 400 })
    if (action !== "pay") return Response.redirect(destination, 303)
    const response = await complete({ kind: "paid", session: id, amount: row.amount, currency: row.currency, email: null, paymentIntent: null })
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
    async sync(order) {
      try {
        const row = await store.get(order)
        if (!row) return fail(paymentsErrors.PAYMENTS_NOT_FOUND({ order }))
        if (row.provider !== provider.id) return fail(paymentsErrors.PAYMENTS_PROVIDER_CHANGED({ order, from: row.provider, to: provider.id }))
        if (!row.session || row.session.startsWith("cs_local_")) return ok(publicPayment(row))
        const state = await sessionState(row.session)
        if (typeof state === "object") await complete(state)
        else if (state === "complete") await store.processing(row.session, now())
        else if (state === "expired") await store.fail(row.session, now())
        return await runtime.get(order)
      }
      catch (error) {
        return failed(error)
      }
    },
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

function targetOf({ sessionUrl, sessionQr }: PaymentRecord): PaymentTarget | undefined {
  if (sessionUrl !== null) return { url: sessionUrl, qr: null }
  return sessionQr === null ? undefined : { url: null, qr: sessionQr }
}

function paymentName(event: PaidEvent): string {
  return event.paymentIntent ?? `session ${event.session}`
}

function isOtherPayment(event: PaidEvent, row: PaymentRecord): boolean {
  return event.paymentIntent && row.paymentIntent ? event.paymentIntent !== row.paymentIntent : event.session !== row.session
}

function retryRefusal(row: PaymentRecord): string {
  if (row.status === "refunded") return "it is refunded, so onPaid does not run"
  if (row.status === "paid") return `another run holds it${row.claimedUntil ? ` until ${new Date(row.claimedUntil).toISOString()}` : ""}`
  return row.status === "failed" ? "its checkout failed or expired, and it is not paid" : "it is not paid yet"
}

function publicPayment(row: PaymentRecord): Payment {
  const { checkoutAttempt: _attempt, sessionUrl: _url, sessionQr: _qr, sessionExpiresAt: _expires, claimToken: _token, claimedUntil: _until, hadFailure: _failure, ...payment } = row
  return payment
}

/** Creates the runtime and makes it the one that `payments` of `vite-hub/payments` calls. */
export function installPayments(options: PaymentsRuntimeOptions): PaymentsRuntime {
  const runtime = createPaymentsRuntime(options)
  scope[installedKey] = runtime
  return runtime
}
