export const channelSyncProviderHeader = "x-vitehub-channel-provider"

type ChannelSyncAction = "create" | "delete" | "none" | "update"

export interface ChannelSyncPlan {
  action: ChannelSyncAction
  /** One line per planned provider change, for human output. */
  changes?: string[]
  current: Record<string, unknown>
  desired: Record<string, unknown>
  destructive?: boolean
  unverifiable?: string[]
}

export interface ChannelSyncProvider {
  apply: (plan: ChannelSyncPlan, fetchImpl: typeof fetch) => Promise<Record<string, unknown>>
  /**
   * `webhook` registers the deployed webhook URL, `disabled` removes it, and `account` synchronizes
   * provider account resources that do not depend on the deployment origin.
   */
  mode: "account" | "disabled" | "webhook"
  plan: (input: {
    desiredUrl?: string
    fetch: typeof fetch
    force: boolean
  }) => Promise<ChannelSyncPlan>
  /** Opaque provider resource identity used only to reject conflicting local plans. */
  resourceKey?: unknown
  /** Resource identities including the deployed URL, checked before planning. */
  resourceKeys?: (desiredUrl: string | undefined) => readonly unknown[]
  /** Raw current URL for origin checks when the printable plan is redacted. */
  currentWebhookUrl?: (plan: ChannelSyncPlan) => string | undefined
}

/** How `vitehub channels sync` finds the provider of a Channel. The host passes its own context and Channel. */
export interface ChannelSyncDefinition<TContext = unknown, TChannel = unknown> {
  provider: string
  resolve: (context: TContext, channel: TChannel) => ChannelSyncProvider | undefined | Promise<ChannelSyncProvider | undefined>
}

const channelSyncDefinition: unique symbol = Symbol.for("vitehub.channels.syncDefinition")

export function withChannelSyncDefinition<TChannel extends object, TContext>(
  channel: TChannel,
  definition: ChannelSyncDefinition<TContext, TChannel>,
): TChannel {
  Object.defineProperty(channel, channelSyncDefinition, {
    configurable: true,
    enumerable: true,
    value: definition,
  })
  return channel
}

export function getChannelSyncDefinition<TChannel extends object>(
  channel: TChannel,
): ChannelSyncDefinition<unknown, TChannel> | undefined {
  // SAFETY: Only withChannelSyncDefinition() sets this key, with a definition for this Channel.
  return (channel as TChannel & { [channelSyncDefinition]?: ChannelSyncDefinition<unknown, TChannel> })[channelSyncDefinition]
}
