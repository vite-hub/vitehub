import { githubHmacSignatureFormat, isViteHubBearerSecretEqual, isViteHubSecretEqual, stripeSignatureToleranceSeconds, verifyViteHubHmacSignature, verifyViteHubStripeSignature } from "@vite-hub/internal/secret"
import { parseDuration } from "@vite-hub/runtime"

import { readTrimmedString, serverEnv } from "./server-env.ts"

import type { Duration } from "@vite-hub/runtime"

/** How an inbound webhook proves that the provider sent it. Channels and Agents use the same names. */
export type InboundWebhookSignature =
  | "bearer"
  | "token"
  | "github"
  | "stripe"
  | { type: "hmac-sha256", encoding?: "hex" | "base64", prefix?: string, secretEncoding?: "utf8" | "base64" }
  | { type: "stripe", tolerance?: Duration }

export interface VerifyInboundWebhookInput {
  signature: InboundWebhookSignature
  secret: string
  /** The value of the signature header. */
  header: string
  rawBody: Uint8Array<ArrayBuffer>
  /** When the request first arrived, in milliseconds, so a replay of a stored request is not expired. Defaults to now. */
  receivedAt?: number
}

/** The header that carries the signature, when the signature kind has a fixed one. */
export function inboundWebhookSignatureHeader(signature: InboundWebhookSignature): string | undefined {
  if (signature === "bearer") return "authorization"
  if (signature === "github") return "x-hub-signature-256"
  if (signature === "stripe" || (typeof signature === "object" && signature.type === "stripe")) return "stripe-signature"
  return undefined
}

/** Checks the signature of one inbound webhook request in constant time. It uses no Node API. */
export async function verifyInboundWebhook(input: VerifyInboundWebhookInput): Promise<boolean> {
  const { signature, secret, header, rawBody } = input
  if (signature === "bearer") return isViteHubBearerSecretEqual(header.trim(), secret)
  if (signature === "token") return isViteHubSecretEqual(header, secret)
  if (signature === "github") return await verifyViteHubHmacSignature(secret, header, rawBody, githubHmacSignatureFormat)
  if (signature === "stripe") return await verifyViteHubStripeSignature(secret, header, rawBody, { receivedAt: input.receivedAt, toleranceSeconds: stripeSignatureToleranceSeconds })
  if (signature.type === "stripe") {
    const toleranceSeconds = signature.tolerance === undefined ? stripeSignatureToleranceSeconds : parseDuration(signature.tolerance, "tolerance") / 1000
    return await verifyViteHubStripeSignature(secret, header, rawBody, { receivedAt: input.receivedAt, toleranceSeconds })
  }
  return await verifyViteHubHmacSignature(secret, header, rawBody, signature)
}

/**
 * The value of a server variable: Node's `process.env`, the Cloudflare bindings, and the values of `setEnv()` in app
 * tests. A webhook `secret` string names one.
 */
export function serverVariable(name: string): string | undefined {
  return readTrimmedString(serverEnv(), name)
}
