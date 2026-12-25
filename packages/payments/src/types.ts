/** `open` waits for the payer, `paid` waits for `onPaid`, `fulfilled` ran `onPaid`, `failed` expired or failed, `refunded` was paid back in full. */
export type PaymentStatus = "failed" | "fulfilled" | "open" | "paid" | "refunded"

/** One order of `vitehub_payments`. Amounts are whole numbers in the smallest unit of the currency, such as cents. */
export interface Payment {
  order: string
  status: PaymentStatus
  /** The price that `checkout()` asked for. */
  amount: number
  /** What the payer paid. A discount makes it lower than `amount`. */
  paidAmount: number | null
  refundedAmount: number
  /** Lowercase ISO 4217 code, such as `eur`. */
  currency: string
  name: string
  email: string | null
  /** The Auth user id that `checkout()` received. It is `null` after the account is deleted. */
  user: string | null
  /** The Stripe Checkout Session of the current attempt. */
  session: string | null
  paymentIntent: string | null
  /** How many times `onPaid` started. The first run sees 1. */
  attempts: number
  lastError: string | null
  createdAt: number
  updatedAt: number
  paidAt: number | null
  fulfilledAt: number | null
}

export interface CheckoutInput {
  /** The id of the app's order. One order gets one payment. */
  order: string
  /** Whole number in the smallest unit of the currency as Stripe counts it, such as 1990 for 19.90 EUR or 1990 JPY, and 500 for 5 ISK. See https://docs.stripe.com/currencies#minor-units. */
  amount: number
  /** ISO 4217 code, such as `eur`. */
  currency: string
  /** The line that the payer sees. */
  name: string
  email?: string
  /** The Auth user id. Deleting the account clears it and the email; the row stays for the accounts. */
  user?: string
  /** Absolute URL. Stripe replaces `{CHECKOUT_SESSION_ID}` in it. */
  successUrl: string
  cancelUrl: string
  /** More Checkout Session parameters, such as `locale` or `allow_promotion_codes`. They go to Stripe unchanged. */
  stripe?: StripeCheckoutParams
}

/** Checkout Session parameters as Stripe documents them. Nested records and arrays become `a[b][0]` form fields. */
export type StripeCheckoutParams = Readonly<Record<string, StripeParam>>
export type StripeParam = boolean | number | string | null | undefined | readonly StripeParam[] | { readonly [key: string]: StripeParam }

export interface Checkout {
  /** Send the payer here. */
  url: string
  session: string
}

/** Stripe reads `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` from the server env. */
export interface StripeProvider {
  readonly kind: "stripe"
}

export interface DefinePaymentsOptions {
  provider: StripeProvider
  /**
   * Runs after a payment, at least once per order. Return when the work is done. It gets the paid order, and
   * `paidAmount` is what the payer paid. When it throws, or the process stops, the webhook answers with an error and
   * Stripe sends the event again. A run holds the order for 5 minutes. A run that takes longer can overlap the next one,
   * so make the work safe to do two times, for example with the order id as a key. `attempts` above 1 means that an
   * earlier run did not finish.
   */
  onPaid: (payment: Payment & { paidAmount: number }) => unknown
}

export interface PaymentsDefinition {
  readonly "~payments": true
  readonly options: DefinePaymentsOptions
}
