import type { AgentInput } from "./types.ts"
import type { AgentChannelChatRouteHandler, AgentChannelChatRouteRequestOptions } from "./server/chat-http-route.ts"
import type { AgentChannelWebhookRouteHandler } from "./server/routes.ts"
import type { AgentChannelWebhookRouteOptions } from "./server/route-runtime.ts"

/**
 * What the Channel operations read: the Agents of the app, their webhook handlers, and the options that the webhook
 * routes pass to them (State, identity, capabilities). The generated webhook route module installs it, so the Console
 * reads a conversation with the same State and adapters that the webhook wrote it with.
 */
export interface ChannelsConsoleHost {
  agents: Readonly<Record<string, AgentInput>>
  /**
   * The webhook handler of each Agent. A key that is not in `agents` is the hidden host of a Channel that receives
   * webhooks without an Agent, such as `webhook()`.
   */
  handlers: Readonly<Record<string, AgentChannelWebhookRouteHandler>>
  chatHandlers?: Readonly<Record<string, AgentChannelChatRouteHandler>>
  chatOptions?(agent: string, env?: Record<string, unknown>): AgentChannelChatRouteRequestOptions
  /** The Channels in `server/channels` that only send: no Agent lists them and they receive no webhooks. */
  outbound?: Readonly<Record<string, () => Promise<unknown>>>
  /** The route options of an Agent. `env` is the Cloudflare environment of the call, which a Durable Object State needs. */
  options(agent: string, env?: Record<string, unknown>): AgentChannelWebhookRouteOptions
}

const hostKey: unique symbol = Symbol.for("vitehub.agent.channels-console")
// SAFETY: This module owns the process slot that the generated route module and the operations share.
const scope = globalThis as typeof globalThis & { [hostKey]?: ChannelsConsoleHost }

export function installChannelsConsoleHost(host: ChannelsConsoleHost): void {
  scope[hostKey] = host
}

export function channelsConsoleHost(): ChannelsConsoleHost | undefined {
  return scope[hostKey]
}
