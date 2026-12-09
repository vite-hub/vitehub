import type { Duration } from "@vite-hub/runtime"

import { stripeCapabilities, webhookCapabilities } from "./capabilities.ts"
import type { ChannelWebhookSecret, WebhookAdapterOptions, WebhookChannelAdapter } from "./types.ts"
import { channelsErrorDiagnostics } from "./error-diagnostics.ts"

export { bluesky } from "./bluesky.ts"
export { discord, slack, teams, telegram } from "./adapters/chat-channels.ts"
export { forgejo, github, gitlab } from "./adapters/forge.ts"
export type { ForgeAdapterContext, ForgeAdapterDefinitionOf, ForgeAdapterDefinitions, ForgeAdapterValue, ForgeChannelAdapter, ForgeChannelKind, ForgeChannelOptions, ForgejoAdapterExtensionOptions, ForgejoChannelOptions, GitHubAdapterExtensionOptions, GitHubChannelOptions, GitLabAdapterExtensionOptions } from "./adapters/forge.ts"
export { gmail } from "./adapters/gmail.ts"
export type { GmailAdapterDefinition, GmailAdapterDefinitions, GmailAdapterExtensionOptions, GmailChannelAdapter, GmailChannelOptions } from "./adapters/gmail.ts"
export { createGmailOAuthClient, gmailEnvNames, gmailLabelPalette } from "./adapters/gmail-client.ts"
export type { GmailClient, GmailConnectionFetch, GmailLabelColor, GmailLabelSettings, GmailMessage, GmailModifyInput, GmailOAuthCredentials, GmailRequest, GmailSettings } from "./adapters/gmail-client.ts"
export type { ChatAdapterContext, ChatAdapterDefinitionOf, ChatAdapterDefinitions, ChatAdapterExtensionOptions, ChatAdapterInput, ChatAdapterValue, DiscordChannelOptions, SlackChannelOptions, TeamsAdapterOptions, TeamsChannelOptions, TelegramChannelOptions } from "./adapters/chat-channels.ts"
export type { ChatChannelAdapter, ChatConnector, ChatConnectorAdapter, ChatMention, ChatMessage, ChatMessageOptions, ChatPlatformAdapter, ChatSendOptions, ChatSendReceipt, DiscordAdapterOptions, DiscordConnectorOptions, SlackConnectorOptions, TeamsAdaptiveCardMessage, TeamsChatMessage, TeamsConnectorAdapterOptions, TeamsConnectorOptions, TelegramConnectorAdapterOptions, TelegramConnectorOptions } from "./adapters/chat.ts"
export type { BlueskyAdapterOptions, BlueskyChannelAdapter, BlueskyImage, BlueskyInbound, BlueskyLinkCard, BlueskyMention, BlueskyMessage, BlueskyPost, BlueskyReplyRefs, BlueskySelfLabel } from "./bluesky.ts"

/**
 * Receives webhooks from any HTTP sender. ViteHub checks the signature, stores the delivery, deduplicates it by
 * delivery ID, and retries the `on` target until it succeeds. Set `signature` and `secret`, the name of the server
 * variable that holds the secret, or a function that returns it. Only `secret: false` accepts requests without
 * verification.
 *
 * @example
 * export default defineChannel({
 *   adapter: webhook({ signature: 'github', secret: 'PREFECT_WEBHOOK_SECRET' }),
 *   on: { webhook: event => useQueue('triage').send(event.data) },
 * })
 */
export function webhook<TData = unknown>(options: WebhookAdapterOptions<TData>): WebhookChannelAdapter<TData> {
  const { kind = "webhook", ...webhookOptions } = options
  return { kind, channelCapabilities: webhookCapabilities, webhook: webhookOptions }
}

/** A Stripe event, as Stripe sends it to a webhook endpoint. */
export interface StripeEvent<TObject = Record<string, unknown>> {
  id: string
  object: "event"
  api_version?: string | null
  created: number
  data: {
    object: TObject
    previous_attributes?: Record<string, unknown>
  }
  livemode: boolean
  pending_webhooks: number
  request?: { id: string | null, idempotency_key: string | null } | null
  type: string
}

export interface StripeAdapterOptions {
  /**
   * The name of the server variable that holds the endpoint's signing secret (`whsec_...`), or a function that returns
   * the secret. Defaults to `"STRIPE_WEBHOOK_SECRET"`.
   */
  secret?: ChannelWebhookSecret
  /** Another route next to `/_vitehub/channels/<name>`. A string literal. */
  path?: string
  /** The old webhook State and queue scope to keep when this Channel moves. Needs `@vite-hub/agent`. */
  stateScope?: WebhookAdapterOptions<StripeEvent>["stateScope"]
  /** Maximum age of the signed timestamp, such as `"10m"`. Defaults to `"5m"`. */
  tolerance?: Duration
}

/**
 * Receives Stripe webhooks. The `on` keys are Stripe event types, and the event ID deduplicates retries.
 *
 * @example
 * export default defineChannel({
 *   adapter: stripe(),
 *   on: { 'checkout.session.completed': event => useQueue('fulfil').send(event.data) },
 * })
 */
export function stripe(options: StripeAdapterOptions = {}): WebhookChannelAdapter<StripeEvent> {
  if ("toleranceSeconds" in options) {
    throw channelsErrorDiagnostics.CHANNELS_C0011({ message: "The Stripe webhook adapter sets `toleranceSeconds`, which is now `tolerance`. Set `tolerance` to a duration, such as `tolerance: '30s'`." })
  }
  const adapter = webhook<StripeEvent>({
    kind: "stripe",
    ...(options.path === undefined ? {} : { path: options.path }),
    ...(options.stateScope === undefined ? {} : { stateScope: options.stateScope }),
    signature: options.tolerance === undefined ? "stripe" : { type: "stripe", tolerance: options.tolerance },
    secret: options.secret ?? "STRIPE_WEBHOOK_SECRET",
    event: payload => typeof payload?.type === "string" ? payload.type : undefined,
    id: payload => typeof payload?.id === "string" ? payload.id : undefined,
  })
  return { ...adapter, channelCapabilities: stripeCapabilities }
}
