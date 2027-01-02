import { isRuntimeRecord } from "../internal/runtime-type.ts"
import { agentDiagnostics } from "../runtime-diagnostics.ts"
import { setAgentChannelDeliveryWorkflowOwnershipResolver, setAgentChannelDeliveryWorkflowResolver } from "../internal/channel-delivery.ts"
import { startingChannelTaskQueue } from "../channel-tasks.ts"
import { createDeclaredWebhookPathMatcher } from "./route-runtime.ts"
import { loadAgentChatRoutes, loadedAgentChatRoutes } from "./chat-routes-loader.ts"

import type { AgentChannelDeliveryWorkflowBinding } from "../internal/channel-delivery.ts"
import type { AgentChannelDefinition, AgentInput, MaybePromise } from "../types.ts"
import type { ViteAgentRouteRuntimeContext } from "./route-runtime.ts"
import type { AgentChannelWebhookRouteHandler, AgentDiscordGatewayRouteOptions, AgentTelegramPollingRouteOptions } from "./routes.ts"
import type { AgentChannelChatRouteHandler, AgentChannelChatRouteHandlerOptions } from "./chat-http-route.ts"
import type { DrainInlineChatInvocationsOptions, DrainInlineChatInvocationsResult } from "./interrupted-chat.ts"
import type { AgentChannelWebhookRouteOptions } from "./route-runtime.ts"

type AgentRoutesModule = typeof import("./routes.ts")
type AgentChatHttpRouteModule = typeof import("./chat-http-route.ts")

let routes: Promise<AgentRoutesModule> | undefined
let chatHttpRoute: Promise<AgentChatHttpRouteModule> | undefined
const routesLoadListeners = new Set<() => void>()

function loadAgentRoutes(): Promise<AgentRoutesModule> {
  if (!routes) {
    routes = import("./routes.ts").catch((error: unknown) => {
      routes = undefined
      throw error
    })
    for (const listener of routesLoadListeners) queueMicrotask(listener)
    routesLoadListeners.clear()
  }
  return routes
}

function loadAgentChatHttpRoute(): Promise<AgentChatHttpRouteModule> {
  if (!chatHttpRoute) {
    chatHttpRoute = import("./chat-http-route.ts").catch((error: unknown) => {
      chatHttpRoute = undefined
      throw error
    })
  }
  return chatHttpRoute
}

/**
 * Call `listener` when a handler first loads the routes module, or now when it has loaded. The generated webhook queue
 * plugin starts the queues then, so a delivery that a request admits always runs under a started queue.
 */
export function onAgentRoutesLoad(listener: () => void): void {
  if (routes) queueMicrotask(listener)
  else routesLoadListeners.add(listener)
}

function lazyFrom<TModule, T>(loadModule: () => Promise<TModule>, create: (module: TModule) => T): () => Promise<T> {
  let value: Promise<T> | undefined
  return () => value ??= loadModule().then(create).catch((error: unknown) => {
    value = undefined
    throw error
  })
}

function lazy<T>(create: (module: AgentRoutesModule) => T): () => Promise<T> {
  return lazyFrom(loadAgentRoutes, create)
}

export function hasChannelChatRoute(agent: AgentInput<ViteAgentRouteRuntimeContext>): boolean {
  if (!isRuntimeRecord(agent) || !isRuntimeRecord(agent.channels) || Array.isArray(agent.channels)) return false
  return Object.values(agent.channels).some((channel) => isRuntimeRecord(channel) && channel.route !== undefined && channel.route !== false)
}

function agentChannelRouteOptions(channelId: string, channel: AgentChannelDefinition): AgentChannelChatRouteHandlerOptions | undefined {
  if (channel.route === undefined || channel.route === false) return undefined
  if (channel.route === true) {
    return {
      channelId,
      origin: channel.kind,
    }
  }
  if (isRuntimeRecord(channel.route) && !Array.isArray(channel.route)) {
    // SAFETY: The owning Agent runtime boundary creates this value with the asserted route contract.
    return {
      channelId,
      origin: channel.kind,
      ...channel.route,
    } as AgentChannelChatRouteHandlerOptions
  }
  throw agentDiagnostics.AGENT_R0840({ message: `[vitehub] Channel "${channelId}" route must be true or an agent chat route options object.` })
}

export function resolveAgentChannelChatRouteHandlerOptions(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  options: AgentChannelChatRouteHandlerOptions = {},
): AgentChannelChatRouteHandlerOptions {
  const channels =
    // SAFETY: The surrounding route guards establish this record shape before the value crosses the internal boundary.
    isRuntimeRecord(agent) && isRuntimeRecord(agent.channels) && !Array.isArray(agent.channels) ? (agent.channels as Record<string, AgentChannelDefinition>) : {}
  const routeEntries = Object.entries(channels)
    .map(([channelId, channel]) => [channelId, agentChannelRouteOptions(channelId, channel)] as const)
    .filter((entry): entry is readonly [string, AgentChannelChatRouteHandlerOptions] => entry[1] !== undefined)

  if (routeEntries.length > 1) {
    throw agentDiagnostics.AGENT_R0841({ message: "[vitehub] createChannelChatRouteHandler() found multiple route-enabled Channels. Keep one route-enabled Channel per generated chat route." })
  }

  const channelOptions = routeEntries[0]?.[1]
  return {
    ...channelOptions,
    ...options,
    admission: options.admission ?? channelOptions?.admission,
    input: options.input ?? channelOptions?.input,
    mapInput: options.mapInput ?? channelOptions?.mapInput,
  }
}

export function createChannelChatRouteHandler(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
  options?: AgentChannelChatRouteHandlerOptions,
): AgentChannelChatRouteHandler {
  resolveAgentChannelChatRouteHandlerOptions(agent, options)
  const load = lazyFrom(loadAgentChatHttpRoute, module => module.createChannelChatRouteHandler(agent, options))
  return Object.assign(
    async (...input: Parameters<AgentChannelChatRouteHandler>) => await (await load())(...input),
    { deliveries: async (...input: Parameters<AgentChannelChatRouteHandler["deliveries"]>) => await (await load()).deliveries(...input) },
  )
}

export function createChannelWebhookRouteHandler(agent: AgentInput<ViteAgentRouteRuntimeContext>): AgentChannelWebhookRouteHandler {
  const load = lazy(module => module.createChannelWebhookRouteHandler(agent))
  return Object.assign(
    async (...input: Parameters<AgentChannelWebhookRouteHandler>) => await (await load())(...input),
    {
      channelState: async (...input: Parameters<AgentChannelWebhookRouteHandler["channelState"]>) => await (await load()).channelState(...input),
      channelStatus: async (...input: Parameters<AgentChannelWebhookRouteHandler["channelStatus"]>) => await (await load()).channelStatus(...input),
      channels: async (...input: Parameters<AgentChannelWebhookRouteHandler["channels"]>) => await (await load()).channels(...input),
      channelIds: async (...input: Parameters<AgentChannelWebhookRouteHandler["channelIds"]>) => await (await load()).channelIds(...input),
      conversation: async (...input: Parameters<AgentChannelWebhookRouteHandler["conversation"]>) => await (await load()).conversation(...input),
      declaredPathMatcher: createDeclaredWebhookPathMatcher(agent),
      deliveries: async (...input: Parameters<AgentChannelWebhookRouteHandler["deliveries"]>) => await (await load()).deliveries(...input),
      poll: async (...input: Parameters<AgentChannelWebhookRouteHandler["poll"]>) => await (await load()).poll(...input),
      resume: (...input: Parameters<AgentChannelWebhookRouteHandler["resume"]>) => {
        const stop = load().then(handler => handler.resume(...input))
        stop.catch((error: unknown) => console.error("[vitehub] Webhook queue resume failed.", error))
        startingChannelTaskQueue(stop)
        return async () => await (await stop.catch(() => undefined))?.()
      },
      threads: async (...input: Parameters<AgentChannelWebhookRouteHandler["threads"]>) => await (await load()).threads(...input),
      warm: async (...input: Parameters<AgentChannelWebhookRouteHandler["warm"]>) => await (await load()).warm(...input),
    },
  )
}

export function createDiscordGatewayHandler(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
): (request: Request, options: AgentDiscordGatewayRouteOptions) => Promise<Response | null> {
  const load = lazyFrom(loadAgentChatRoutes, module => module.createDiscordGatewayHandler(agent))
  return async (request, options) => await (await load())(request, options)
}

export function createDiscordGatewayRouteHandler(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
): (request: Request, options: AgentDiscordGatewayRouteOptions) => Promise<Response> {
  const handle = createDiscordGatewayHandler(agent)
  return async (request, options) => await handle(request, options) ?? new Response(null, { status: 204 })
}

export function createTelegramPollingRouteHandler(
  agent: AgentInput<ViteAgentRouteRuntimeContext>,
): (request: Request, options?: AgentTelegramPollingRouteOptions) => Promise<Response> {
  const load = lazyFrom(loadAgentChatRoutes, module => module.createTelegramPollingRouteHandler(agent))
  return async (request, options) => await (await load())(request, options)
}

/** Drain the inline chat invocations of this process. A process that never loaded the chat routes has none. */
export async function drainInlineChatInvocations(options?: DrainInlineChatInvocationsOptions): Promise<DrainInlineChatInvocationsResult> {
  const loaded = loadedAgentChatRoutes()
  if (!loaded) return { active: 0, interrupted: 0, unsettled: 0 }
  return await (await loaded).drainInlineChatInvocations(options)
}

type AgentChannelDeliveryWorkflowStateResolver = (
  context: ViteAgentRouteRuntimeContext,
  binding: AgentChannelDeliveryWorkflowBinding,
) => MaybePromise<Pick<AgentChannelWebhookRouteOptions, "state" | "webhookState">>

let workflowStateResolver: AgentChannelDeliveryWorkflowStateResolver | undefined

export function setAgentChannelDeliveryWorkflowStateResolver(resolver: AgentChannelDeliveryWorkflowStateResolver): void {
  workflowStateResolver = resolver
}

export function agentChannelDeliveryWorkflowStateResolver(): AgentChannelDeliveryWorkflowStateResolver | undefined {
  return workflowStateResolver
}

/** Resolve the Channel deliveries of Agent workflows. The routes module also installs its resolvers when it loads. */
export function installAgentChannelDeliveryWorkflowResolver(): void {
  setAgentChannelDeliveryWorkflowResolver(async (...input) => await (await loadAgentRoutes()).agentChannelDeliveryWorkflowResolver(...input))
  setAgentChannelDeliveryWorkflowOwnershipResolver(async (agent, context, binding, options) => {
    if (!binding.steer) return
    return await (await loadAgentChatRoutes()).agentChannelDeliveryWorkflowOwnershipResolver(agent, context, binding, options)
  })
}
