import type { TelegramAdapterConfig } from "@chat-adapter/telegram"
import { isRecord } from "@vite-hub/internal/object"
import { serverVariable } from "@vite-hub/webhooks/verify"

import { discordCapabilities, slackCapabilities, teamsCapabilities, telegramCapabilities } from "../capabilities.ts"
import { channelEnvValue } from "../env/channel-env.ts"
import { channelErrors } from "../error-diagnostics.ts"
import { cleanSecret } from "../runtime/values.ts"
import { withChannelSyncDefinition } from "../sync/definition.ts"
import { createTelegramChannelSyncProvider } from "../sync/telegram.ts"
import {
  chatPackageMissing,
  createDiscordAdapterFromEnv,
  createTeamsAdapterFromEnv,
  createTelegramAdapterFromEnv,
  discordConnector,
  isChatAdapter,
  receiveOnlySlackCapabilities,
  slackConnector,
  teamsConnector,
  telegramConnector,
  withChatSend,
  type ChatChannelAdapter,
  type ChatConnectorAdapter,
  type ChatPlatformAdapter,
  type DiscordAdapterOptions,
  type TeamsChatMessage,
  type TeamsConnectorAdapterOptions,
} from "./chat.ts"

type MaybePromise<T> = T | Promise<T>
type Secret = string | { unseal: () => string }

/** The context that the option callbacks of a chat adapter receive. `vite-hub/agent` adds the Agent callback context. */
export interface ChatAdapterContext {}

/** A value, or a function of the context that returns it. */
export type ChatAdapterValue<T> = T | ((context: ChatAdapterContext) => MaybePromise<T>) | { resolve: (context: ChatAdapterContext) => MaybePromise<T> }

/** Your own Chat SDK adapter, or a function of the context that returns it. */
export type ChatAdapterInput = ChatAdapterValue<ChatPlatformAdapter>

/** Options of the chat adapters that another package adds, such as `message` and `triggers` from `vite-hub/agent`. */
export interface ChatAdapterExtensionOptions<TKind extends string, TData, TMethods, THistoryItem> {}

/** The Channel type of a chat adapter that another package adds, such as the Agent Channel from `vite-hub/agent`. */
export interface ChatAdapterDefinitions<TKind extends string, TData, TMethods> {}

export type ChatAdapterDefinitionOf<TKind extends string, TData, TMethods> =
  ChatAdapterDefinitions<TKind, TData, TMethods> extends { definition: infer TDefinition } ? TDefinition : { readonly kind: TKind }

export interface SlackChannelOptions<TData = unknown, TMethods = Record<never, never>, THistoryItem = unknown> extends ChatAdapterExtensionOptions<"slack", TData, TMethods, THistoryItem> {
  /** Your Chat SDK adapter, such as `createSlackAdapter()` from `@chat-adapter/slack`. Without it, the Channel only receives. */
  adapter?: ChatAdapterInput
}

export interface DiscordChannelOptions<TData = unknown, TMethods = Record<never, never>, THistoryItem = unknown> extends ChatAdapterExtensionOptions<"discord", TData, TMethods, THistoryItem> {
  /** Adapter options, or your own adapter. When omitted, ViteHub builds the adapter from `env.server.discord`. */
  adapter?: true | DiscordAdapterOptions | ChatAdapterInput
}

/**
 * Options for the Microsoft Teams adapter. A credential that you omit is read from `env.server.teams`: TEAMS_APP_ID,
 * TEAMS_APP_PASSWORD, TEAMS_APP_TENANT_ID, and TEAMS_API_URL.
 */
export interface TeamsAdapterOptions extends Omit<TeamsConnectorAdapterOptions, "appId"> {
  appId?: ChatAdapterValue<string>
}

export interface TeamsChannelOptions<TData = unknown, TMethods = Record<never, never>, THistoryItem = unknown> extends ChatAdapterExtensionOptions<"teams", TData, TMethods, THistoryItem> {
  /** Adapter options, or your own adapter. When omitted, ViteHub builds the adapter from `env.server.teams`. */
  adapter?: true | TeamsAdapterOptions | ChatAdapterInput
}

export interface TelegramChannelOptions<TData = unknown, TMethods = Record<never, never>, THistoryItem = unknown> extends ChatAdapterExtensionOptions<"telegram", TData, TMethods, THistoryItem> {
  adapter?: ChatAdapterInput
  allowedUserIds?: ChatAdapterValue<TelegramAdapterConfig["allowedUserIds"]>
  apiBaseUrl?: ChatAdapterValue<TelegramAdapterConfig["apiBaseUrl"]>
  apiUrl?: ChatAdapterValue<TelegramAdapterConfig["apiUrl"]>
  botToken?: ChatAdapterValue<Secret | undefined>
  longPolling?: ChatAdapterValue<TelegramAdapterConfig["longPolling"]>
  mode?: TelegramAdapterConfig["mode"]
  userName?: ChatAdapterValue<TelegramAdapterConfig["userName"]>
  webhookSecret?: ChatAdapterValue<false | Secret | undefined>
}

/** What a chat adapter adds when an Agent answers its messages: platform instructions and the default thread for history. */
export interface ChatChannelDefaults {
  instructions?: string
  defaultThreadId?: (context: ChatAdapterContext, channel: { adapter?: unknown }) => Promise<string | undefined>
}

const chatChannelDefaults = Symbol.for("vitehub.channels.chatDefaults")

function withChatChannelDefaults<TChannel extends object>(channel: TChannel, defaults: ChatChannelDefaults): TChannel {
  Object.defineProperty(channel, chatChannelDefaults, { value: defaults })
  return channel
}

/** The defaults of a Channel from `slack()`, `discord()`, `teams()` or `telegram()`, or `undefined` for other values. */
export function getChatChannelDefaults(value: unknown): ChatChannelDefaults | undefined {
  if (!isRecord(value)) return undefined
  const defaults: unknown = Reflect.get(value, chatChannelDefaults)
  return isRecord(defaults) ? defaults : undefined
}

function isResolvable<T>(value: ChatAdapterValue<T>): value is { resolve: (context: ChatAdapterContext) => MaybePromise<T> } {
  return isRecord(value) && typeof value.resolve === "function"
}

function isAdapterInput(value: unknown): value is ChatAdapterInput {
  return typeof value === "function" || isChatAdapter(value) || (isRecord(value) && typeof value.resolve === "function")
}

function sendAdapter(adapter: ChatAdapterInput | undefined): ChatConnectorAdapter | undefined {
  if (adapter === undefined) return undefined
  if (isResolvable(adapter)) return () => adapter.resolve(emptyContext())
  if (typeof adapter === "function") return () => adapter(emptyContext())
  return adapter
}

function emptyContext(): ChatAdapterContext {
  return {}
}

function isCallback<T>(value: ChatAdapterValue<T>): value is (context: ChatAdapterContext) => MaybePromise<T> {
  return typeof value === "function"
}

async function resolveRuntimeValue<T>(value: ChatAdapterValue<T>, context: ChatAdapterContext): Promise<T> {
  if (isCallback(value)) return await value(context)
  if (isResolvable(value)) return await value.resolve(context)
  return value
}

/**
 * The Slack adapter. Pass your Chat SDK adapter, such as `createSlackAdapter()` from `@chat-adapter/slack`. An Agent
 * that lists the Channel answers its messages, and `useChannel(name).send()` posts to Slack.
 */
export function slack<TData = unknown, const TMethods = Record<never, never>, THistoryItem = unknown>(options?: SlackChannelOptions<TData, TMethods, THistoryItem>): ChatChannelAdapter<ChatAdapterDefinitionOf<"slack", TData, TMethods>>
export function slack(options: SlackChannelOptions = {}): object {
  const adapter = sendAdapter(options.adapter)
  const canSend = typeof adapter === "function" || isChatAdapter(adapter)
  return withChatChannelDefaults(withChatSend({ ...options, kind: "slack" }, canSend ? slackCapabilities : receiveOnlySlackCapabilities, () => slackConnector({ adapter: adapter! })), {})
}

/** The Discord adapter. An Agent that lists the Channel answers its messages, and `useChannel(name).send()` posts to Discord. */
export function discord<TData = unknown, const TMethods = Record<never, never>, THistoryItem = unknown>(options?: DiscordChannelOptions<TData, TMethods, THistoryItem>): ChatChannelAdapter<ChatAdapterDefinitionOf<"discord", TData, TMethods>>
export function discord(options: DiscordChannelOptions = {}): object {
  const input = options.adapter
  const custom = input !== undefined && input !== true && isAdapterInput(input) ? input : undefined
  const adapterOptions: DiscordAdapterOptions = input === undefined || input === true || isAdapterInput(input) ? {} : input
  const adapter: ChatAdapterInput | undefined = input === undefined ? undefined : custom ?? (context => createDiscordAdapterFromEnv(adapterOptions, context))
  return withChatChannelDefaults(withChatSend({ ...options, kind: "discord", adapter }, discordCapabilities, () => discordConnector({ adapter: custom ? sendAdapter(custom) : adapterOptions })), {})
}

/** The Microsoft Teams adapter. An Agent that lists the Channel answers its messages, and `useChannel(name).send()` posts to Teams. */
export function teams<TData = unknown, const TMethods = Record<never, never>, THistoryItem = unknown>(options?: TeamsChannelOptions<TData, TMethods, THistoryItem>): ChatChannelAdapter<ChatAdapterDefinitionOf<"teams", TData, TMethods>, TeamsChatMessage>
export function teams(options: TeamsChannelOptions = {}): object {
  const input = options.adapter
  const custom = input !== undefined && input !== true && isAdapterInput(input) ? input : undefined
  const adapterOptions: TeamsAdapterOptions = input === undefined || input === true || isAdapterInput(input) ? {} : input
  const adapter: ChatAdapterInput = custom ?? (async (context) => {
    const appId = adapterOptions.appId === undefined ? undefined : await resolveRuntimeValue(adapterOptions.appId, context)
    return createTeamsAdapterFromEnv({ ...adapterOptions, appId }, context)
  })
  const sendOptions: TeamsConnectorAdapterOptions = { ...adapterOptions, appId: adapterOptions.appId === undefined ? undefined : () => resolveRuntimeValue(adapterOptions.appId!, emptyContext()) }
  const channel = withChatSend({ ...options, kind: "teams", adapter }, teamsCapabilities, () => teamsConnector({ adapter: custom ? sendAdapter(custom) : sendOptions }))
  return withChatChannelDefaults(channel, { instructions: "Write formulas for Microsoft Teams as readable plain text, using words, Unicode symbols, or inline code. Teams does not render LaTeX math delimiters or Mermaid diagrams. Explain variables in short bullets; use a numbered flow instead of diagram syntax. Cite sources with descriptive Markdown links to verified URLs. Never emit native citation markers or internal source IDs. If a source URL is unavailable, name the source without inventing a link." })
}

type TelegramWebhookSecret = ChatAdapterValue<Secret | false | undefined>

interface TelegramWebhookRegistration {
  secret?: TelegramWebhookSecret
  secretHeader?: string
}

function telegramWebhookDefaults(webhooks: unknown): unknown {
  const defaults = {
    secretHeader: "x-telegram-bot-api-secret-token",
    secret: async (context: ChatAdapterContext) => cleanSecret(await channelEnvValue("telegram", "webhookSecret", context)),
  }
  if (webhooks === undefined || webhooks === true) return defaults
  if (webhooks === false) return false
  const apply = (webhook: unknown) => isRecord(webhook) ? { ...defaults, ...webhook } : webhook
  return Array.isArray(webhooks) ? webhooks.map(apply) : apply(webhooks)
}

function telegramAdapter(options: TelegramChannelOptions): ChatAdapterInput {
  if (options.adapter) return options.adapter
  return async (context) => {
    const [allowedUserIds, apiBaseUrl, apiUrl, botToken, longPolling, userName, webhookSecret] = await Promise.all([
      options.allowedUserIds === undefined ? undefined : resolveRuntimeValue(options.allowedUserIds, context),
      options.apiBaseUrl === undefined ? channelEnvValue("telegram", "apiBaseUrl", context) : resolveRuntimeValue(options.apiBaseUrl, context),
      options.apiUrl === undefined ? undefined : resolveRuntimeValue(options.apiUrl, context),
      options.botToken === undefined ? channelEnvValue("telegram", "botToken", context) : resolveRuntimeValue(options.botToken, context),
      options.longPolling === undefined ? undefined : resolveRuntimeValue(options.longPolling, context),
      options.userName === undefined ? undefined : resolveRuntimeValue(options.userName, context),
      options.webhookSecret === undefined ? channelEnvValue("telegram", "webhookSecret", context) : resolveRuntimeValue(options.webhookSecret, context),
    ])
    const { createTelegramAdapter } = await import("@chat-adapter/telegram").catch(chatPackageMissing("telegram()", "@chat-adapter/telegram"))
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

function telegramWebhookSecret(secret: NonNullable<TelegramChannelOptions["webhookSecret"]>): (context: ChatAdapterContext) => Promise<string | false> {
  return async (context) => {
    const resolved = await resolveRuntimeValue(secret, context)
    return resolved === undefined || resolved === false ? false : cleanSecret(resolved) || false
  }
}

interface ResolvedTelegramChannel {
  adapter?: unknown
  listener?: { kind?: string }
  webhooks?: unknown
}

/** The Telegram adapter. An Agent that lists the Channel answers its messages, and `useChannel(name).send()` posts to Telegram. */
export function telegram<TData = unknown, const TMethods = Record<never, never>, THistoryItem = unknown>(options?: TelegramChannelOptions<TData, TMethods, THistoryItem>): ChatChannelAdapter<ChatAdapterDefinitionOf<"telegram", TData, TMethods>>
export function telegram(options: TelegramChannelOptions = {}): object {
  const webhooks: unknown = Reflect.get(options, "webhooks")
  if (webhooks !== undefined && options.webhookSecret !== undefined) throw channelErrors.CHANNEL_TELEGRAM_WEBHOOK_OPTIONS_CONFLICT()
  const { adapter: _adapter, allowedUserIds: _allowedUserIds, apiBaseUrl: _apiBaseUrl, apiUrl: _apiUrl, botToken: _botToken, longPolling: _longPolling, mode, userName: _userName, webhookSecret, ...channelOptions } = options
  const webhookOptions = webhookSecret === undefined ? webhooks : { secret: telegramWebhookSecret(webhookSecret) }
  const adapter = telegramAdapter(options)
  const channel = withChatSend({
    ...channelOptions,
    kind: "telegram",
    adapter,
    ...(mode === "polling" ? { listener: { kind: "telegram-polling" } } : {}),
    webhooks: mode === "polling" ? false : telegramWebhookDefaults(webhookOptions),
  }, telegramCapabilities, () => telegramConnector({
    adapter: options.adapter
      ? sendAdapter(options.adapter)
      : async () => {
          const context = emptyContext()
          const [apiBaseUrl, apiUrl, botToken, userName] = await Promise.all([
            resolveRuntimeValue(options.apiBaseUrl, context),
            resolveRuntimeValue(options.apiUrl, context),
            resolveRuntimeValue(options.botToken, context),
            resolveRuntimeValue(options.userName, context),
          ])
          return createTelegramAdapterFromEnv({ apiBaseUrl, apiUrl, botToken, userName })
        },
  }))
  withChatChannelDefaults(channel, {
    instructions: "Write the final response for Telegram. Match the language of the user's latest message. Prefer short paragraphs or bullets and keep the answer concise. Do not use Markdown tables; express rows as bullets because Telegram fallback delivery exposes table syntax. Avoid decorative emoji, redundant restatement, and generic follow-up questions. Follow the Agent's own instructions when they require a different format.",
    async defaultThreadId(context, resolvedChannel) {
      const allowedUserIds = options.allowedUserIds === undefined ? undefined : await resolveRuntimeValue(options.allowedUserIds, context)
      if (allowedUserIds?.length !== 1) return
      const resolved: unknown = await resolveRuntimeValue(resolvedChannel.adapter, context)
      if (!isChatAdapter(resolved) || !resolved.openDM) return
      return await resolved.openDM(String(allowedUserIds[0]!))
    },
  })
  if (options.adapter) return channel
  return withChannelSyncDefinition<typeof channel, ChatAdapterContext>(channel, {
    provider: "telegram",
    async resolve(context, resolved) {
      const resolvedChannel: ResolvedTelegramChannel = resolved
      if (resolvedChannel.adapter !== adapter) return
      const resolvedWebhooks = resolvedChannel.webhooks
      const registration: TelegramWebhookRegistration | undefined = Array.isArray(resolvedWebhooks)
        ? resolvedWebhooks.length === 1 && isRecord(resolvedWebhooks[0]) ? resolvedWebhooks[0] : undefined
        : isRecord(resolvedWebhooks) ? resolvedWebhooks : undefined
      const secret = registration?.secret
      const [apiBaseUrl, apiUrl, botToken, secretToken] = await Promise.all([
        options.apiBaseUrl === undefined ? undefined : resolveRuntimeValue(options.apiBaseUrl, context),
        options.apiUrl === undefined ? undefined : resolveRuntimeValue(options.apiUrl, context),
        options.botToken === undefined ? undefined : resolveRuntimeValue(options.botToken, context),
        secret === undefined ? undefined : typeof secret === "string" ? serverVariable(secret) : resolveRuntimeValue(secret, context),
      ])
      const resolvedBotToken = cleanSecret(botToken) || cleanSecret(await channelEnvValue("telegram", "botToken", context))
      if (!resolvedBotToken) throw channelErrors.CHANNEL_TELEGRAM_BOT_TOKEN_MISSING()
      const resolvedSecretToken = secretToken === false ? undefined : cleanSecret(secretToken) || cleanSecret(await channelEnvValue("telegram", "webhookSecret", context))
      return createTelegramChannelSyncProvider({
        apiBaseUrl: cleanSecret(apiUrl) || cleanSecret(apiBaseUrl) || cleanSecret(await channelEnvValue("telegram", "apiBaseUrl", context)),
        botToken: resolvedBotToken,
        mode: resolvedChannel.listener?.kind === "telegram-polling" || resolvedWebhooks === false ? "disabled" : "webhook",
        ...(resolvedSecretToken ? { secretToken: resolvedSecretToken } : {}),
      })
    },
  })
}
