/** `open` waits for the payer, `paid` waits for `onPaid`, `fulfilled` ran `onPaid`, `failed` expired or failed, `refunded` was paid back in full. */
export type PaymentStatus = "failed" | "fulfilled" | "open" | "paid" | "refunded"

/** One order of `vitehub_payments`. Amounts are whole numbers in the smallest unit of the currency, such as cents. */
export interface Payment {
  order: string
  status: PaymentStatus
  /** The price that `checkout()` asked for. */
  amount: number
  /** What the payer paid. With `stripe()`, a discount makes it lower than `amount`. */
  paidAmount: number | null
  refundedAmount: number
  /** Lowercase ISO 4217 code, such as `eur`. */
  currency: string
  name: string
  email: string | null
  /** The Auth user id that `checkout()` received. It is `null` after the account is deleted. */
  user: string | null
  /** The `id` of the provider that has the sessions of this order, such as `stripe`. */
  provider: string
  /** The session that the payer paid, or the one of the current attempt. */
  session: string | null
  /** The provider's id of the payment itself, such as a Stripe PaymentIntent. */
  paymentIntent: string | null
  /** How many times `onPaid` started. The first run sees 1. */
  attempts: number
  /** The error of the last `onPaid` run, and a payment that a person must check, such as a second one. */
  lastError: string | null
  createdAt: number
  updatedAt: number
  paidAt: number | null
  fulfilledAt: number | null
}

export interface CheckoutInput {
  /** The id of the app's order. One order gets one payment. */
  order: string
  /** Whole number in the smallest unit of the currency as the provider counts it. For Stripe, that is 1990 for 19.90 EUR or 1990 JPY, and 500 for 5 ISK. See https://docs.stripe.com/currencies#minor-units. */
  amount: number
  /** ISO 4217 code, such as `eur`. */
  currency: string
  /** The line that the payer sees. */
  name: string
  email?: string
  /** The Auth user id. One order belongs to one buyer: `onPaid` gets the user of the last session that opened. Deleting the account clears it and the email; the row stays for the accounts. */
  user?: string
  /** Absolute URL. Stripe and the local pay page replace `{CHECKOUT_SESSION_ID}` in it. */
  successUrl: string
  cancelUrl: string
  /** More Checkout Session parameters, such as `locale` or `allow_promotion_codes`. They go to Stripe unchanged. Only `stripe()` takes them. */
  stripe?: StripeCheckoutParams
}

/** Checkout Session parameters as Stripe documents them. Nested records and arrays become `a[b][0]` form fields. */
export type StripeCheckoutParams = Readonly<Record<string, StripeParam>>
export type StripeParam = boolean | number | string | null | undefined | readonly StripeParam[] | { readonly [key: string]: StripeParam }

/** How the payer pays a session: on a page at `url`, or with the QR code of `qr`. The other one is `null`. */
export type PaymentTarget =
  | { url: string, qr: null }
  /** `qr` is the text that the QR code holds, not an image. */
  | { url: null, qr: string }

/** `expiresAt` is in milliseconds since the epoch, or `null` when the provider gives no end time. */
export type Checkout = PaymentTarget & { session: string, expiresAt: number | null }

/** One session that a provider opened. `id` is the id that its webhook events name. No two orders can have the same one. With `expiresAt: null`, `checkout()` offers the session until an event says that it failed. */
export type PaymentSession = PaymentTarget & { id: string, expiresAt: number | null }

/** One attempt to pay an order. The same `order` and `attempt` can come two times, so use them as the idempotency key. */
export interface PaymentSessionRequest {
  order: string
  /** Starts at 1. It goes up when a session failed or expired and the payer tries again. */
  attempt: number
  amount: number
  /** Lowercase ISO 4217 code. */
  currency: string
  name: string
  email: string | null
  /** When the app opened the order, in milliseconds since the epoch. */
  createdAt: number
  successUrl: string
  cancelUrl: string
  stripe?: StripeCheckoutParams
}

/** `complete` means that the payer paid or that the money is on its way. `expired` means that nobody can pay the session any more. */
export type PaymentSessionState = "complete" | "expired" | "open" | Extract<PaymentEvent, { kind: "paid" }>

/**
 * Give the original payment intent or a session that identifies one payment. `refundedAmount` is the cumulative total.
 * Without `full`, Payments compares it with the paid amount or the order amount before payment. Always give `full`
 * with `allowAmountDifference`. For an early refund by intent, give the order id and its creation time.
 */
export type RefundFields = { refundedAmount: number, full: boolean | undefined } & (
  | { paymentIntent: string, order: { id: string, createdAt: number } | null, session?: never }
  | { session: string, paymentIntent?: never, order?: never }
)

/** What a verified webhook request says. */
export type PaymentEvent =
  /** A signed payment notification. Read the stored session before delivering. Retry if the provider cannot yet confirm payment. */
  | { kind: "sync", session: string }
  /** The money arrived. `amount` is in the smallest currency unit. Use `null` for a fact that the provider does not send, but `onPaid` does not run without `currency`, or without `amount` when the provider does not set `allowAmountDifference`. Without `paymentIntent`, a second payment of one session looks like a repeated event. */
  | { kind: "paid", session: string, subtotal?: number, refundedAmount?: number, fullyRefunded?: boolean, amount: number | null, currency: string | null, email: string | null, paymentIntent: string | null }
  /** `processing`: the payer paid, and the money is on its way. `failed`: nobody can pay this session any more. For a declined try that the payer can repeat, use `ignored`. */
  | { kind: "failed" | "processing", session: string }
  | ({ kind: "refunded" } & RefundFields)
  /** An event that Payments does not use. `type` is its name. */
  | { kind: "ignored", type: string }

/**
 * A payment service, such as `stripe()`. A provider only talks to its service. Payments stores the orders, checks the
 * amount, stops double deliveries, and runs `onPaid`.
 *
 * When a method throws, no new session opens, and the next `checkout()` asks again. Throw
 * `paymentsErrors.PAYMENTS_NOT_CONFIGURED({ variable })` when a key is missing: a development server then shows the
 * local pay page.
 */
export interface PaymentProvider {
  /** A short name, stored with each order, such as `stripe`. Do not change it later: events find only the orders with this name. */
  readonly id: string
  /** The payer can pay another amount than the order asks for, such as with discounts or taxes. Without it, a payment of another amount does not run `onPaid`. */
  readonly allowAmountDifference?: boolean
  /** Opens a session for one attempt. */
  createSession: (request: PaymentSessionRequest) => Promise<PaymentSession>
  /** Asks for the state of a session on return, on a signed notification, or after its `expiresAt`. Throw when the answer is not clear, because `expired` opens a new session that the payer can pay too. */
  readSession: (session: string) => Promise<PaymentSessionState>
  /** Verifies and reads one webhook request. Return `undefined` when the signature or the body is wrong: the route answers 400. The service must send an event again when the answer is not 200. */
  webhook: (request: Request) => Promise<PaymentEvent | undefined>
}

export interface DefinePaymentsOptions {
  /** `stripe()`, `polar()`, or an object that you write for another payment service. */
  provider: PaymentProvider
  /**
   * Runs after a payment, at least once per order. Return when the work is done. It gets the paid order, and
   * `paidAmount` is what the payer paid. When it throws, or the process stops, the webhook answers with an error and
   * the provider sends the event again. A run holds the order for 5 minutes. A run that takes longer can overlap the next one,
   * so make the work safe to do two times, for example with the order id as a key. `attempts` above 1 means that an
   * earlier run did not finish.
   */
  onPaid: (payment: Payment & { paidAmount: number }) => unknown
}

export interface PaymentsDefinition {
  readonly "~payments": true
  readonly options: DefinePaymentsOptions
}
