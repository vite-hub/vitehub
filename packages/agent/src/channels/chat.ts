import type { TelegramAdapterConfig } from "@chat-adapter/telegram"
import { resolveRuntimeValue } from "@vite-hub/runtime/internal/context"
import { discordCapabilities, slackCapabilities, teamsCapabilities, telegramCapabilities } from "@vite-hub/channels/capabilities"
import type { ChatChannelAdapter, DiscordAdapterOptions, DiscordConnectorOptions, SlackConnectorOptions, TeamsChatMessage, TeamsConnectorAdapterOptions, TeamsConnectorOptions, TelegramConnectorOptions } from "@vite-hub/channels/adapters"
import type { Adapter } from "chat"
import { agentDiagnostics } from "../agent-diagnostics.ts"
import { channelEnvValue } from "@vite-hub/channels/server"
import { cleanSecret, createDiscordAdapterFromEnv, createTeamsAdapterFromEnv, createTelegramAdapterFromEnv, createTelegramChannelSyncProvider, discordConnector, isChatAdapter, receiveOnlySlackCapabilities, slackConnector, teamsConnector, telegramConnector, withChannelSyncDefinition, withChatSend } from "@vite-hub/channels/server/internal"
import type { BuiltInEnvContext } from "@vite-hub/channels/server/internal"
import { withAgentChannelHistoryDefinition } from "../internal/channel-history.ts"
import { defineMessageChannelInstructions } from "../internal/channels.ts"
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import { serverVariable } from "@vite-hub/webhooks/verify"
import type { AgentChannelChatRouteBody } from "../server.ts"
import type {
  AgentCallbackContext,
  AgentChannelDefinition,
  AgentChannelDefinitionOf,
  AgentChannelMessageDefinition,
  AgentChannelMessageMethods,
  AgentChannelWebhookRegistrationDefinition,
  AgentRuntimeConfig,
  AgentWebhookSecret,
  MaybeResolvable,
} from "../types.ts"
import { channelAdapter, type AgentChannelOptions } from "./channel-adapter.ts"
import { isAdapter, isResolver } from "./values.ts"

export interface DiscordChannelOptions<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = AgentChannelMessageMethods<TRuntimeConfig, TData>, THistoryItem = unknown>
  extends Omit<AgentChannelOptions<TRuntimeConfig, AgentChannelChatRouteBody, unknown, TData, TMethods, THistoryItem>, "adapter"> {
  adapter?: true | DiscordAdapterOptions | AgentChannelOptions<TRuntimeConfig>["adapter"]
}

/**
 * Options for the Microsoft Teams adapter. A credential that you omit is read from
 * `env.server.teams`: TEAMS_APP_ID, TEAMS_APP_PASSWORD, TEAMS_APP_TENANT_ID, and TEAMS_API_URL.
 */
export interface TeamsAdapterOptions extends Omit<TeamsConnectorAdapterOptions, "appId"> {
  appId?: MaybeResolvable<string, AgentCallbackContext<AgentRuntimeConfig>>
}

export interface TeamsChannelOptions<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = AgentChannelMessageMethods<TRuntimeConfig, TData>, THistoryItem = unknown>
  extends Omit<AgentChannelOptions<TRuntimeConfig, AgentChannelChatRouteBody, unknown, TData, TMethods, THistoryItem>, "adapter"> {
  /** Adapter options, or your own adapter or adapter factory. When omitted, ViteHub builds the adapter from `env.server.teams`. */
  adapter?: true | TeamsAdapterOptions | AgentChannelOptions<TRuntimeConfig>["adapter"]
}

type TelegramChannelValue<T, TRuntimeConfig extends AgentRuntimeConfig> =
  MaybeResolvable<T, AgentCallbackContext<TRuntimeConfig>>
type TelegramSecret = string | { unseal: () => string }

export interface TelegramChannelOptions<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = AgentChannelMessageMethods<TRuntimeConfig, TData>, THistoryItem = unknown>
  extends Omit<AgentChannelOptions<TRuntimeConfig, AgentChannelChatRouteBody, unknown, TData, TMethods, THistoryItem>, "adapter"> {
  adapter?: AgentChannelOptions<TRuntimeConfig>["adapter"]
  allowedUserIds?: TelegramChannelValue<TelegramAdapterConfig["allowedUserIds"], TRuntimeConfig>
  apiBaseUrl?: TelegramChannelValue<TelegramAdapterConfig["apiBaseUrl"], TRuntimeConfig>
  apiUrl?: TelegramChannelValue<TelegramAdapterConfig["apiUrl"], TRuntimeConfig>
  botToken?: TelegramChannelValue<TelegramSecret | undefined, TRuntimeConfig>
  longPolling?: TelegramChannelValue<TelegramAdapterConfig["longPolling"], TRuntimeConfig>
  mode?: TelegramAdapterConfig["mode"]
  userName?: TelegramChannelValue<TelegramAdapterConfig["userName"], TRuntimeConfig>
  webhookSecret?: TelegramChannelValue<false | TelegramSecret | undefined, TRuntimeConfig>
}

function telegramWebhookDefaults<TRuntimeConfig extends AgentRuntimeConfig>(
  webhooks: AgentChannelDefinition<TRuntimeConfig>["webhooks"],
): AgentChannelDefinition<TRuntimeConfig>["webhooks"] {
  const defaults = {
    secretHeader: "x-telegram-bot-api-secret-token",
    secret: async (context: AgentCallbackContext<TRuntimeConfig>) =>
      cleanSecret(await channelEnvValue("telegram", "webhookSecret", context)),
  }
  if (webhooks === undefined || webhooks === true) return defaults
  if (webhooks === false) return false
  const apply = (webhook: AgentChannelWebhookRegistrationDefinition<TRuntimeConfig>) => ({ ...defaults, ...webhook })
  return Array.isArray(webhooks) ? webhooks.map(apply) : apply(webhooks)
}

function telegramAdapterResolver<TRuntimeConfig extends AgentRuntimeConfig>(
  options: TelegramChannelOptions<TRuntimeConfig>,
): AgentChannelOptions<TRuntimeConfig>["adapter"] {
  if (options.adapter) return options.adapter
  return async context => {
    const [
      allowedUserIds,
      apiBaseUrl,
      apiUrl,
      botToken,
      longPolling,
      userName,
      webhookSecret,
    ] = await Promise.all([
      options.allowedUserIds === undefined ? undefined : resolveRuntimeValue(options.allowedUserIds, context),
      options.apiBaseUrl === undefined ? channelEnvValue("telegram", "apiBaseUrl", context) : resolveRuntimeValue(options.apiBaseUrl, context),
      options.apiUrl === undefined ? undefined : resolveRuntimeValue(options.apiUrl, context),
      options.botToken === undefined ? channelEnvValue("telegram", "botToken", context) : resolveRuntimeValue(options.botToken, context),
      options.longPolling === undefined ? undefined : resolveRuntimeValue(options.longPolling, context),
      options.userName === undefined ? undefined : resolveRuntimeValue(options.userName, context),
      options.webhookSecret === undefined ? channelEnvValue("telegram", "webhookSecret", context) : resolveRuntimeValue(options.webhookSecret, context),
    ])
    const { createTelegramAdapter } = await import("@chat-adapter/telegram")
    const adapterOptions: Parameters<typeof createTelegramAdapter>[0] = {}
    if (allowedUserIds) adapterOptions.allowedUserIds = allowedUserIds
    if (apiBaseUrl) adapterOptions.apiBaseUrl = cleanSecret(apiBaseUrl)
    if (apiUrl) adapterOptions.apiUrl = apiUrl
    if (botToken) adapterOptions.botToken = cleanSecret(botToken)
    if (longPolling) adapterOptions.longPolling = longPolling
    if (options.mode) adapterOptions.mode = options.mode
    if (userName) adapterOptions.userName = userName
    if (webhookSecret === false) adapterOptions.allowUnverifiedWebhooks = true
    if (webhookSecret) adapterOptions.secretToken = cleanSecret(webhookSecret)
    return createTelegramAdapter(adapterOptions)
  }
}

function telegramWebhookSecretToken<TRuntimeConfig extends AgentRuntimeConfig>(
  secret: NonNullable<TelegramChannelOptions<TRuntimeConfig>["webhookSecret"]>,
): AgentWebhookSecret<TRuntimeConfig> {
  return async context => {
    const resolved = await resolveRuntimeValue(secret, context)
    return resolved === undefined || resolved === false ? false : cleanSecret(resolved) || false
  }
}

function discordAdapterResolver<TRuntimeConfig extends AgentRuntimeConfig>(
  input: true | DiscordAdapterOptions | AgentChannelOptions<TRuntimeConfig>["adapter"] | undefined,
): AgentChannelOptions<TRuntimeConfig>["adapter"] | undefined {
  if (input === undefined) return undefined
  if (input !== true && (typeof input === "function" || isAdapter(input) || isResolver(input))) {
    // SAFETY: The runtime guards above establish every supported adapter option variant.
    return input as AgentChannelOptions<TRuntimeConfig>["adapter"]
  }
  const options: DiscordAdapterOptions = input === true ? {} : input
  return context => createDiscordAdapterFromEnv(options, context)
}

function isTeamsAdapterOptions(input: unknown): input is TeamsAdapterOptions {
  return isRuntimeRecord(input) && !isAdapter(input) && !isResolver(input)
}

async function createTeamsChannelAdapter(options: TeamsAdapterOptions, context: BuiltInEnvContext): Promise<Adapter> {
  // SAFETY: the adapter resolver receives the Agent callback context at runtime;
  // BuiltInEnvContext only describes the host bindings read by channelEnv.
  const appId = options.appId === undefined ? undefined : await resolveRuntimeValue(options.appId, context as AgentCallbackContext<AgentRuntimeConfig>)
  return createTeamsAdapterFromEnv({ ...options, appId }, context)
}

function teamsAdapterResolver<TRuntimeConfig extends AgentRuntimeConfig>(
  input: true | TeamsAdapterOptions | AgentChannelOptions<TRuntimeConfig>["adapter"] | undefined,
): AgentChannelOptions<TRuntimeConfig>["adapter"] {
  if (input !== undefined && input !== true && !isTeamsAdapterOptions(input)) return input
  const options = input === undefined || input === true ? {} : input
  return context => createTeamsChannelAdapter(options, context)
}

// doctor-disable-next-line typescript/evidence/no-caller-chosen-result-type -- Each chat connector names the adapter option type it takes, and the developer passed this value for that adapter.
function chatSendAdapterInput<TInput>(adapter: unknown): TInput | undefined {
  if (adapter === undefined || adapter === true) return undefined
  if (isResolver(adapter)) return (() => adapter.resolve({} as AgentCallbackContext)) as TInput
  return adapter as TInput
}

function discordChannel<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = AgentChannelMessageMethods<TRuntimeConfig, TData>, THistoryItem = unknown>(options: DiscordChannelOptions<TRuntimeConfig, TData, TMethods, THistoryItem> & { message: AgentChannelMessageDefinition<TRuntimeConfig, TData, TMethods> }): ChatChannelAdapter<AgentChannelDefinitionOf<TRuntimeConfig, "discord", TData, TMethods>>
function discordChannel<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = Record<never, never>, THistoryItem = unknown>(options?: DiscordChannelOptions<TRuntimeConfig, TData, TMethods, THistoryItem>): ChatChannelAdapter<AgentChannelDefinitionOf<TRuntimeConfig, "discord", TData, TMethods>>
function discordChannel<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = Record<never, never>, THistoryItem = unknown>(options: DiscordChannelOptions<TRuntimeConfig, TData, TMethods, THistoryItem> = {}): ChatChannelAdapter<AgentChannelDefinitionOf<TRuntimeConfig, "discord", TData, TMethods>> {
  return withChatSend(channelAdapter("discord", {
    ...options,
    adapter: discordAdapterResolver(options.adapter),
  }), discordCapabilities, () => discordConnector({ adapter: chatSendAdapterInput<DiscordConnectorOptions["adapter"]>(options.adapter) }))
}

/** The Discord adapter. An Agent that lists the Channel answers its messages, and `useChannel(name).send()` posts to Discord. */
export const discord: typeof discordChannel = discordChannel

function slackChannel<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = AgentChannelMessageMethods<TRuntimeConfig, TData>, THistoryItem = unknown>(options: AgentChannelOptions<TRuntimeConfig, AgentChannelChatRouteBody, unknown, TData, TMethods, THistoryItem> & { message: AgentChannelMessageDefinition<TRuntimeConfig, TData, TMethods> }): ChatChannelAdapter<AgentChannelDefinitionOf<TRuntimeConfig, "slack", TData, TMethods>>
function slackChannel<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = Record<never, never>, THistoryItem = unknown>(options?: AgentChannelOptions<TRuntimeConfig, AgentChannelChatRouteBody, unknown, TData, TMethods, THistoryItem>): ChatChannelAdapter<AgentChannelDefinitionOf<TRuntimeConfig, "slack", TData, TMethods>>
function slackChannel<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = Record<never, never>, THistoryItem = unknown>(options: AgentChannelOptions<TRuntimeConfig, AgentChannelChatRouteBody, unknown, TData, TMethods, THistoryItem> = {}): ChatChannelAdapter<AgentChannelDefinitionOf<TRuntimeConfig, "slack", TData, TMethods>> {
  const adapter = chatSendAdapterInput<SlackConnectorOptions["adapter"]>(options.adapter)
  const canSend = typeof adapter === "function" || isChatAdapter(adapter)
  return withChatSend(channelAdapter("slack", options), canSend ? slackCapabilities : receiveOnlySlackCapabilities, () => slackConnector({ adapter: adapter! }))
}

/**
 * The Slack adapter. Pass your Chat SDK adapter, such as `createSlackAdapter()` from `@chat-adapter/slack`. An Agent
 * that lists the Channel answers its messages, and `useChannel(name).send()` posts to Slack.
 */
export const slack: typeof slackChannel = slackChannel

function teamsChannel<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = AgentChannelMessageMethods<TRuntimeConfig, TData>, THistoryItem = unknown>(options: TeamsChannelOptions<TRuntimeConfig, TData, TMethods, THistoryItem> & { message: AgentChannelMessageDefinition<TRuntimeConfig, TData, TMethods> }): ChatChannelAdapter<AgentChannelDefinitionOf<TRuntimeConfig, "teams", TData, TMethods>, TeamsChatMessage>
function teamsChannel<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = Record<never, never>, THistoryItem = unknown>(options?: TeamsChannelOptions<TRuntimeConfig, TData, TMethods, THistoryItem>): ChatChannelAdapter<AgentChannelDefinitionOf<TRuntimeConfig, "teams", TData, TMethods>, TeamsChatMessage>
function teamsChannel<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = Record<never, never>, THistoryItem = unknown>(options: TeamsChannelOptions<TRuntimeConfig, TData, TMethods, THistoryItem> = {}): ChatChannelAdapter<AgentChannelDefinitionOf<TRuntimeConfig, "teams", TData, TMethods>, TeamsChatMessage> {
  return withChatSend(defineMessageChannelInstructions(channelAdapter("teams", { ...options, adapter: teamsAdapterResolver(options.adapter) }), "Write formulas for Microsoft Teams as readable plain text, using words, Unicode symbols, or inline code. Teams does not render LaTeX math delimiters or Mermaid diagrams. Explain variables in short bullets; use a numbered flow instead of diagram syntax. Cite sources with descriptive Markdown links to verified URLs. Never emit native citation markers or internal source IDs. If a source URL is unavailable, name the source without inventing a link."), teamsCapabilities, () => teamsConnector({ adapter: chatSendAdapterInput<TeamsConnectorOptions["adapter"]>(options.adapter) }))
}

/** The Microsoft Teams adapter. An Agent that lists the Channel answers its messages, and `useChannel(name).send()` posts to Teams. */
export const teams: typeof teamsChannel = teamsChannel

function telegramChannel<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = AgentChannelMessageMethods<TRuntimeConfig, TData>, THistoryItem = unknown>(options: TelegramChannelOptions<TRuntimeConfig, TData, TMethods, THistoryItem> & { message: AgentChannelMessageDefinition<TRuntimeConfig, TData, TMethods> }): ChatChannelAdapter<AgentChannelDefinitionOf<TRuntimeConfig, "telegram", TData, TMethods>>
function telegramChannel<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = Record<never, never>, THistoryItem = unknown>(options?: TelegramChannelOptions<TRuntimeConfig, TData, TMethods, THistoryItem>): ChatChannelAdapter<AgentChannelDefinitionOf<TRuntimeConfig, "telegram", TData, TMethods>>
function telegramChannel<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = Record<never, never>, THistoryItem = unknown>(options: TelegramChannelOptions<TRuntimeConfig, TData, TMethods, THistoryItem> = {}): ChatChannelAdapter<AgentChannelDefinitionOf<TRuntimeConfig, "telegram", TData, TMethods>> {
  if (options.webhooks !== undefined && options.webhookSecret !== undefined) {
    throw agentDiagnostics.AGENT_R0373({ message: "[vitehub] telegram() accepts webhookSecret or webhooks, not both." })
  }
  const {
    adapter: _adapter,
    allowedUserIds: _allowedUserIds,
    apiBaseUrl: _apiBaseUrl,
    apiUrl: _apiUrl,
    botToken: _botToken,
    longPolling: _longPolling,
    mode,
    userName: _userName,
    webhooks,
    webhookSecret,
    ...channelOptions
  } = options
  const webhookOptions = webhookSecret !== undefined
    ? { secret: telegramWebhookSecretToken(webhookSecret) }
    : webhooks
  const channel = withChatSend(defineMessageChannelInstructions(channelAdapter("telegram", {
    ...channelOptions,
    adapter: telegramAdapterResolver(options),
    ...(mode === "polling" ? { listener: { kind: "telegram-polling" } } : {}),
    webhooks: mode === "polling"
      ? false
      : telegramWebhookDefaults(webhookOptions),
  }), "Write the final response for Telegram. Match the language of the user's latest message. Prefer short paragraphs or bullets and keep the answer concise. Do not use Markdown tables; express rows as bullets because Telegram fallback delivery exposes table syntax. Avoid decorative emoji, redundant restatement, and generic follow-up questions. Follow the Agent's own instructions when they require a different format."), telegramCapabilities, () => telegramConnector({
    adapter: options.adapter
      ? chatSendAdapterInput<TelegramConnectorOptions["adapter"]>(options.adapter)
      : async () => {
          const context = {} as AgentCallbackContext<TRuntimeConfig>
          const [apiBaseUrl, apiUrl, botToken, userName] = await Promise.all([
            resolveRuntimeValue(options.apiBaseUrl, context),
            resolveRuntimeValue(options.apiUrl, context),
            resolveRuntimeValue(options.botToken, context),
            resolveRuntimeValue(options.userName, context),
          ])
          return createTelegramAdapterFromEnv({ apiBaseUrl, apiUrl, botToken, userName })
        },
  }))
  const historyChannel = withAgentChannelHistoryDefinition<TRuntimeConfig, typeof channel>(channel, {
    async resolveDefaultThreadId(context, resolvedChannel) {
      const allowedUserIds = options.allowedUserIds === undefined
        ? undefined
        : await resolveRuntimeValue(options.allowedUserIds, context)
      if (allowedUserIds?.length !== 1) return
      const adapter = await resolveRuntimeValue(resolvedChannel.adapter, context)
      if (!adapter?.openDM) return
      return await adapter.openDM(String(allowedUserIds[0]!))
    },
  })
  if (options.adapter) return historyChannel
  return withChannelSyncDefinition<typeof historyChannel, AgentCallbackContext<TRuntimeConfig>>(historyChannel, {
    provider: "telegram",
    async resolve(context, resolvedChannel) {
      if (resolvedChannel.adapter !== channel.adapter) return
      const resolvedWebhooks = resolvedChannel.webhooks
      const registration = Array.isArray(resolvedWebhooks)
        ? resolvedWebhooks.length === 1 ? resolvedWebhooks[0] : undefined
        : resolvedWebhooks && typeof resolvedWebhooks === "object" ? resolvedWebhooks : undefined
      const secret = registration?.secret
      const [apiBaseUrl, apiUrl, botToken, secretToken] = await Promise.all([
        options.apiBaseUrl === undefined ? undefined : resolveRuntimeValue(options.apiBaseUrl, context),
        options.apiUrl === undefined ? undefined : resolveRuntimeValue(options.apiUrl, context),
        options.botToken === undefined ? undefined : resolveRuntimeValue(options.botToken, context),
        secret === undefined ? undefined : typeof secret === "string" ? serverVariable(secret) : resolveRuntimeValue(secret, context),
      ])
      const resolvedBotToken = cleanSecret(botToken) || cleanSecret(await channelEnvValue("telegram", "botToken", context))
      if (!resolvedBotToken) {
        throw agentDiagnostics.AGENT_R0374({ message: "[vitehub] Telegram Channel synchronization requires telegram({ botToken }) or TELEGRAM_BOT_TOKEN." })
      }
      const resolvedSecretToken = secretToken === false
        ? undefined
        : cleanSecret(secretToken) || cleanSecret(await channelEnvValue("telegram", "webhookSecret", context))
      return createTelegramChannelSyncProvider({
        apiBaseUrl: cleanSecret(apiUrl) || cleanSecret(apiBaseUrl) || cleanSecret(await channelEnvValue("telegram", "apiBaseUrl", context)),
        botToken: resolvedBotToken,
        mode: resolvedChannel.listener?.kind === "telegram-polling" || resolvedWebhooks === false
          ? "disabled"
          : "webhook",
        ...(resolvedSecretToken ? { secretToken: resolvedSecretToken } : {}),
      })
    },
  })
}

/** The Telegram adapter. An Agent that lists the Channel answers its messages, and `useChannel(name).send()` posts to Telegram. */
export const telegram: typeof telegramChannel = telegramChannel
