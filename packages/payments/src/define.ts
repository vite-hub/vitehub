import { paymentsDiagnostics } from "./errors.ts"

import type { DefinePaymentsOptions, PaymentsDefinition, StripeProvider } from "./types.ts"

const envName = /^[A-Z][A-Z0-9_]*$/

/**
 * Stripe Checkout over `fetch`, with no Stripe SDK. It reads the secret key and the webhook signing secret from the
 * server env when a request needs them, so a build needs neither.
 */
export function stripe(options: { secretKeyEnv?: string, webhookSecretEnv?: string } = {}): StripeProvider {
  const secretKeyEnv = options.secretKeyEnv ?? "STRIPE_SECRET_KEY"
  const webhookSecretEnv = options.webhookSecretEnv ?? "STRIPE_WEBHOOK_SECRET"
  for (const name of [secretKeyEnv, webhookSecretEnv]) {
    if (!envName.test(name)) throw paymentsDiagnostics.PAYMENTS_DEFINITION_INVALID({ message: `stripe(): ${JSON.stringify(name)} is not an env variable name.` })
  }
  return { kind: "stripe", secretKeyEnv, webhookSecretEnv }
}

/** The payments of the app. Put it in `server/payments.ts` as the default export. */
export function definePayments(options: DefinePaymentsOptions): PaymentsDefinition {
  if (options?.provider?.kind !== "stripe") throw paymentsDiagnostics.PAYMENTS_DEFINITION_INVALID({ message: "`provider` must be `stripe()`." })
  if (typeof options.onPaid !== "function") throw paymentsDiagnostics.PAYMENTS_DEFINITION_INVALID({ message: "`onPaid` must be a function that delivers the order." })
  return { "~payments": true, options }
}

export function isPaymentsDefinition(value: unknown): value is PaymentsDefinition {
  return typeof value === "object" && value !== null && Reflect.get(value, "~payments") === true
}
