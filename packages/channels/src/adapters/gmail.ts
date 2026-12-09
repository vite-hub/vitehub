import { isRecord } from "@vite-hub/internal/object"

import { gmailCapabilities, type ChannelCapabilities } from "../capabilities.ts"
import { channelEnv } from "../env/channel-env.ts"
import { readHostEnv, type BuiltInEnvContext } from "../env/server-env.ts"
import { channelErrors } from "../error-diagnostics.ts"
import { gmailDefaultBodyLimit, gmailSettings, normalizeGmailLabelSettings, type GmailClient, type GmailLabelSettings, type GmailSettings } from "./gmail-client.ts"

/** Options of `gmail()` that another package adds, such as `prompt` and `instructions` from `vite-hub/agent`. */
export interface GmailAdapterExtensionOptions {}

/** The Channel type of `gmail()` that another package adds, such as the typed `message` from `vite-hub/agent`. */
export interface GmailAdapterDefinitions {}

export type GmailAdapterDefinition = GmailAdapterDefinitions extends { definition: infer TDefinition } ? TDefinition : { readonly kind: "gmail" }

/** The value that `gmail()` returns. An Agent that lists it turns it into an Agent Channel with history and triggers. */
export type GmailChannelAdapter = GmailAdapterDefinition & { readonly channelCapabilities: ChannelCapabilities }

export interface GmailChannelOptions extends GmailAdapterExtensionOptions {
  /** Maximum characters of the plain-text body in message data. Defaults to 10000. */
  bodyLimit?: number
  /**
   * Gmail client that replaces the Google OAuth refresh token client,
   * for example a client that calls Gmail through a credential broker.
   */
  client?: GmailClient
  /**
   * Name of the Google Connection in `server/connections/` that Gmail requests go through, instead of the OAuth refresh
   * token in Server Env `gmail`. The Agent that uses the Channel is the actor, so its `access` rule needs
   * `{ read: true, write: ["fetch"], approve: false }`. The Pub/Sub settings still come from Server Env `gmail`.
   */
  connection?: string
  /** `fetch` for Google OAuth, certificates, and the Gmail API. Defaults to the global `fetch`. */
  fetch?: typeof fetch
  /**
   * Hide user labels that `labels` does not declare from Gmail's label list when `vitehub channels sync` applies.
   * Messages keep the hidden labels, and Gmail search still finds them. Parents of declared nested labels stay visible.
   */
  hideUnmanagedLabels?: boolean
  /**
   * Labels that the Channel manages. `vitehub channels sync` creates them and sets their color and visibility,
   * and message methods create a missing one on first use. Colors must come from `gmailLabelPalette`.
   */
  labels?: Record<string, GmailLabelSettings>
  /**
   * Syncs that try one failing message before the Channel skips it, so that later mail is not blocked.
   * `vitehub channels status` lists skipped messages. Defaults to 5.
   */
  maxAttempts?: number
}

/** The checked options of a `gmail()` value. */
export interface GmailChannelConfig {
  bodyLimit: number
  connection?: string
  labels: Record<string, GmailLabelSettings>
  options: GmailChannelOptions
}

const gmailChannelConfig = Symbol.for("vitehub.channels.gmail")

function gmailLabels(options: GmailChannelOptions): Record<string, GmailLabelSettings> {
  const invalid = (detail: string) => channelErrors.CHANNEL_GMAIL_OPTIONS_INVALID({ detail })
  if (options.bodyLimit !== undefined && (!Number.isSafeInteger(options.bodyLimit) || options.bodyLimit < 1)) {
    throw invalid("bodyLimit must be a positive integer.")
  }
  if (options.maxAttempts !== undefined && (!Number.isSafeInteger(options.maxAttempts) || options.maxAttempts < 1)) {
    throw invalid("maxAttempts must be a positive integer.")
  }
  if (options.hideUnmanagedLabels !== undefined && typeof options.hideUnmanagedLabels !== "boolean") {
    throw invalid("hideUnmanagedLabels must be a boolean.")
  }
  if (options.connection !== undefined && (typeof options.connection !== "string" || !options.connection.trim())) {
    throw invalid("connection must be the non-empty name of a Connection.")
  }
  if (options.connection !== undefined && options.client) {
    throw invalid("takes client or connection, not both.")
  }
  const labels: Record<string, GmailLabelSettings> = Object.create(null)
  for (const [name, label] of Object.entries(options.labels || {})) {
    if (!name.trim()) throw invalid("labels must have non-empty names.")
    if (!isRecord(label)) throw invalid(`label "${name}" must be an object.`)
    const normalized = normalizeGmailLabelSettings(name, label)
    if (typeof normalized === "string") throw invalid(normalized)
    labels[name] = normalized
  }
  return labels
}

/**
 * The Gmail adapter. It reads one mailbox with a Google OAuth refresh token from Server Env `gmail`, a Connection, or
 * your own client. An Agent that lists the Channel starts one Invocation per new Inbox message, from a Pub/Sub push or
 * `pollGmailChannel()`, and `vitehub channels sync` creates the declared labels and renews the Gmail watch.
 */
export function gmail(options?: GmailChannelOptions): GmailChannelAdapter
export function gmail(options: GmailChannelOptions = {}): object {
  const labels = gmailLabels(options)
  const connection = options.connection?.trim()
  const config: GmailChannelConfig = {
    bodyLimit: options.bodyLimit ?? gmailDefaultBodyLimit,
    ...(connection ? { connection } : {}),
    labels,
    options,
  }
  const channel = { kind: "gmail", channelCapabilities: gmailCapabilities }
  Object.defineProperty(channel, gmailChannelConfig, { value: config })
  return channel
}

/** The checked options of a value from `gmail()`, or `undefined` for other values. */
export function getGmailChannelConfig(value: unknown): GmailChannelConfig | undefined {
  if (!isRecord(value)) return undefined
  const config: unknown = Reflect.get(value, gmailChannelConfig)
  return isGmailChannelConfig(config) ? config : undefined
}

function isGmailChannelConfig(value: unknown): value is GmailChannelConfig {
  return isRecord(value) && typeof value.bodyLimit === "number" && isRecord(value.labels) && isRecord(value.options)
}

/** Reads the Gmail settings from Server Env `gmail`, then from the host variables in `gmailEnvNames`. */
export async function readGmailSettings(context: BuiltInEnvContext = {}): Promise<GmailSettings> {
  return gmailSettings(await channelEnv("gmail", context), name => readHostEnv([name], context))
}
