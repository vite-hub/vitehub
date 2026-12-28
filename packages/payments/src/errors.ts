import { defineErrors } from "@vite-hub/runtime"

export const paymentsErrors = /*#__PURE__*/ defineErrors({
  docs: "https://vitehub.dev/docs/payments/diagnostics",
  codes: {
    PAYMENTS_ALREADY_PAID: {
      why: ({ order }: { order: string }) => `[vitehub] The order ${JSON.stringify(order)} is already paid.`,
      fix: "Read the order with `payments.get(order)` and show its state. Make a new order id for a new purchase.",
      status: 409,
    },
    PAYMENTS_CHECKOUT_FAILED: {
      why: ({ status, message }: { status: number, message: string }) => `[vitehub] Stripe refused the Checkout Session (${status}): ${message}`,
      fix: "Read the Stripe message. Check `STRIPE_SECRET_KEY`, the currency, and the options in `stripe: { ... }`.",
      status: 502,
    },
    PAYMENTS_DATABASE_OFF: {
      why: "[vitehub] Payments keeps its orders in the Database, but the app has no Database.",
      fix: "Turn on `database` in `vitehub()`, or remove `server/payments.ts`.",
    },
    PAYMENTS_DEFINITION_INVALID: {
      why: ({ message }: { message: string }) => `[vitehub] definePayments(): ${message}`,
      fix: "Change the option of `server/payments.ts` that the message names.",
    },
    PAYMENTS_INPUT_INVALID: {
      why: ({ message }: { message: string }) => `[vitehub] payments.checkout(): ${message}`,
      fix: "Pass an order id, a whole `amount` in the smallest currency unit, a three-letter `currency`, a `name`, and absolute `successUrl` and `cancelUrl`. Pass `stripe` only with the provider `stripe()`.",
      status: 400,
    },
    PAYMENTS_NOT_CONFIGURED: {
      why: ({ variable }: { variable: string }) => `[vitehub] Payments needs ${variable}.`,
      fix: "Set the variable in the server env. `stripe()` needs `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`. A development server without `STRIPE_SECRET_KEY` uses the local pay page.",
      status: 503,
    },
    PAYMENTS_NOT_FOUND: {
      why: ({ order }: { order: string }) => `[vitehub] No payment has the order ${JSON.stringify(order)}.`,
      fix: "Pass the order id that `payments.checkout()` received.",
      status: 404,
    },
    PAYMENTS_NOT_INSTALLED: {
      why: "[vitehub] The app has no payments. Add server/payments.ts with definePayments().",
      fix: "Add `server/payments.ts` that default-exports `definePayments({ provider: stripe(), onPaid })`, then start or build the app again.",
    },
    PAYMENTS_ON_PAID_FAILED: {
      why: ({ order }: { order: string }) => `[vitehub] onPaid threw for the order ${JSON.stringify(order)}. The order stays paid.`,
      fix: "Read `error.cause` for the error of `onPaid`. Fix it, then run `vitehub payments retry <order>` again.",
      status: 500,
    },
    PAYMENTS_ORDER_CHANGED: {
      why: ({ order }: { order: string }) => `[vitehub] The order ${JSON.stringify(order)} has an open checkout with another amount or currency.`,
      fix: "Keep the amount and currency of an order. Make a new order id for a new price.",
      status: 409,
    },
    PAYMENTS_PROCESSING: {
      why: ({ order }: { order: string }) => `[vitehub] The order ${JSON.stringify(order)} waits for the payment provider: a payment is clearing, its event did not arrive yet, or Payments holds a payment with another amount or currency.`,
      fix: "Read `lastError` of `payments.get(order)`. When it is empty, wait for the webhook. When the event does not arrive, send it again from the dashboard of the provider. When it names another amount or currency, refund that payment and make a new order id.",
      status: 409,
    },
    PAYMENTS_PROVIDER_CHANGED: {
      why: ({ order, from, to }: { order: string, from: string, to: string }) => `[vitehub] The order ${JSON.stringify(order)} has a session of the provider ${JSON.stringify(from)}, and the app now uses ${JSON.stringify(to)}.`,
      fix: "Make a new order id. The payer can still pay the old session, so cancel it at the old provider first.",
      status: 409,
    },
    PAYMENTS_PROVIDER_FAILED: {
      why: ({ provider }: { provider: string }) => `[vitehub] The payment provider ${JSON.stringify(provider)} threw an error. The order did not change.`,
      fix: "Read `error.cause` for the error of the provider, then call `payments.checkout()` again.",
      status: 502,
    },
    PAYMENTS_RETRY_REFUSED: {
      why: ({ order, reason }: { order: string, reason: string }) => `[vitehub] payments.retry() did not run onPaid for the order ${JSON.stringify(order)}: ${reason}.`,
      fix: "Retry runs `onPaid` only for a paid order that no other run holds. Read the order with `vitehub payments get <order>`, then wait for the run or the payment that the reason names.",
      status: 409,
    },
    PAYMENTS_STORE_FAILED: {
      why: ({ action }: { action: string }) => `[vitehub] Payments could not ${action}.`,
      fix: "Read `error.cause`. When it names a missing table or column, run `vitehub database generate` and `vitehub database migrate`.",
      status: 503,
    },
    PAYMENTS_STRIPE_UNREACHABLE: {
      why: "[vitehub] Payments could not reach Stripe.",
      fix: "Read `error.cause` for the network error. Check that the server can open https://api.stripe.com, then try again.",
      status: 502,
    },
  },
})
