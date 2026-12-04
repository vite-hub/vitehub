/*
 * The Discord, Slack, Teams, and Telegram Channels and their outbound chat connectors.
 * Owns: the option types of these Channels, the adapter resolvers that read `env.server`, the connectors that send through
 * a Chat SDK adapter with idempotency receipts in KV, and the `discord`, `slack`, `teams`, and `telegram` factories.
 * Invariants: sends with the same key run one after another in one process. A repeated `idempotencyKey` returns the
 * stored receipt and does not post again. The overloads of each factory stay in their public order.
 * Does not: verify webhooks or deliver replies. `channelAdapter()` and the delivery module do that.
 */
import type { TelegramAdapterConfig } from "@chat-adapter/telegram"
import { resolveRuntimeValue } from "@vite-hub/runtime/internal/context"
import type { Adapter, AdapterPostableMessage, FileUpload } from "chat"
import { createHash } from "node:crypto"
import { agentDiagnostics } from "../agent-diagnostics.ts"
import { channelEnv, channelEnvValue } from "../channel-env.ts"
import type { BuiltInEnvContext } from "../internal/builtin-env.ts"
import { withAgentChannelHistoryDefinition } from "../internal/channel-history.ts"
import { withAgentChannelSyncDefinition } from "../internal/channel-sync.ts"
import { defineMessageChannelInstructions } from "../internal/channels.ts"
import { importOptionalKV } from "../internal/optional-kv.ts"
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import { serverVariable } from "../internal/server-variable.ts"
import { createTelegramChannelSyncProvider } from "../internal/telegram-channel-sync.ts"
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
  MaybePromise,
  MaybeResolvable,
} from "../types.ts"
import { channelAdapter, type AgentChannelOptions } from "./channel-adapter.ts"
import { adapterSetThreadTitle } from "./message-delivery.ts"
import { cleanSecret, isAdapter, isResolver, maybeString } from "./values.ts"

export interface DiscordAdapterOptions {
  apiUrl?: string
  applicationId?: string
  botToken?: string | { unseal: () => string }
  longContent?: {
    mode: "split" | "truncate"
  }
  mentionRoleIds?: string[]
  publicKey?: string | { unseal: () => string }
  userName?: string
}

export interface DiscordChannelOptions<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = AgentChannelMessageMethods<TRuntimeConfig, TData>, THistoryItem = unknown>
  extends Omit<AgentChannelOptions<TRuntimeConfig, AgentChannelChatRouteBody, unknown, TData, TMethods, THistoryItem>, "adapter"> {
  adapter?: true | DiscordAdapterOptions | AgentChannelOptions<TRuntimeConfig>["adapter"]
}

/**
 * Options for the Microsoft Teams adapter. A credential that you omit is read from
 * `env.server.teams`: TEAMS_APP_ID, TEAMS_APP_PASSWORD, TEAMS_APP_TENANT_ID, and TEAMS_API_URL.
 */
export interface TeamsAdapterOptions {
  apiUrl?: string
  appId?: MaybeResolvable<string, AgentCallbackContext<AgentRuntimeConfig>>
  appPassword?: string | { unseal: () => string }
  appTenantId?: string
  appType?: "MultiTenant" | "SingleTenant"
  userName?: string
}

export interface TeamsChannelOptions<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = AgentChannelMessageMethods<TRuntimeConfig, TData>, THistoryItem = unknown>
  extends Omit<AgentChannelOptions<TRuntimeConfig, AgentChannelChatRouteBody, unknown, TData, TMethods, THistoryItem>, "adapter"> {
  /** Adapter options, or your own adapter or adapter factory. When omitted, ViteHub builds the adapter from `env.server.teams`. */
  adapter?: true | TeamsAdapterOptions | AgentChannelOptions<TRuntimeConfig>["adapter"]
}

/** Your own Chat SDK adapter, or a function that returns it. */
export type ChatConnectorAdapter = Adapter | (() => MaybePromise<Adapter>)

export interface TeamsConnectorOptions {
  /** Adapter options, or your own adapter or adapter factory. When omitted, ViteHub builds the adapter from `env.server.teams`. */
  adapter?: TeamsConnectorAdapterOptions | ChatConnectorAdapter
}

/** Teams adapter options for a connector, which has no Agent callback context. */
export type TeamsConnectorAdapterOptions = Omit<TeamsAdapterOptions, "appId"> & {
  appId?: string | (() => MaybePromise<string>)
}

export interface DiscordConnectorOptions {
  /** Adapter options, or your own adapter or adapter factory. When omitted, ViteHub builds the adapter from `env.server.discord`. */
  adapter?: DiscordAdapterOptions | ChatConnectorAdapter
}

export interface SlackConnectorOptions {
  /** Your Slack adapter, such as `createSlackAdapter()` from `@chat-adapter/slack`, or a function that returns it. */
  adapter: ChatConnectorAdapter
}

/** Telegram adapter options for a connector. The connector only sends, so it has no webhook options. */
export interface TelegramConnectorAdapterOptions {
  apiBaseUrl?: string
  apiUrl?: string
  botToken?: string | { unseal: () => string }
  userName?: string
}

export interface TelegramConnectorOptions {
  /** Adapter options, or your own adapter or adapter factory. When omitted, ViteHub builds the adapter from `env.server.telegram`. */
  adapter?: TelegramConnectorAdapterOptions | ChatConnectorAdapter
}

/** The send options of `useChannel(name).send()` for every chat Channel, such as `teams()` or `slack()`. */
export interface ChatSendOptions {
  /**
   * Where to post: a Chat SDK thread ID, such as a channel, chat, or thread that the bot received a message in, or
   * `{ user: '<platform user id>' }` for a direct message. `user:<id>` is the same as `{ user: '<id>' }`.
   */
  recipient: string | { user: string }
  /**
   * Keeps every send with the same `key` under one root message in a channel. The recipient must be a channel
   * without a message ID. ViteHub posts the root once, from `root` or else from the first message.
   */
  thread?: { key: string, root?: ChatMessage }
  /** A send with an `idempotencyKey` that ViteHub already sent to the recipient returns the stored receipt and posts nothing. */
  idempotencyKey?: string
  /**
   * With `idempotencyKey`, edits the message stored for the key to this message and returns its receipt.
   * Without a stored receipt, ViteHub posts as usual. Use it to keep one message current.
   */
  update?: boolean
  /**
   * The `idempotencyKey` of an earlier send to the same `recipient` and `thread`. Requires `idempotencyKey`. After this
   * send posts or edits its message, ViteHub deletes the message stored for `replace` and removes its receipt. Without a
   * stored receipt, ViteHub deletes nothing, so a repeated send is safe. Use it to remove a temporary message, such as
   * "Drafting…", when the final message is posted as a new message. A channel thread root cannot be replaced: this
   * throws a TypeError before posting or editing. Set `thread.root` on the first send so the temporary message is a reply.
   */
  replace?: string
}

/**
 * What a chat adapter sends. Text is Markdown. An object goes to the Chat SDK adapter as is, for example
 * `{ card: Card(...), fallbackText }` for a Teams Adaptive Card or Slack Block Kit, or `{ raw }` for text without
 * Markdown conversion.
 */
export type ChatMessage = AdapterPostableMessage

/** A raw Adaptive Card that the Teams adapter sends as is, for card features that Chat SDK cards don't cover, such as `Badge`. */
export interface TeamsAdaptiveCardMessage {
  /** The card's JSON, or a card built with `@microsoft/teams.cards`. */
  adaptiveCard: object
  /** Shown in notifications and in clients that cannot render the card. */
  fallbackText?: string
  aiGenerated?: boolean
  files?: FileUpload[]
}

/** What `useChannel("teams").send()` sends: a `ChatMessage` or a raw Adaptive Card. */
export type TeamsChatMessage = ChatMessage | TeamsAdaptiveCardMessage

/** An outbound connector that sends through a Chat SDK adapter. */
export interface ChatConnector<TMessage = ChatMessage> {
  /** Resolves without `id` when the platform posted the message but returned no ID. Such a message cannot be edited or deleted. */
  send: (message: TMessage, options: ChatSendOptions) => Promise<{ id?: string }>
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

async function createDiscordAdapterFromEnv(options: DiscordAdapterOptions, context: BuiltInEnvContext): Promise<Adapter> {
  const { longContent, ...adapterOptions } = options
  let createDiscordAdapter: (options?: Record<string, unknown>) => Adapter
  try {
    ({ createDiscordAdapter } = await import("@chat-adapter/discord"))
  }
  catch (error) {
    throw agentDiagnostics.AGENT_R0365({ message: "[vitehub] discord({ adapter: true }) requires @chat-adapter/discord to be installed.", cause: error })
  }
  const applicationId = cleanSecret(adapterOptions.applicationId ?? await channelEnvValue("discord", "applicationId", context))
  const botToken = cleanSecret(adapterOptions.botToken ?? await channelEnvValue("discord", "botToken", context))
  const publicKey = cleanSecret(adapterOptions.publicKey ?? await channelEnvValue("discord", "publicKey", context))
  const adapterConfig: Record<string, unknown> = { ...adapterOptions }
  if (applicationId) adapterConfig.applicationId = applicationId
  if (botToken) adapterConfig.botToken = botToken
  if (publicKey) adapterConfig.publicKey = publicKey
  const adapter = createDiscordAdapter(adapterConfig)
  addDiscordThreadTitleSupport(adapter, adapterOptions, botToken)
  if (longContent?.mode === "split") {
    Object.defineProperty(adapter, Symbol.for("vitehub.discord.longContent.mode"), {
      configurable: true,
      value: "split",
    })
  }
  return adapter
}

function isTeamsAdapterOptions(input: unknown): input is TeamsAdapterOptions {
  return isRuntimeRecord(input) && !isAdapter(input) && !isResolver(input)
}

async function createTeamsAdapterFromEnv(options: TeamsAdapterOptions, context: BuiltInEnvContext): Promise<Adapter> {
  let createTeamsAdapter: (options?: Record<string, unknown>) => Adapter
  try {
    ({ createTeamsAdapter } = await import("@chat-adapter/teams"))
  }
  catch (error) {
    throw agentDiagnostics.AGENT_R0365({ message: "[vitehub] teams() requires @chat-adapter/teams to be installed.", cause: error })
  }
  const env = await channelEnv("teams", context)
  // SAFETY: the adapter resolver receives the Agent callback context at runtime;
  // BuiltInEnvContext only describes the host bindings read by channelEnv.
  const appId = options.appId === undefined ? env.appId : await resolveRuntimeValue(options.appId, context as AgentCallbackContext<AgentRuntimeConfig>)
  const adapterConfig: Record<string, unknown> = { ...options, appId }
  for (const field of ["apiUrl", "appId", "appPassword", "appTenantId"] as const) {
    const value = cleanSecret(adapterConfig[field] ?? env[field])
    if (value) adapterConfig[field] = value
    else delete adapterConfig[field]
  }
  return createTeamsAdapter(adapterConfig)
}

function teamsAdapterResolver<TRuntimeConfig extends AgentRuntimeConfig>(
  input: true | TeamsAdapterOptions | AgentChannelOptions<TRuntimeConfig>["adapter"] | undefined,
): AgentChannelOptions<TRuntimeConfig>["adapter"] {
  if (input !== undefined && input !== true && !isTeamsAdapterOptions(input)) return input
  const options = input === undefined || input === true ? {} : input
  return context => createTeamsAdapterFromEnv(options, context)
}

async function createTeamsConnectorAdapterFromEnv(options: TeamsConnectorAdapterOptions): Promise<Adapter> {
  const appId = typeof options.appId === "function" ? await options.appId() : options.appId
  return createTeamsAdapterFromEnv({ ...options, appId } as TeamsAdapterOptions, {})
}

const connectorLocks = new Map<string, Promise<unknown>>()

/** Runs sends with the same key one after another. This holds within one process only. */
async function withConnectorLock<T>(key: string, run: () => Promise<T>): Promise<T> {
  const task = (connectorLocks.get(key) ?? Promise.resolve()).catch(() => undefined).then(run)
  connectorLocks.set(key, task)
  try {
    return await task
  }
  finally {
    if (connectorLocks.get(key) === task) connectorLocks.delete(key)
  }
}

function connectorHash(value: string): string {
  return createHash("sha256").update(value).digest("hex")
}

/** The part of the @vite-hub/kv storage that Chat connectors use for thread roots and receipts. */
type ConnectorKV = Pick<import("@vite-hub/kv").KVStorage, "delete" | "get" | "set">

function connectorKV(name: string): Promise<ConnectorKV> {
  // @vite-hub/kv is optional and loaded only when a Chat connector runs.
  // Resolve it for each operation so a native dev reload can replace or remove the installed store.
  return importOptionalKV().then(module => module.kv, (error: unknown) => {
    throw agentDiagnostics.AGENT_R0365({ message: `[vitehub] Sending with ${name}() requires @vite-hub/kv to be installed and configured.`, cause: error })
  })
}

async function connectorKVGet(kv: ConnectorKV, key: string): Promise<Record<string, unknown> | undefined> {
  const [error, value] = await kv.get(key)
  if (error) throw error
  return isRuntimeRecord(value) ? value : undefined
}

async function connectorKVSet(kv: ConnectorKV, key: string, value: ConnectorReceipt | { threadId: string }): Promise<void> {
  const [error] = await kv.set(key, value)
  if (error) throw error
}

/**
 * The stored result of a send with `idempotencyKey`. `{ posted: true }` is a message that the platform posted without
 * returning its ID, such as a Teams message with an image URL that Teams cannot load. A repeated key does not post it again.
 */
type ConnectorReceipt = { id: string } | { posted: true }

function storedReceipt(value: Record<string, unknown> | undefined): ConnectorReceipt | undefined {
  if (typeof value?.id === "string") return postReceipt({ id: value.id })
  if (value?.posted === true) return { posted: true }
  return undefined
}

/** A post that resolved is in the conversation, with or without an ID. */
function postReceipt(sent: { id?: string }): ConnectorReceipt {
  return sent.id ? { id: sent.id } : { posted: true }
}

function sendResult(receipt: ConnectorReceipt): { id?: string } {
  return "id" in receipt ? { id: receipt.id } : {}
}

function requireReceiptId(receipt: ConnectorReceipt, label: string): string {
  if ("id" in receipt) return receipt.id
  throw agentDiagnostics.AGENT_CHANNEL_MESSAGE_ID_MISSING({ label, root: false })
}

/** What a Chat connector must know about one platform. Everything else uses the Chat SDK adapter API. */
interface ChatConnectorPlatform {
  /** The Channel name. It is the prefix of every KV key. */
  name: "discord" | "slack" | "teams" | "telegram"
  label: string
  /** Channel threads. Without it, a send with `thread` throws a TypeError. */
  thread?: {
    /** True when the recipient is a channel, not a thread or message in it. */
    isChannel: (adapter: Adapter, recipient: string) => boolean
    /** The thread ID for replies under a root message that `postChannelMessage()` returned. */
    rootThreadId: (adapter: Adapter, recipient: string, root: { id: string, threadId: string }) => string
    /** The root message ID of a thread ID from `rootThreadId()`. */
    rootMessageId: (adapter: Adapter, threadId: string) => string | undefined
  }
  /** True when a delete failed because the platform no longer has the message. */
  isNotFound: (error: unknown) => boolean
}

/** Deletes the message stored under `receiptKey`, then its receipt. Without a stored receipt, it does nothing. */
async function deleteConnectorReceipt(platform: ChatConnectorPlatform, adapter: Adapter, kv: ConnectorKV, receiptKey: string, threadId: string): Promise<void> {
  const stored = storedReceipt(await connectorKVGet(kv, receiptKey))
  if (!stored) return
  const id = requireReceiptId(stored, platform.label)
  try {
    await adapter.deleteMessage(threadId, id)
  }
  catch (error) {
    // The Chat SDK reports a missing resource as a ResourceNotFoundError with code NOT_FOUND.
    if (!(isRuntimeRecord(error) && error.code === "NOT_FOUND") && !platform.isNotFound(error)) throw error
  }
  const [error] = await kv.delete(receiptKey)
  if (error) throw error
}

/**
 * Text is Markdown. The Chat SDK reads a plain string as raw text, so wrap it. A platform message, such as a raw Teams
 * Adaptive Card, goes to its own adapter as is.
 */
function chatPostable(message: TeamsChatMessage): AdapterPostableMessage {
  // SAFETY: Only `teams()` sends `TeamsAdaptiveCardMessage`, and the Teams adapter takes it in place of a Chat SDK message.
  return typeof message === "string" ? { markdown: message } : message as AdapterPostableMessage
}

/**
 * An outbound connector that sends through one Chat SDK adapter.
 * Thread roots and idempotent receipts are stored in `@vite-hub/kv` under `<channel>:`.
 */
function chatConnector(platform: ChatConnectorPlatform, createAdapter: () => MaybePromise<Adapter>): ChatConnector<TeamsChatMessage> {
  const { label, name } = platform
  let adapter: Promise<Adapter> | undefined
  const useAdapter = (): Promise<Adapter> => {
    if (!adapter) {
      const pending = adapter = Promise.resolve().then(createAdapter)
      pending.catch(() => {
        if (adapter === pending) adapter = undefined
      })
    }
    return adapter
  }
  return {
    async send(message, { recipient: to, thread, idempotencyKey, update, replace }) {
      const recipient = isRuntimeRecord(to) && typeof to.user === "string" && to.user ? `user:${to.user}` : to
      if (typeof recipient !== "string" || !recipient) throw agentDiagnostics.AGENT_CONNECTOR_RECIPIENT_MISSING({ label })
      if (thread !== undefined && (!isRuntimeRecord(thread) || typeof thread.key !== "string" || !thread.key)) throw agentDiagnostics.AGENT_CONNECTOR_THREAD_KEY_MISSING({ label })
      if (replace !== undefined && (typeof replace !== "string" || !replace || !idempotencyKey || replace === idempotencyKey)) {
        throw agentDiagnostics.AGENT_CONNECTOR_REPLACE_INVALID({ label })
      }
      const chat = await useAdapter()
      if (replace && !chat.deleteMessage) throw agentDiagnostics.AGENT_CONNECTOR_ADAPTER_UNSUPPORTED({ label, action: "delete messages" })
      if (!thread) {
        const target = async () => {
          if (!recipient.startsWith("user:")) return recipient
          if (!chat.openDM) throw agentDiagnostics.AGENT_CONNECTOR_ADAPTER_UNSUPPORTED({ label, action: "open direct messages" })
          return await chat.openDM(recipient.slice(5))
        }
        const post = async () => postReceipt(await chat.postMessage(await target(), chatPostable(message)))
        if (!idempotencyKey) return sendResult(await post())
        const kv = await connectorKV(name)
        const receiptKeyFor = (key: string) => `${name}:messages:${connectorHash(`${recipient}\0${key}`)}`
        const receiptKey = receiptKeyFor(idempotencyKey)
        const receipt = await withConnectorLock(receiptKey, async () => {
          const stored = storedReceipt(await connectorKVGet(kv, receiptKey))
          if (stored) {
            if (update) await chat.editMessage(await target(), requireReceiptId(stored, label), chatPostable(message))
            return stored
          }
          const receipt = await post()
          await connectorKVSet(kv, receiptKey, receipt)
          return receipt
        })
        if (replace) {
          const replacedKey = receiptKeyFor(replace)
          await withConnectorLock(replacedKey, async () => await deleteConnectorReceipt(platform, chat, kv, replacedKey, await target()))
        }
        return sendResult(receipt)
      }
      const threads = platform.thread
      if (!threads) throw agentDiagnostics.AGENT_CONNECTOR_THREAD_UNSUPPORTED({ name })
      if (recipient.startsWith("user:") || !threads.isChannel(chat, recipient)) {
        throw agentDiagnostics.AGENT_CONNECTOR_THREAD_RECIPIENT_INVALID({ label })
      }
      if (!chat.postChannelMessage) throw agentDiagnostics.AGENT_CONNECTOR_ADAPTER_UNSUPPORTED({ label, action: "post channel messages" })
      const postChannelMessage = chat.postChannelMessage.bind(chat)
      const kv = await connectorKV(name)
      const key = `${name}:threads:${connectorHash(`${recipient}\0${thread.key}`)}`
      const receiptKey = idempotencyKey ? `${key}:messages:${connectorHash(idempotencyKey)}` : undefined
      const replacedKey = replace ? `${key}:messages:${connectorHash(replace)}` : undefined
      const receipt = await withConnectorLock(key, async () => {
        const stored = receiptKey ? storedReceipt(await connectorKVGet(kv, receiptKey)) : undefined
        const savedRoot = await connectorKVGet(kv, `${key}:root`)
        let threadId = typeof savedRoot?.threadId === "string" ? savedRoot.threadId : undefined
        if (replacedKey && threadId) {
          const replaced = await connectorKVGet(kv, replacedKey)
          if (typeof replaced?.id === "string" && threads.rootMessageId(chat, threadId) === replaced.id) {
            throw agentDiagnostics.AGENT_CONNECTOR_REPLACE_THREAD_ROOT({ label })
          }
        }
        if (stored) {
          // Inside a channel thread, edit a message through the root thread ID, also when the message is the root.
          if (update && threadId) await chat.editMessage(threadId, requireReceiptId(stored, label), chatPostable(message))
          return stored
        }
        if (!threadId) {
          const root = await postChannelMessage(recipient, chatPostable(thread.root ?? message))
          if (!root.id) throw agentDiagnostics.AGENT_CHANNEL_MESSAGE_ID_MISSING({ label, root: true })
          threadId = threads.rootThreadId(chat, recipient, root)
          await connectorKVSet(kv, `${key}:root`, { threadId })
          if (thread.root === undefined) {
            if (receiptKey) await connectorKVSet(kv, receiptKey, { id: root.id })
            return { id: root.id }
          }
        }
        const sent = postReceipt(await chat.postMessage(threadId, chatPostable(message)))
        if (receiptKey) await connectorKVSet(kv, receiptKey, sent)
        return sent
      })
      if (replacedKey) {
        await withConnectorLock(key, async () => {
          const savedRoot = await connectorKVGet(kv, `${key}:root`)
          // Delete a message in a channel thread through the root thread ID, like an edit.
          if (typeof savedRoot?.threadId === "string") await deleteConnectorReceipt(platform, chat, kv, replacedKey, savedRoot.threadId)
        })
      }
      return sendResult(receipt)
    },
  }
}

/** A chat adapter that also sends: `useChannel(name).send(message, options)` posts through it. */
export type ChatChannelAdapter<TChannel, TMessage = ChatMessage> = TChannel & {
  send: (message: TMessage, options: ChatSendOptions) => Promise<{ id?: string }>
}

/** Adds `send` to a chat adapter. The connector is built on the first send, from the adapter's own options. */
function withChatSend<TChannel extends object, TMessage = ChatMessage>(channel: TChannel, createConnector: () => ChatConnector<TMessage>): ChatChannelAdapter<TChannel, TMessage> {
  let connector: ChatConnector<TMessage> | undefined
  return Object.assign(channel, {
    send: async (message: TMessage, options: ChatSendOptions) => await (connector ??= createConnector()).send(message, options),
  })
}

/** The adapter option of a chat adapter, as its connector takes it. `true` builds the adapter from Server Env. */
// doctor-disable-next-line typescript/evidence/no-caller-chosen-result-type -- Each chat connector names the adapter option type it takes, and the developer passed this value for that adapter.
function chatSendAdapterInput<TInput>(adapter: unknown): TInput | undefined {
  if (adapter === undefined || adapter === true) return undefined
  // A `{ resolve(context) }` resolver: the connector has no Agent context.
  if (isResolver(adapter)) return (() => adapter.resolve({} as AgentCallbackContext)) as TInput
  return adapter as TInput
}

function connectorAdapter<TOptions>(input: TOptions | ChatConnectorAdapter | undefined, fromOptions: (options: TOptions | undefined) => Promise<Adapter>): () => MaybePromise<Adapter> {
  return () => input === undefined || (isRuntimeRecord(input) && !isAdapter(input)) ? fromOptions(input as TOptions | undefined)
    // SAFETY: A function input is the `() => MaybePromise<Adapter>` member of ChatConnectorAdapter.
    : typeof input === "function" ? (input as () => MaybePromise<Adapter>)()
      // SAFETY: The checks above leave only an adapter.
      : input as Adapter
}

function decodeTeamsThread(adapter: Adapter, threadId: string): Record<string, unknown> & { conversationId: string } {
  const data = adapter.decodeThreadId(threadId)
  if (!isRuntimeRecord(data) || typeof data.conversationId !== "string") throw agentDiagnostics.AGENT_CONNECTOR_RECIPIENT_INVALID({ label: "Teams" })
  return { ...data, conversationId: data.conversationId }
}

/** The Chat SDK thread ID of a channel root message: the channel conversation with `;messageid=<root>`. */
function teamsRootThreadId(adapter: Adapter, recipient: string, root: { id: string, threadId: string }): string {
  if (root.threadId !== recipient && /;messageid=\d+/.test(decodeTeamsThread(adapter, root.threadId).conversationId)) return root.threadId
  const target = decodeTeamsThread(adapter, recipient)
  return adapter.encodeThreadId({ ...target, conversationId: `${target.conversationId};messageid=${root.id}` })
}

/** The Teams 404 is a NetworkError that keeps the Teams API error as `originalError`. */
function isTeamsNotFound(error: unknown): boolean {
  const cause = isRuntimeRecord(error) ? error.originalError : undefined
  if (!isRuntimeRecord(cause)) return false
  const status = isRuntimeRecord(cause.innerHttpError) ? cause.innerHttpError.statusCode : cause.statusCode ?? cause.status
  return status === 404
}

const teamsConnectorPlatform: ChatConnectorPlatform = {
  name: "teams",
  label: "Teams",
  thread: {
    isChannel: (adapter, recipient) => !/;messageid=/.test(decodeTeamsThread(adapter, recipient).conversationId),
    rootThreadId: teamsRootThreadId,
    rootMessageId: (adapter, threadId) => /;messageid=([^;]+)$/.exec(decodeTeamsThread(adapter, threadId).conversationId)?.[1],
  },
  isNotFound: isTeamsNotFound,
}

/** Sends Markdown to Microsoft Teams. It builds one adapter like `teams()`. Roots and receipts live in KV under `teams:`. */
function teamsConnector(options: TeamsConnectorOptions = {}): ChatConnector<TeamsChatMessage> {
  return chatConnector(teamsConnectorPlatform, connectorAdapter(options.adapter, input => createTeamsConnectorAdapterFromEnv(input ?? {})))
}

function decodeSlackThread(adapter: Adapter, threadId: string): { channel: string, threadTs: string } {
  const data = adapter.decodeThreadId(threadId)
  if (!isRuntimeRecord(data) || typeof data.channel !== "string" || typeof data.threadTs !== "string") throw agentDiagnostics.AGENT_CONNECTOR_RECIPIENT_INVALID({ label: "Slack" })
  return { channel: data.channel, threadTs: data.threadTs }
}

const slackConnectorPlatform: ChatConnectorPlatform = {
  name: "slack",
  label: "Slack",
  thread: {
    isChannel: (adapter, recipient) => !decodeSlackThread(adapter, recipient).threadTs,
    // A Slack thread is the channel with the `ts` of its root message, which is the message ID.
    rootThreadId: (adapter, recipient, root) => adapter.encodeThreadId({ channel: decodeSlackThread(adapter, recipient).channel, threadTs: root.id }),
    rootMessageId: (adapter, threadId) => decodeSlackThread(adapter, threadId).threadTs || undefined,
  },
  isNotFound: error => isRuntimeRecord(error) && isRuntimeRecord(error.data) && error.data.error === "message_not_found",
}

/** Sends Markdown to Slack through your Slack adapter. Roots and receipts live in KV under `slack:`. */
function slackConnector(options: SlackConnectorOptions): ChatConnector {
  const input = isRuntimeRecord(options) ? options.adapter : undefined
  if (!isAdapter(input) && typeof input !== "function") throw agentDiagnostics.AGENT_SLACK_CONNECTOR_ADAPTER_MISSING()
  return chatConnector(slackConnectorPlatform, typeof input === "function" ? input : () => input)
}

const discordConnectorPlatform: ChatConnectorPlatform = {
  name: "discord",
  label: "Discord",
  // The Discord adapter keeps the HTTP status of a failed request on `originalError`.
  isNotFound: error => isRuntimeRecord(error) && isRuntimeRecord(error.originalError) && error.originalError.status === 404,
}

/** Sends Markdown to Discord. It builds one adapter like `discord({ adapter: true })`. Receipts live in KV under `discord:`. */
function discordConnector(options: DiscordConnectorOptions = {}): ChatConnector {
  return chatConnector(discordConnectorPlatform, connectorAdapter(options.adapter, input => createDiscordAdapterFromEnv(input ?? {}, {})))
}

const telegramConnectorPlatform: ChatConnectorPlatform = {
  name: "telegram",
  label: "Telegram",
  // Telegram answers a delete of a missing message with 400 "message to delete not found".
  isNotFound: error => error instanceof Error && /message to delete not found/i.test(error.message),
}

/** Sends Markdown to Telegram. It builds one adapter from `env.server.telegram`. Receipts live in KV under `telegram:`. */
function telegramConnector(options: TelegramConnectorOptions = {}): ChatConnector {
  return chatConnector(telegramConnectorPlatform, connectorAdapter(options.adapter, createTelegramConnectorAdapterFromEnv))
}

async function createTelegramConnectorAdapterFromEnv(input: TelegramConnectorAdapterOptions = {}): Promise<Adapter> {
  const context = {}
  const { createTelegramAdapter } = await import("@chat-adapter/telegram")
  const adapterOptions: Parameters<typeof createTelegramAdapter>[0] = {}
  const apiBaseUrl = cleanSecret(input.apiBaseUrl ?? await channelEnvValue("telegram", "apiBaseUrl", context))
  const botToken = cleanSecret(input.botToken ?? await channelEnvValue("telegram", "botToken", context))
  if (apiBaseUrl) adapterOptions.apiBaseUrl = apiBaseUrl
  if (input.apiUrl) adapterOptions.apiUrl = input.apiUrl
  if (botToken) adapterOptions.botToken = botToken
  if (input.userName) adapterOptions.userName = input.userName
  return createTelegramAdapter(adapterOptions)
}

const discordApiBaseUrl = "https://discord.com/api/v10"

function discordThreadIdFromAgentThreadId(threadId: string): string | undefined {
  const parts = threadId.split(":")
  return parts[0] === "discord" ? maybeString(parts[3]) : undefined
}

function addDiscordThreadTitleSupport(adapter: Adapter, options: DiscordAdapterOptions, botToken: string | undefined): void {
  if (!botToken || adapterSetThreadTitle(adapter)) return
  Object.defineProperty(adapter, "setThreadTitle", {
    configurable: true,
    value: async (threadId: string, title: string) => {
      const discordThreadId = discordThreadIdFromAgentThreadId(threadId)
      const name = title.replace(/\s+/g, " ").trim().slice(0, 100).trim()
      if (!discordThreadId || !name) return
      const response = await fetch(`${(options.apiUrl || discordApiBaseUrl).replace(/\/+$/, "")}/channels/${discordThreadId}`, {
        body: JSON.stringify({ name }),
        headers: {
          Authorization: `Bot ${botToken}`,
          "Content-Type": "application/json",
        },
        method: "PATCH",
      })
      if (!response.ok) {
        const error = await response.text().catch(() => response.statusText)
        throw agentDiagnostics.AGENT_R0366({ message: `[vitehub] Discord thread title update failed: ${response.status}${error ? ` ${error}` : ""}` })
      }
    },
  })
}

function discordChannel<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = AgentChannelMessageMethods<TRuntimeConfig, TData>, THistoryItem = unknown>(options: DiscordChannelOptions<TRuntimeConfig, TData, TMethods, THistoryItem> & { message: AgentChannelMessageDefinition<TRuntimeConfig, TData, TMethods> }): ChatChannelAdapter<AgentChannelDefinitionOf<TRuntimeConfig, "discord", TData, TMethods>>
function discordChannel<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = Record<never, never>, THistoryItem = unknown>(options?: DiscordChannelOptions<TRuntimeConfig, TData, TMethods, THistoryItem>): ChatChannelAdapter<AgentChannelDefinitionOf<TRuntimeConfig, "discord", TData, TMethods>>
function discordChannel<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = Record<never, never>, THistoryItem = unknown>(options: DiscordChannelOptions<TRuntimeConfig, TData, TMethods, THistoryItem> = {}): ChatChannelAdapter<AgentChannelDefinitionOf<TRuntimeConfig, "discord", TData, TMethods>> {
  return withChatSend(channelAdapter("discord", {
    ...options,
    adapter: discordAdapterResolver(options.adapter),
  }), () => discordConnector({ adapter: chatSendAdapterInput<DiscordConnectorOptions["adapter"]>(options.adapter) }))
}

/** The Discord adapter. An Agent that lists the Channel answers its messages, and `useChannel(name).send()` posts to Discord. */
export const discord: typeof discordChannel = discordChannel

function slackChannel<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = AgentChannelMessageMethods<TRuntimeConfig, TData>, THistoryItem = unknown>(options: AgentChannelOptions<TRuntimeConfig, AgentChannelChatRouteBody, unknown, TData, TMethods, THistoryItem> & { message: AgentChannelMessageDefinition<TRuntimeConfig, TData, TMethods> }): ChatChannelAdapter<AgentChannelDefinitionOf<TRuntimeConfig, "slack", TData, TMethods>>
function slackChannel<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = Record<never, never>, THistoryItem = unknown>(options?: AgentChannelOptions<TRuntimeConfig, AgentChannelChatRouteBody, unknown, TData, TMethods, THistoryItem>): ChatChannelAdapter<AgentChannelDefinitionOf<TRuntimeConfig, "slack", TData, TMethods>>
function slackChannel<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = Record<never, never>, THistoryItem = unknown>(options: AgentChannelOptions<TRuntimeConfig, AgentChannelChatRouteBody, unknown, TData, TMethods, THistoryItem> = {}): ChatChannelAdapter<AgentChannelDefinitionOf<TRuntimeConfig, "slack", TData, TMethods>> {
  return withChatSend(channelAdapter("slack", options), () => slackConnector({ adapter: chatSendAdapterInput<SlackConnectorOptions["adapter"]>(options.adapter)! }))
}

/**
 * The Slack adapter. Pass your Chat SDK adapter, such as `createSlackAdapter()` from `@chat-adapter/slack`. An Agent
 * that lists the Channel answers its messages, and `useChannel(name).send()` posts to Slack.
 */
export const slack: typeof slackChannel = slackChannel

function teamsChannel<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = AgentChannelMessageMethods<TRuntimeConfig, TData>, THistoryItem = unknown>(options: TeamsChannelOptions<TRuntimeConfig, TData, TMethods, THistoryItem> & { message: AgentChannelMessageDefinition<TRuntimeConfig, TData, TMethods> }): ChatChannelAdapter<AgentChannelDefinitionOf<TRuntimeConfig, "teams", TData, TMethods>, TeamsChatMessage>
function teamsChannel<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = Record<never, never>, THistoryItem = unknown>(options?: TeamsChannelOptions<TRuntimeConfig, TData, TMethods, THistoryItem>): ChatChannelAdapter<AgentChannelDefinitionOf<TRuntimeConfig, "teams", TData, TMethods>, TeamsChatMessage>
function teamsChannel<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = Record<never, never>, THistoryItem = unknown>(options: TeamsChannelOptions<TRuntimeConfig, TData, TMethods, THistoryItem> = {}): ChatChannelAdapter<AgentChannelDefinitionOf<TRuntimeConfig, "teams", TData, TMethods>, TeamsChatMessage> {
  return withChatSend(defineMessageChannelInstructions(channelAdapter("teams", { ...options, adapter: teamsAdapterResolver(options.adapter) }), "Write formulas for Microsoft Teams as readable plain text, using words, Unicode symbols, or inline code. Teams does not render LaTeX math delimiters or Mermaid diagrams. Explain variables in short bullets; use a numbered flow instead of diagram syntax. Cite sources with descriptive Markdown links to verified URLs. Never emit native citation markers or internal source IDs. If a source URL is unavailable, name the source without inventing a link."), () => teamsConnector({ adapter: chatSendAdapterInput<TeamsConnectorOptions["adapter"]>(options.adapter) }))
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
  }), "Write the final response for Telegram. Match the language of the user's latest message. Prefer short paragraphs or bullets and keep the answer concise. Do not use Markdown tables; express rows as bullets because Telegram fallback delivery exposes table syntax. Avoid decorative emoji, redundant restatement, and generic follow-up questions. Follow the Agent's own instructions when they require a different format."), () => telegramConnector({
    adapter: options.adapter
      ? chatSendAdapterInput<TelegramConnectorOptions["adapter"]>(options.adapter)
      : async () => {
          // Outbound sends have no Agent Invocation context, as for adapter resolvers.
          const context = {} as AgentCallbackContext<TRuntimeConfig>
          const [apiBaseUrl, apiUrl, botToken, userName] = await Promise.all([
            resolveRuntimeValue(options.apiBaseUrl, context),
            resolveRuntimeValue(options.apiUrl, context),
            resolveRuntimeValue(options.botToken, context),
            resolveRuntimeValue(options.userName, context),
          ])
          return createTelegramConnectorAdapterFromEnv({ apiBaseUrl, apiUrl, botToken, userName })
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
  return withAgentChannelSyncDefinition<TRuntimeConfig, typeof historyChannel>(historyChannel, {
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
        // A string `secret` names the server variable that holds the secret.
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
