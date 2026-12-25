import { parseDuration } from "@vite-hub/runtime"
import { runFailedEventNames } from "@vite-hub/runtime/internal/run-failed"

import { webhooksErrors } from "./errors.ts"

import type { Duration } from "@vite-hub/runtime"
import type { BuiltinHubEvents } from "@vite-hub/runtime/internal/hub-events"
import type { RunFailedEventName } from "@vite-hub/runtime/internal/run-failed"

/** How a delivery is signed. Both use HMAC-SHA256 of the raw body with the secret. */
export type WebhookSignature = "github" | "stripe"

/**
 * An event that ViteHub sends by itself, with no `sendWebhook()` call: an Agent Invocation, a Workflow run, a Schedule run,
 * or a Queue job that ended in failure with no retry left, or an `onPaid` of Payments that threw.
 */
export type WebhookEvent = RunFailedEventName

/**
 * An event name a webhook can list: a failed run, a built-in Hub event such as `"forms.submit"`, or an event of the app,
 * declared in `HubEvents` of `vite-hub/events`.
 */
export type WebhookEventName = "@queue.failed" | "@payment.failed" | RunFailedEventName | keyof BuiltinHubEvents | (string & {})

/** What `defineWebhook()` accepts. */
export interface WebhookOptions {
  /**
   * The name of the server variable that holds the receiver URL, such as `"T3_WEBHOOK_URL"`. It is a name, not the URL,
   * because a URL often holds a token.
   */
  url: string
  /** The name of the server variable that holds the signing secret, such as `"T3_WEBHOOK_SECRET"`. */
  secret: string
  /**
   * `"github"` (default) sends `x-hub-signature-256: sha256=<hex>`. `"stripe"` sends
   * `stripe-signature: t=<time>,v1=<hex>`. `verifyWebhook()` from `@vite-hub/env` checks both.
   */
  signature?: WebhookSignature
  /**
   * Wait this long after the last send before one delivery, such as `"30m"`. Each send in the window replaces the body
   * and restarts the wait. Sends with the same `key` collapse, and the key defaults to the webhook name. At most `"1d"`.
   * Without it, each send is delivered at once.
   */
  debounce?: Duration
  /**
   * Events that ViteHub sends to this webhook by itself. A failed run, `"invocation.failed"`, `"workflow.failed"`,
   * `"schedule.failed"`, `"@queue.failed"`, or `"@payment.failed"`, is sent once, on the first payment failure or when no retry is left. Any other
   * name is an event of `vite-hub/events`, such as `"forms.submit"` or one that the app declares: each is sent once,
   * signed, with `x-vitehub-event` set to its name, and needs no file in `server/events/`.
   */
  events?: readonly WebhookEventName[]
}

/** A webhook of `server/webhooks/<name>.ts`. */
export interface WebhookDefinition {
  readonly url: string
  readonly secret: string
  readonly signature: WebhookSignature
  /** The debounce in milliseconds. `0` delivers each send at once. */
  readonly debounceMs: number
  /** The events that ViteHub sends to this webhook by itself. */
  readonly events: readonly WebhookEventName[]
}

const definitionBrand = Symbol.for("vitehub.webhooks.definition")

/** 24 hours: the longest delay of Cloudflare Queues, the shortest of every host. */
export const maxDebounceMs = 24 * 60 * 60 * 1000

const variableName = /^[A-Z_][A-Z0-9_]*$/i

const eventName = /^[a-z0-9][a-z0-9._:-]{0,127}$/

/** The two newer alerts need an explicit opt-in because apps can already use their names. */
export function failureSubscription(name: RunFailedEventName): string {
  return name === "queue.failed" || name === "payment.failed" ? `@${name}` : name
}

export function isExclusiveFailureEvent(name: string): boolean {
  return runFailedEventNames.some(failed => failureSubscription(failed) === name)
}

function invalid(message: string): Error {
  return webhooksErrors.WEBHOOKS_DEFINITION_INVALID({ message: `[vitehub] ${message}` })
}

/**
 * Defines a webhook: where ViteHub sends events, how it signs them, and how long it waits to collapse them. Default-export
 * it from `server/webhooks/<name>.ts`, then call `sendWebhook("<name>", body)` from server code, or list `events` that
 * ViteHub sends by itself.
 *
 * ```ts [server/webhooks/t3.ts]
 * import { defineWebhook } from "@vite-hub/webhooks"
 *
 * export default defineWebhook({
 *   url: "T3_WEBHOOK_URL",
 *   secret: "T3_WEBHOOK_SECRET",
 *   debounce: "30m",
 * })
 * ```
 */
export function defineWebhook(options: WebhookOptions): WebhookDefinition {
  for (const key of ["url", "secret"] as const) {
    const value: unknown = options?.[key]
    if (typeof value !== "string" || !variableName.test(value)) {
      throw invalid(`\`${key}\` must be the name of a server variable, such as ${key === "url" ? "\"T3_WEBHOOK_URL\"" : "\"T3_WEBHOOK_SECRET\""}, not ${JSON.stringify(value)}.`)
    }
  }
  const signature = options.signature ?? "github"
  if (signature !== "github" && signature !== "stripe") throw invalid(`\`signature\` must be "github" or "stripe", not ${JSON.stringify(signature)}.`)
  const debounceMs = options.debounce === undefined ? 0 : parseDuration(options.debounce, "debounce")
  if (debounceMs > maxDebounceMs) throw webhooksErrors.WEBHOOKS_DEBOUNCE_TOO_LONG({ debounce: JSON.stringify(options.debounce) })
  const listed: unknown = options.events ?? []
  if (!Array.isArray(listed)) throw invalid(`\`events\` must be a list such as ["workflow.failed"], not ${JSON.stringify(listed)}.`)
  const items: readonly unknown[] = listed
  const events = new Set<string>()
  for (const event of items) {
    if (typeof event !== "string" || (!eventName.test(event) && !isExclusiveFailureEvent(event))) throw invalid(`\`events\` lists ${JSON.stringify(event)}. Use an event name of lowercase letters, digits, dots, dashes, and colons, such as "forms.submit" or "workflow.failed".`)
    events.add(event)
  }
  return Object.defineProperty({ url: options.url, secret: options.secret, signature, debounceMs, events: [...events] }, definitionBrand, { value: true })
}

export function isWebhookDefinition(value: unknown): value is WebhookDefinition {
  return typeof value === "object" && value !== null && Reflect.get(value, definitionBrand) === true
}

/** How long Webhooks keeps finished deliveries, from when they finished. `false` keeps them. */
export interface WebhooksRetention {
  /** Sent and cancelled deliveries, inbox deliveries included. Default: `"7 days"`. */
  sent?: Duration | false
  /** Dead deliveries, which people may still look into. Default: `"30 days"`. */
  dead?: Duration | false
}

/** The retention in milliseconds. `null` keeps the deliveries. */
export interface ResolvedWebhooksRetention {
  sentMs: number | null
  deadMs: number | null
}

const defaultRetention = { sent: "7 days", dead: "30 days" } as const satisfies Required<WebhooksRetention>

/** Reads `webhooks.retention` of `vitehub()`. A value of the wrong shape throws `WEBHOOKS_RETENTION_INVALID`. */
export function resolveWebhooksRetention(value: unknown = {}): ResolvedWebhooksRetention {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw webhooksErrors.WEBHOOKS_RETENTION_INVALID({ problem: `it is ${JSON.stringify(value)}, not an object` })
  const unknown = Object.keys(value).find(key => key !== "sent" && key !== "dead")
  if (unknown !== undefined) throw webhooksErrors.WEBHOOKS_RETENTION_INVALID({ problem: `it has the key ${JSON.stringify(unknown)}` })
  const read = (key: "sent" | "dead"): number | null => {
    const configured: unknown = Reflect.get(value, key)
    const duration = configured === undefined ? defaultRetention[key] : configured
    if (duration === false) return null
    if (typeof duration !== "string") throw webhooksErrors.WEBHOOKS_RETENTION_INVALID({ problem: `\`${key}\` is ${JSON.stringify(duration)}` })
    // SAFETY: parseDuration() checks the text and throws RUNTIME_DURATION_INVALID for a string that is not a Duration.
    return parseDuration(duration as Duration, `webhooks.retention.${key}`)
  }
  return { sentMs: read("sent"), deadMs: read("dead") }
}
