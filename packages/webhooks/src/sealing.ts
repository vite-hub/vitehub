import { importSealKey, sealWithKey, unsealWithKey } from "@vite-hub/env/seal"
import { isPlainObject } from "@vite-hub/internal/object"
import { decodeViteHubBase64Key } from "@vite-hub/internal/secret"
import { getViteHubTestMode } from "@vite-hub/runtime/internal/test-mode"

import { webhooksErrors } from "./errors.ts"
import { readTrimmedString, serverEnv } from "./server-env.ts"

import type { SealKey } from "@vite-hub/env/seal"

/** The server variable with the key that seals the URL and secret of each member endpoint. */
export const webhooksKeyVariable = "VITEHUB_WEBHOOKS_KEY"

/** The URL and secret of a member endpoint, as the sealed text holds them. */
export interface EndpointTarget {
  url: string
  secret: string
}

/** What a user subscription keeps next to its URL and secret, sealed with them: never in a readable column. */
export interface SubscriptionMeta {
  events: string[]
  /** `subject` limits the subscription to one resource of the app, such as a comments page. */
  scope: { subject?: { kind: string, id: string } }
  /** `unverified` until a challenge proof, then `verified`. Only `active` gets events. `paused` keeps its proof. */
  state: "unverified" | "verified" | "active" | "paused"
  verifiedAt?: number
  /** Only events emitted after this activation or change of scope may reach this URL. */
  activeSince?: number
  /** When the last challenge went out, so a user cannot use the test as a request cannon. */
  testedAt?: number
}

type KeyError = ReturnType<typeof webhooksErrors.WEBHOOKS_KEY_UNSET | typeof webhooksErrors.WEBHOOKS_KEY_INVALID>

let cached: { value: string, key: Promise<SealKey> } | undefined

function testKey(): string | undefined {
  return getViteHubTestMode()?.backend("webhooks:key", () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))))
}

async function endpointKey(developmentKey: string | undefined): Promise<[KeyError, undefined] | [undefined, SealKey]> {
  const value = readTrimmedString(serverEnv(), webhooksKeyVariable) ?? testKey() ?? developmentKey
  if (!value) return [webhooksErrors.WEBHOOKS_KEY_UNSET(), undefined]
  if (cached?.value !== value) {
    const raw = decodeViteHubBase64Key(value)
    if (raw?.byteLength !== 32) return [webhooksErrors.WEBHOOKS_KEY_INVALID({ problem: "the value is not 32 bytes in base64" }), undefined]
    cached = { value, key: importSealKey(raw) }
  }
  return [undefined, await cached.key]
}

function additionalData(endpoint: { id: string, owner: string }): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(`vitehub:webhooks:endpoint:${JSON.stringify([endpoint.id, endpoint.owner])}`)
}

export async function sealEndpoint(endpoint: { id: string, owner: string }, target: EndpointTarget, developmentKey: string | undefined, subscription?: SubscriptionMeta): Promise<[KeyError, undefined] | [undefined, string]> {
  const [error, key] = await endpointKey(developmentKey)
  if (error) return [error, undefined]
  return [undefined, await sealWithKey(key, additionalData(endpoint), JSON.stringify({ url: target.url, secret: target.secret, ...subscription ? { subscription } : {} }))]
}

async function unsealEndpointRecord(endpoint: { id: string, owner: string, sealed: string }, developmentKey: string | undefined): Promise<[KeyError, undefined] | [undefined, Record<string, unknown>]> {
  const [error, key] = await endpointKey(developmentKey)
  if (error) return [error, undefined]
  let value: unknown
  try {
    value = JSON.parse(await unsealWithKey(key, additionalData(endpoint), endpoint.sealed))
  }
  catch {
    return [webhooksErrors.WEBHOOKS_KEY_INVALID({ problem: "it is not the key that sealed this endpoint" }), undefined]
  }
  return [undefined, isPlainObject(value) ? value : {}]
}

/** Opens the sealed URL, secret, and subscription meta of a user subscription. */
export async function unsealSubscription(endpoint: { id: string, owner: string, sealed: string }, developmentKey: string | undefined): Promise<[KeyError, undefined] | [undefined, EndpointTarget & { subscription: SubscriptionMeta }]> {
  const [error, record] = await unsealEndpointRecord(endpoint, developmentKey)
  if (error) return [error, undefined]
  const { url, secret, subscription } = record
  if (typeof url !== "string" || typeof secret !== "string" || typeof subscription !== "object" || subscription === null) return [webhooksErrors.WEBHOOKS_KEY_INVALID({ problem: "the sealed endpoint is not a subscription" }), undefined]
  // SAFETY: only sealEndpoint() writes this sealed text, with a SubscriptionMeta.
  return [undefined, { url, secret, subscription: subscription as SubscriptionMeta }]
}

export async function unsealEndpoint(endpoint: { id: string, owner: string, sealed: string }, developmentKey: string | undefined): Promise<[KeyError, undefined] | [undefined, EndpointTarget]> {
  const [error, record] = await unsealEndpointRecord(endpoint, developmentKey)
  if (error) return [error, undefined]
  const { url, secret } = record
  if (typeof url !== "string" || typeof secret !== "string") return [webhooksErrors.WEBHOOKS_KEY_INVALID({ problem: "the sealed endpoint has no URL or secret" }), undefined]
  return [undefined, { url, secret }]
}

/**
 * Seals `text` with `VITEHUB_WEBHOOKS_KEY` for another package that keeps a receiver's secret before it becomes a member
 * endpoint, such as the setup code of Comments Send. `label` binds the sealed text to one row: open it with the same one.
 */
export async function sealWebhooksText(label: string, text: string, developmentKey?: string): Promise<[KeyError, undefined] | [undefined, string]> {
  const [error, key] = await endpointKey(developmentKey)
  if (error) return [error, undefined]
  return [undefined, await sealWithKey(key, new TextEncoder().encode(`vitehub:webhooks:text:${label}`), text)]
}

/** Opens the text that `sealWebhooksText()` sealed with the same `label`. */
export async function unsealWebhooksText(label: string, sealed: string, developmentKey?: string): Promise<[KeyError, undefined] | [undefined, string]> {
  const [error, key] = await endpointKey(developmentKey)
  if (error) return [error, undefined]
  try {
    return [undefined, await unsealWithKey(key, new TextEncoder().encode(`vitehub:webhooks:text:${label}`), sealed)]
  }
  catch {
    return [webhooksErrors.WEBHOOKS_KEY_INVALID({ problem: "it is not the key that sealed this text" }), undefined]
  }
}

export const sealedMemberBodyPrefix = "vitehub:sealed-member-body:"

export function memberBodyLabel(webhook: string, event: string): string {
  return `delivery:${JSON.stringify([webhook, event])}`
}
