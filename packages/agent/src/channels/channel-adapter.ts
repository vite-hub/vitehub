/*
 * The base of every built-in Agent Channel.
 * Owns: `AgentChannelOptions`, `channelAdapter()`, which validates the `message` and `history` definitions, checks webhook
 * verification, and adds the default delivery effects, the simulated Channel options, and `defineChannelTrigger()`.
 * Invariants: every Channel factory in this folder builds its Channel with `channelAdapter()`. A webhook registration
 * with an old signature name or a `secret` that is not a variable name fails when the Channel is defined.
 * Does not: know a platform. The platform Channels in the other modules of this folder pass their own options.
 */
import { parseDuration, type Duration } from "@vite-hub/runtime"
import type { WorkspaceName } from "@vite-hub/workspace"
import { agentDiagnostics } from "../agent-diagnostics.ts"
import { channelDeliveryHandlers } from "../internal/channel-delivery-handlers.ts"
import { createSimulatedChatAdapter, isChannelSimulated } from "../internal/channel-simulation.ts"
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import type { AgentChannelChatRouteBody, AgentChannelChatRouteHandlerOptions } from "../server.ts"
import type {
  AgentChannelDefinition,
  AgentChannelDefinitionOf,
  AgentChannelDeliveryEffects,
  AgentChannelHistory,
  AgentChannelMessageDefinition,
  AgentChannelMessageMethods,
  AgentChannelTriggerContext,
  AgentChannelWebhookRegistrationDefinition,
  AgentDurableChannelTriggerContext,
  AgentMessageChannelSettings,
  AgentRuntimeConfig,
  AgentTriggerDefinition,
} from "../types.ts"
import { customTitleEffectChannels, messageChannelDeliveryEffects } from "./message-delivery.ts"

export interface AgentChannelOptions<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  TBody extends AgentChannelChatRouteBody = AgentChannelChatRouteBody,
  TAuth = unknown,
  TData = unknown,
  TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = AgentChannelMessageMethods<TRuntimeConfig, TData>,
  THistoryItem = unknown,
> {
  adapter?: AgentChannelDefinition<TRuntimeConfig>["adapter"]
  capabilities?: AgentChannelDefinition<TRuntimeConfig>["capabilities"]
  driver?: AgentChannelDefinition<TRuntimeConfig>["driver"]
  identity?: AgentChannelDefinition<TRuntimeConfig>["identity"]
  history?: AgentChannelHistory<THistoryItem>
  instructions?: AgentChannelDefinition<TRuntimeConfig>["instructions"]
  message?: AgentChannelMessageDefinition<TRuntimeConfig, TData, TMethods>
  messages?: false | AgentMessageChannelSettings<TRuntimeConfig>
  route?: boolean | AgentChannelChatRouteHandlerOptions<TBody, TAuth>
  transcripts?: AgentChannelDefinition<TRuntimeConfig>["transcripts"]
  triggers?: AgentChannelDefinition<TRuntimeConfig>["triggers"]
  webhooks?: AgentChannelDefinition<TRuntimeConfig>["webhooks"]
}

type AgentChannelDefinitionOptions<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  TData = unknown,
  TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = AgentChannelMessageMethods<TRuntimeConfig, TData>,
  THistoryItem = unknown,
> = Omit<AgentChannelDefinition<TRuntimeConfig>, "history" | "kind" | "message"> & {
  effects?: AgentChannelDeliveryEffects<TRuntimeConfig>
  /** Past messages that `replayChannel()` sends through a trigger. */
  history?: AgentChannelHistory<THistoryItem>
  /** Message data and the methods that hooks call through `event.message`. */
  message?: AgentChannelMessageDefinition<TRuntimeConfig, TData, TMethods>
}

const reservedChannelMessageMethodNames = new Set(["channel", "data", "kind"])

function validateChannelMessageDefinition(kind: string, message: unknown): void {
  if (message === undefined) return
  if (!isRuntimeRecord(message)) {
    throw agentDiagnostics.AGENT_CHANNEL_MESSAGE_INVALID({ kind, option: "message" })
  }
  if (message.methods === undefined) return
  if (!isRuntimeRecord(message.methods)) {
    throw agentDiagnostics.AGENT_CHANNEL_MESSAGE_INVALID({ kind, option: "message: { methods }" })
  }
  for (const [name, method] of Object.entries(message.methods)) {
    if (reservedChannelMessageMethodNames.has(name)) {
      throw agentDiagnostics.AGENT_R0929({ message: `[vitehub] Channel "${kind}" message method "${name}" uses a reserved name. Reserved names: channel, data, kind.` })
    }
    if (typeof method === "function") continue
    if (isRuntimeRecord(method) && method.read === true && typeof method.handler === "function") continue
    throw agentDiagnostics.AGENT_CHANNEL_MESSAGE_METHOD_INVALID({ kind, name })
  }
}

function validateChannelHistoryDefinition(kind: string, history: unknown, triggers: unknown): void {
  if (history === undefined) return
  const invalid = (detail: string) => agentDiagnostics.AGENT_CHANNEL_HISTORY_INVALID({ kind, detail })
  if (!isRuntimeRecord(history)) throw invalid("expects an object.")
  const collection = history.collection
  if (!isRuntimeRecord(collection) || typeof collection.page !== "function" || typeof collection.parseQuery !== "function") {
    throw invalid("requires a Collection from defineCollection().")
  }
  if (typeof history.key !== "function") throw invalid("requires key(item).")
  if (history.thread !== undefined && typeof history.thread !== "function") throw invalid("thread(item) must be a function when provided.")
  if (history.invocationItem !== undefined && typeof history.invocationItem !== "function") throw invalid("invocationItem(invocation) must be a function when provided.")
  const names = isRuntimeRecord(triggers) ? Object.keys(triggers) : []
  if (history.trigger === undefined) {
    if (names.length !== 1) throw invalid(`requires trigger when the Channel has ${names.length} triggers.`)
    return
  }
  if (typeof history.trigger !== "string" || !names.includes(history.trigger)) {
    throw invalid(`trigger must name one of the Channel triggers: ${names.join(", ") || "none"}.`)
  }
}

/**
 * The adapter of a platform that has no built-in one, such as your own Chat SDK adapter, for
 * `defineChannel({ adapter })`, from `vite-hub/channels/adapters`. `message.methods` become calls on `event.message` in Agent
 * hooks. A method receives the Channel context first; `context.message` is the data that the trigger returned.
 *
 * @example
 * export default defineChannel({ adapter: channelAdapter('whatsapp', { adapter: createWhatsAppAdapter() }) })
 */
export function channelAdapter<
  TKind extends string,
  const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData>,
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  TData = unknown,
  THistoryItem = unknown,
>(
  kind: TKind,
  definitionOptions: AgentChannelDefinitionOptions<TRuntimeConfig, TData, TMethods, THistoryItem> = {},
): AgentChannelDefinitionOf<TRuntimeConfig, TKind, TData, TMethods> {
  if (typeof kind !== "string" || !kind.trim()) {
    throw agentDiagnostics.AGENT_R0371({ message: "[vitehub] channelAdapter() requires a non-empty Channel kind." })
  }
  const options = isChannelSimulated(kind) ? simulatedChannelOptions(kind, definitionOptions) : definitionOptions
  if (options.instructions !== undefined && (typeof options.instructions !== "string" || !options.instructions.trim())) {
    throw agentDiagnostics.AGENT_R0557({ message: `[vitehub] Channel "${kind}" instructions must be a non-empty string.` })
  }
  validateChannelMessageDefinition(kind, options.message)
  validateChannelHistoryDefinition(kind, options.history, options.triggers)
  assertChannelWebhookVerification(kind, options)
  const messages: false | AgentMessageChannelSettings<TRuntimeConfig> =
    // SAFETY: An omitted message configuration selects the default settings object.
    options.messages === undefined ? {} as AgentMessageChannelSettings<TRuntimeConfig> : options.messages
  const handlers = messages !== false && options.adapter
    ? messageChannelDeliveryEffects(options.effects ?? options[channelDeliveryHandlers])
    : options.effects ?? options[channelDeliveryHandlers]
  const channel = {
    ...options,
    ...(handlers ? { [channelDeliveryHandlers]: handlers } : {}),
    kind,
    messages,
  }
  if (options[channelDeliveryHandlers]?.title || options.message?.methods?.title) customTitleEffectChannels.add(channel)
  // SAFETY: channelAdapter constructs the validated definition while preserving the generic method type.
  return channel as AgentChannelDefinitionOf<TRuntimeConfig, TKind, TData, TMethods>
}

/**
 * A simulated chat Channel keeps its kind, instructions, and message settings, and swaps its provider for the
 * simulated chat: no credentials, no webhook verification, no polling or Gateway listener.
 */
function simulatedChannelOptions<
  TRuntimeConfig extends AgentRuntimeConfig,
  TData,
  TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData>,
  THistoryItem,
>(
  kind: string,
  options: AgentChannelDefinitionOptions<TRuntimeConfig, TData, TMethods, THistoryItem>,
): AgentChannelDefinitionOptions<TRuntimeConfig, TData, TMethods, THistoryItem> {
  const { listener: _listener, webhooks, ...rest } = options
  return {
    ...rest,
    adapter: () => createSimulatedChatAdapter(kind),
    webhooks: Array.isArray(webhooks)
      ? webhooks.map(registration => ({ ...registration, secret: false }))
      : webhooks && typeof webhooks === "object" ? { ...webhooks, secret: false } : { secret: false },
  }
}

/**
 * Every webhook registration of a Channel that ViteHub verifies must declare how: a secret, a secret header, or a
 * signature. `secret: false` accepts unsigned requests on purpose. A Chat SDK adapter verifies its own message
 * webhooks, so the Channel's `webhooks` are checked only with `messages: false`. A trigger's own `webhooks` never
 * reach a Chat SDK adapter, so they are always checked.
 */
function assertChannelWebhookVerification<TRuntimeConfig extends AgentRuntimeConfig>(
  kind: string,
  options: Pick<AgentChannelDefinitionOptions<TRuntimeConfig, unknown, never, unknown>, "messages" | "triggers" | "webhooks">,
): void {
  const check = (owner: string, webhooks: AgentChannelDefinition<TRuntimeConfig>["webhooks"]) => {
    if (webhooks === undefined || webhooks === false) return
    const registrations: AgentChannelWebhookRegistrationDefinition<TRuntimeConfig>[] = webhooks === true ? [{}] : Array.isArray(webhooks) ? webhooks : [webhooks]
    for (const registration of registrations) {
      if (registration.secret !== undefined || registration.signature !== undefined || registration.secretHeader !== undefined) continue
      throw agentDiagnostics.AGENT_R1044({ registration: registration.id || owner })
    }
  }
  // An old option name explains more than "does not verify", so it fails first.
  assertWebhookRegistrationNames(kind, options.webhooks)
  for (const [name, trigger] of Object.entries(options.triggers || {})) assertWebhookRegistrationNames(`${kind}.${name}`, trigger.webhooks)
  if (options.messages === false) check(kind, options.webhooks)
  for (const [name, trigger] of Object.entries(options.triggers || {})) check(`${kind}.${name}`, trigger.webhooks)
}

/** A server variable name, as Webhooks and Channels accept it in `secret`. */
const webhookSecretVariableName = /^[A-Z_][A-Z0-9_]*$/i

/** Signature names before they followed `defineWebhook({ signature })`. */
const renamedWebhookSignatures: Record<string, string> = { "github-sha256": "`signature: \"github\"`", "stripe-sha256": "`signature: \"stripe\"`" }

/**
 * Webhook registrations use the names of Webhooks and Channels. An old name fails when the Channel or trigger is
 * defined, with the new name in the error, and a `secret` string must be a server variable name.
 */
export function assertWebhookRegistrationNames(owner: string, webhooks: unknown): void {
  if (!isRuntimeRecord(webhooks) && !Array.isArray(webhooks)) return
  for (const registration of Array.isArray(webhooks) ? webhooks : [webhooks]) {
    if (!isRuntimeRecord(registration)) continue
    const id = typeof registration.id === "string" && registration.id ? registration.id : owner
    const renamed = (from: string, to: string) => agentDiagnostics.AGENT_WEBHOOK_OPTION_RENAMED({ registration: id, from, to })
    if (Object.hasOwn(registration, "secretToken")) throw renamed("`secretToken`", "`secret`, the name of the server variable that holds the secret or a function that returns it")
    const signature = registration.signature
    if (typeof signature === "string" && Object.hasOwn(renamedWebhookSignatures, signature)) throw renamed(`\`signature: "${signature}"\``, renamedWebhookSignatures[signature]!)
    if (isRuntimeRecord(signature) && Object.hasOwn(signature, "preset")) throw renamed("`signature: { preset }`", "`signature: { type }`")
    if (isRuntimeRecord(signature) && Object.hasOwn(signature, "toleranceSeconds")) throw renamed("`toleranceSeconds`", "`tolerance`, a duration such as `\"5m\"`")
    if (isRuntimeRecord(signature) && signature.type === "stripe" && signature.tolerance !== undefined) parseDuration(signature.tolerance as Duration, "signature.tolerance")
    // Do not print the string: it can be a secret value from before `secret` named a variable.
    if (typeof registration.secret === "string" && !webhookSecretVariableName.test(registration.secret)) {
      throw agentDiagnostics.AGENT_WEBHOOK_SECRET_NAME_INVALID({ registration: id })
    }
  }
}

/**
 * A Channel trigger. With `durableState: true`, `invoke` gets `AgentDurableChannelTriggerContext`. It is the same
 * trigger as `defineChannelTrigger()` from `vite-hub/channels`, typed without the module augmentation, so Agent code
 * and presets get these types also when a program loads two copies of the Agent types.
 */
export function defineChannelTrigger<
  TInput,
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
>(definition: AgentTriggerDefinition<TRuntimeConfig, WorkspaceName, TInput, CALL_OPTIONS, AgentDurableChannelTriggerContext<TRuntimeConfig>> & { durableState: true }): typeof definition
export function defineChannelTrigger<
  TInput,
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
>(definition: AgentTriggerDefinition<TRuntimeConfig, WorkspaceName, TInput, CALL_OPTIONS, AgentChannelTriggerContext<TRuntimeConfig>> & { durableState?: false }): typeof definition
export function defineChannelTrigger<TDefinition>(definition: TDefinition): TDefinition {
  if (isRuntimeRecord(definition)) assertWebhookRegistrationNames("trigger", definition.webhooks)
  return definition
}
