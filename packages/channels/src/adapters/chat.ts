import { isRecord } from "@vite-hub/internal/object"
import { isRuntimeDiagnostic } from "@vite-hub/runtime"
import { defineDriverCapabilities, inspectCapabilities } from "@vite-hub/runtime/capabilities"
import type { Adapter, AdapterPostableMessage, FileUpload } from "chat"
import { createHash } from "node:crypto"

import { slackCapabilities, type ChannelCapabilities } from "../capabilities.ts"
import { channelEnv, channelEnvValue } from "../env/channel-env.ts"
import type { BuiltInEnvContext } from "../env/server-env.ts"
import { channelErrors } from "../error-diagnostics.ts"
import { importOptionalKV } from "../runtime/optional-kv.ts"
import { cleanSecret, maybeString } from "../runtime/values.ts"
import type { ChannelEvent } from "../types.ts"

type MaybePromise<T> = T | Promise<T>
type Secret = string | { unseal: () => string }

export interface DiscordAdapterOptions {
  apiUrl?: string
  applicationId?: string
  botToken?: Secret
  longContent?: {
    mode: "split" | "truncate"
  }
  mentionRoleIds?: string[]
  publicKey?: Secret
  userName?: string
}

type VersionBoundAdapterMethod = "fetchChannelMessages" | "fetchMessage" | "fetchMessages" | "initialize" | "listThreads" | "parseMessage"

/** A Chat SDK adapter without version-specific inbound message and Chat instance types. */
export type ChatPlatformAdapter = Omit<Adapter, VersionBoundAdapterMethod> & {
  fetchChannelMessages?: (...args: Parameters<NonNullable<Adapter["fetchChannelMessages"]>>) => Promise<unknown>
  fetchMessage?: (...args: Parameters<NonNullable<Adapter["fetchMessage"]>>) => Promise<unknown>
  fetchMessages: (...args: Parameters<Adapter["fetchMessages"]>) => Promise<unknown>
  initialize: (chat: never) => Promise<void>
  listThreads?: (...args: Parameters<NonNullable<Adapter["listThreads"]>>) => Promise<unknown>
  parseMessage: (raw: never) => unknown
}

/** Your own Chat SDK adapter, or a function that returns it. */
export type ChatConnectorAdapter = ChatPlatformAdapter | (() => MaybePromise<ChatPlatformAdapter>)

/**
 * Teams adapter options for a connector. A credential that you omit is read from `env.server.teams`: TEAMS_APP_ID,
 * TEAMS_APP_PASSWORD, TEAMS_APP_TENANT_ID, and TEAMS_API_URL.
 */
export interface TeamsConnectorAdapterOptions {
  apiUrl?: string
  appId?: string | (() => MaybePromise<string>)
  appPassword?: Secret
  appTenantId?: string
  appType?: "MultiTenant" | "SingleTenant"
  userName?: string
}

export interface TeamsConnectorOptions {
  /** Adapter options, or your own adapter or adapter factory. When omitted, ViteHub builds the adapter from `env.server.teams`. */
  adapter?: TeamsConnectorAdapterOptions | ChatConnectorAdapter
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
  botToken?: Secret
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
}

/** The options of `useChannel(name).message(id, options)` for every chat Channel. */
export interface ChatMessageOptions {
  /** The `recipient` of the send receipt: the Chat SDK thread ID that holds the message. */
  recipient: string | { user: string }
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
  send: (message: TMessage, options: ChatSendOptions, beforePost?: () => Promise<void>) => Promise<ChatSendReceipt>
  update: (id: string, message: TMessage, options: ChatMessageOptions) => Promise<{ id: string }>
  delete: (id: string, options: ChatMessageOptions) => Promise<void>
  react: (id: string, emoji: string, options: ChatMessageOptions) => Promise<void>
}

/** What a chat send returns: the message ID, and the `recipient` to pass to `message(id, { recipient })`. */
export interface ChatSendReceipt {
  id?: string
  recipient: string
}

/** A message to the bot, as `on: { mention }` of a chat Channel receives it. */
export interface ChatMention {
  author: { id: string, isBot: boolean, name: string }
  /** Whether the message is a direct message to the bot. */
  direct: boolean
  /** The platform message ID. */
  id: string
  text: string
  /** The Chat SDK thread ID. Pass it as `recipient` to `useChannel(name).send()` to reply in the thread. */
  thread: string
}

/** A chat adapter that also sends: `useChannel(name).send(message, options)` posts through it. */
export type ChatChannelAdapter<TChannel, TMessage = ChatMessage> = TChannel & {
  readonly channelCapabilities: ChannelCapabilities
  send: (message: TMessage, options: ChatSendOptions) => Promise<ChatSendReceipt>
  sendPaced: (message: TMessage, options: ChatSendOptions, beforePost: () => Promise<void>) => Promise<ChatSendReceipt>
  update: (id: string, message: TMessage, options: ChatMessageOptions) => Promise<{ id: string }>
  delete: (id: string, options: ChatMessageOptions) => Promise<void>
  react: (id: string, emoji: string, options: ChatMessageOptions) => Promise<void>
  /** The connector keeps `idempotencyKey` per recipient, so Channels passes it through. */
  readonly handlesIdempotencyKey: true
  /**
   * Only a type: it gives `on: { mention }` its `event.data`. The chat adapters do not read raw events, so
   * `useChannel(name).receive()` takes a `mention` event as is.
   */
  receive?: (event: ChannelEvent<ChatMention>) => ChannelEvent<ChatMention>
}

export function isChatAdapter(value: unknown): value is ChatPlatformAdapter {
  return isRecord(value) && typeof value.postMessage === "function"
}

export function chatPackageMissing(call: string, name: string): (cause: unknown) => never {
  return (cause) => {
    throw Object.assign(channelErrors.CHANNEL_CHAT_PACKAGE_MISSING({ call, cause, name }), { isRetryable: false as const })
  }
}

export async function createDiscordAdapterFromEnv(options: DiscordAdapterOptions, context: BuiltInEnvContext): Promise<Adapter> {
  const { longContent, ...adapterOptions } = options
  const { createDiscordAdapter } = await import("@chat-adapter/discord").catch(chatPackageMissing("discord({ adapter: true })", "@chat-adapter/discord"))
  const applicationId = cleanSecret(adapterOptions.applicationId ?? await channelEnvValue("discord", "applicationId", context))
  const botToken = cleanSecret(adapterOptions.botToken ?? await channelEnvValue("discord", "botToken", context))
  const publicKey = cleanSecret(adapterOptions.publicKey ?? await channelEnvValue("discord", "publicKey", context))
  const adapterConfig: Record<string, unknown> = { ...adapterOptions }
  if (applicationId) adapterConfig.applicationId = applicationId
  if (botToken) adapterConfig.botToken = botToken
  if (publicKey) adapterConfig.publicKey = publicKey
  else adapterConfig.webhookVerifier = () => false
  const adapter: Adapter = createDiscordAdapter(adapterConfig)
  addDiscordThreadTitleSupport(adapter, adapterOptions, botToken)
  if (longContent?.mode === "split") {
    Object.defineProperty(adapter, Symbol.for("vitehub.discord.longContent.mode"), {
      configurable: true,
      value: "split",
    })
  }
  return adapter
}

export async function createTeamsAdapterFromEnv(options: Omit<TeamsConnectorAdapterOptions, "appId"> & { appId?: string }, context: BuiltInEnvContext): Promise<Adapter> {
  const { createTeamsAdapter } = await import("@chat-adapter/teams").catch(chatPackageMissing("teams()", "@chat-adapter/teams"))
  const env = await channelEnv("teams", context)
  const adapterConfig: Record<string, unknown> = { ...options, appId: options.appId ?? env.appId }
  for (const field of ["apiUrl", "appId", "appPassword", "appTenantId"] as const) {
    const value = cleanSecret(adapterConfig[field] ?? env[field])
    if (value) adapterConfig[field] = value
    else delete adapterConfig[field]
  }
  return createTeamsAdapter(adapterConfig)
}

export async function createTelegramAdapterFromEnv(input: TelegramConnectorAdapterOptions = {}): Promise<Adapter> {
  const context = {}
  const { createTelegramAdapter } = await import("@chat-adapter/telegram").catch(chatPackageMissing("telegram()", "@chat-adapter/telegram"))
  const adapterOptions: Parameters<typeof createTelegramAdapter>[0] = {}
  const apiBaseUrl = cleanSecret(input.apiBaseUrl ?? await channelEnvValue("telegram", "apiBaseUrl", context))
  const botToken = cleanSecret(input.botToken ?? await channelEnvValue("telegram", "botToken", context))
  if (apiBaseUrl) adapterOptions.apiBaseUrl = apiBaseUrl
  if (input.apiUrl) adapterOptions.apiUrl = input.apiUrl
  if (botToken) adapterOptions.botToken = botToken
  if (input.userName) adapterOptions.userName = input.userName
  return createTelegramAdapter(adapterOptions)
}

const connectorLocks = new Map<string, Promise<unknown>>()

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

type ConnectorKV = Awaited<ReturnType<typeof importOptionalKV>>["kv"]

async function connectorKV(name: string): Promise<ConnectorKV> {
  const { kv } = await importOptionalKV(chatPackageMissing(`Sending with ${name}()`, "@vite-hub/kv"))
  return kv
}

async function connectorKVGet(kv: ConnectorKV, key: string, name: string): Promise<Record<string, unknown> | undefined> {
  try {
    const [error, value] = await kv.get(key)
    if (error) throw error
    return isRecord(value) ? value : undefined
  }
  catch (error) {
    if (isRuntimeDiagnostic(error) && (error.code === "KV_DISABLED" || error.code === "KV_STORE_NOT_FOUND")) {
      chatPackageMissing(`Sending with ${name}()`, "@vite-hub/kv")(error)
    }
    throw error
  }
}

async function connectorKVSet(kv: ConnectorKV, key: string, value: ConnectorReceipt | { threadId: string }): Promise<void> {
  const [error] = await kv.set(key, value)
  if (error) throw error
}

type ConnectorReceipt = { id: string } | { posted: true }

function storedReceipt(value: Record<string, unknown> | undefined): ConnectorReceipt | undefined {
  if (typeof value?.id === "string") return postReceipt({ id: value.id })
  if (value?.posted === true) return { posted: true }
  return undefined
}

function postReceipt(sent: { id?: string }): ConnectorReceipt {
  return sent.id ? { id: sent.id } : { posted: true }
}

function sendResult(receipt: ConnectorReceipt, recipient: string): ChatSendReceipt {
  return "id" in receipt ? { id: receipt.id, recipient } : { recipient }
}

interface ChatConnectorPlatform {
  name: "discord" | "slack" | "teams" | "telegram"
  label: string
  thread?: {
    isChannel: (adapter: ChatPlatformAdapter, recipient: string) => boolean
    rootThreadId: (adapter: ChatPlatformAdapter, recipient: string, root: { id: string, threadId: string }) => string
  }
  isNotFound: (error: unknown) => boolean
}

function chatPostable(message: TeamsChatMessage): AdapterPostableMessage {
  // SAFETY: Only `teams()` sends `TeamsAdaptiveCardMessage`, and the Teams adapter takes it in place of a Chat SDK message.
  return typeof message === "string" ? { markdown: message } : message as AdapterPostableMessage
}

function connectorRecipient(to: unknown, label: string): string {
  const recipient = isRecord(to) && typeof to.user === "string" && to.user ? `user:${to.user}` : to
  if (typeof recipient !== "string" || !recipient) throw channelErrors.CHANNEL_CHAT_RECIPIENT_MISSING({ label })
  return recipient
}

async function target(chat: ChatPlatformAdapter, recipient: string, label: string): Promise<string> {
  if (!recipient.startsWith("user:")) return recipient
  if (!chat.openDM) throw channelErrors.CHANNEL_CHAT_ADAPTER_UNSUPPORTED({ action: "open direct messages", label })
  return await chat.openDM(recipient.slice(5))
}

function chatConnector(platform: ChatConnectorPlatform, createAdapter: () => MaybePromise<ChatPlatformAdapter>): ChatConnector<TeamsChatMessage> {
  const { label, name } = platform
  let adapter: Promise<ChatPlatformAdapter> | undefined
  const useAdapter = (): Promise<ChatPlatformAdapter> => {
    if (!adapter) {
      const pending = adapter = Promise.resolve().then(createAdapter)
      pending.catch(() => {
        if (adapter === pending) adapter = undefined
      })
    }
    return adapter
  }
  return {
    async send(message, { recipient: to, thread, idempotencyKey }, beforePost) {
      const recipient = connectorRecipient(to, label)
      if (thread !== undefined && (!isRecord(thread) || typeof thread.key !== "string" || !thread.key)) throw channelErrors.CHANNEL_CHAT_THREAD_KEY_MISSING({ label })
      const chat = await useAdapter()
      if (!thread) {
        const post = async () => {
          await beforePost?.()
          return postReceipt(await chat.postMessage(await target(chat, recipient, label), chatPostable(message)))
        }
        if (!idempotencyKey) return sendResult(await post(), recipient)
        const kv = await connectorKV(name)
        const receiptKey = `${name}:messages:${connectorHash(`${recipient}\0${idempotencyKey}`)}`
        const receipt = await withConnectorLock(receiptKey, async () => {
          const stored = storedReceipt(await connectorKVGet(kv, receiptKey, name))
          if (stored) return stored
          const receipt = await post()
          await connectorKVSet(kv, receiptKey, receipt)
          return receipt
        })
        return sendResult(receipt, recipient)
      }
      const threads = platform.thread
      if (!threads) throw channelErrors.CHANNEL_CHAT_THREAD_UNSUPPORTED({ name })
      if (recipient.startsWith("user:") || !threads.isChannel(chat, recipient)) {
        throw channelErrors.CHANNEL_CHAT_THREAD_RECIPIENT_INVALID({ label })
      }
      if (!chat.postChannelMessage) throw channelErrors.CHANNEL_CHAT_ADAPTER_UNSUPPORTED({ action: "post channel messages", label })
      const postChannelMessage = chat.postChannelMessage.bind(chat)
      const kv = await connectorKV(name)
      const key = `${name}:threads:${connectorHash(`${recipient}\0${thread.key}`)}`
      const receiptKey = idempotencyKey ? `${key}:messages:${connectorHash(idempotencyKey)}` : undefined
      return await withConnectorLock(key, async () => {
        const stored = receiptKey ? storedReceipt(await connectorKVGet(kv, receiptKey, name)) : undefined
        const savedRoot = await connectorKVGet(kv, `${key}:root`, name)
        let threadId = typeof savedRoot?.threadId === "string" ? savedRoot.threadId : undefined
        if (stored) return sendResult(stored, threadId ?? recipient)
        await beforePost?.()
        if (!threadId) {
          const root = await postChannelMessage(recipient, chatPostable(thread.root ?? message))
          if (!root.id) throw channelErrors.CHANNEL_CHAT_ROOT_ID_MISSING({ label })
          threadId = threads.rootThreadId(chat, recipient, root)
          await connectorKVSet(kv, `${key}:root`, { threadId })
          if (thread.root === undefined) {
            if (receiptKey) await connectorKVSet(kv, receiptKey, { id: root.id })
            return { id: root.id, recipient: threadId }
          }
        }
        const sent = postReceipt(await chat.postMessage(threadId, chatPostable(message)))
        if (receiptKey) await connectorKVSet(kv, receiptKey, sent)
        return sendResult(sent, threadId)
      })
    },
    async update(id, message, { recipient }) {
      const chat = await useAdapter()
      const edited = await chat.editMessage(await target(chat, connectorRecipient(recipient, label), label), id, chatPostable(message))
      return { id: edited.id || id }
    },
    async delete(id, { recipient }) {
      const chat = await useAdapter()
      try {
        await chat.deleteMessage(await target(chat, connectorRecipient(recipient, label), label), id)
      }
      catch (error) {
        if (!(isRecord(error) && error.code === "NOT_FOUND") && !platform.isNotFound(error)) throw error
      }
    },
    async react(id, emoji, { recipient }) {
      const chat = await useAdapter()
      await chat.addReaction(await target(chat, connectorRecipient(recipient, label), label), id, emoji)
    },
  }
}

/** Adds `send`, `update`, `delete`, and `react` to a chat Channel adapter. The connector is created on the first call. */
export function withChatSend<TChannel extends object, TMessage = ChatMessage>(channel: TChannel, channelCapabilities: ChannelCapabilities, createConnector: () => ChatConnector<TMessage>): ChatChannelAdapter<TChannel, TMessage> {
  let connector: ChatConnector<TMessage> | undefined
  const use = () => connector ??= createConnector()
  return Object.assign(channel, {
    channelCapabilities,
    send: async (message: TMessage, options: ChatSendOptions) => await use().send(message, options),
    sendPaced: async (message: TMessage, options: ChatSendOptions, beforePost: () => Promise<void>) => await use().send(message, options, beforePost),
    update: async (id: string, message: TMessage, options: ChatMessageOptions) => await use().update(id, message, options),
    delete: async (id: string, options: ChatMessageOptions) => await use().delete(id, options),
    react: async (id: string, emoji: string, options: ChatMessageOptions) => await use().react(id, emoji, options),
    handlesIdempotencyKey: true as const,
  })
}

function connectorAdapter<TOptions>(input: TOptions | ChatConnectorAdapter | undefined, fromOptions: (options: TOptions | undefined) => Promise<ChatPlatformAdapter>): () => MaybePromise<ChatPlatformAdapter> {
  if (isChatAdapter(input)) return () => input
  if (isChatAdapterFactory(input)) return input
  return () => fromOptions(input)
}

function isChatAdapterFactory(value: unknown): value is () => MaybePromise<ChatPlatformAdapter> {
  return typeof value === "function"
}

function decodeTeamsThread(adapter: ChatPlatformAdapter, threadId: string): Record<string, unknown> & { conversationId: string } {
  const data = adapter.decodeThreadId(threadId)
  if (!isRecord(data) || typeof data.conversationId !== "string") throw channelErrors.CHANNEL_CHAT_RECIPIENT_INVALID({ label: "Teams" })
  return { ...data, conversationId: data.conversationId }
}

function teamsRootThreadId(adapter: ChatPlatformAdapter, recipient: string, root: { id: string, threadId: string }): string {
  if (root.threadId !== recipient && /;messageid=\d+/.test(decodeTeamsThread(adapter, root.threadId).conversationId)) return root.threadId
  const target = decodeTeamsThread(adapter, recipient)
  return adapter.encodeThreadId({ ...target, conversationId: `${target.conversationId};messageid=${root.id}` })
}

function isTeamsNotFound(error: unknown): boolean {
  const cause = isRecord(error) ? error.originalError : undefined
  if (!isRecord(cause)) return false
  const status = isRecord(cause.innerHttpError) ? cause.innerHttpError.statusCode : cause.statusCode ?? cause.status
  return status === 404
}

const teamsConnectorPlatform: ChatConnectorPlatform = {
  name: "teams",
  label: "Teams",
  thread: {
    isChannel: (adapter, recipient) => !/;messageid=/.test(decodeTeamsThread(adapter, recipient).conversationId),
    rootThreadId: teamsRootThreadId,
  },
  isNotFound: isTeamsNotFound,
}

async function createTeamsConnectorAdapterFromEnv(options: TeamsConnectorAdapterOptions): Promise<Adapter> {
  const appId = typeof options.appId === "function" ? await options.appId() : options.appId
  return createTeamsAdapterFromEnv({ ...options, appId }, {})
}

export function teamsConnector(options: TeamsConnectorOptions = {}): ChatConnector<TeamsChatMessage> {
  return chatConnector(teamsConnectorPlatform, connectorAdapter(options.adapter, input => createTeamsConnectorAdapterFromEnv(input ?? {})))
}

function decodeSlackThread(adapter: ChatPlatformAdapter, threadId: string): { channel: string, threadTs: string } {
  const data = adapter.decodeThreadId(threadId)
  if (!isRecord(data) || typeof data.channel !== "string" || typeof data.threadTs !== "string") throw channelErrors.CHANNEL_CHAT_RECIPIENT_INVALID({ label: "Slack" })
  return { channel: data.channel, threadTs: data.threadTs }
}

const slackConnectorPlatform: ChatConnectorPlatform = {
  name: "slack",
  label: "Slack",
  thread: {
    isChannel: (adapter, recipient) => !decodeSlackThread(adapter, recipient).threadTs,
    rootThreadId: (adapter, recipient, root) => adapter.encodeThreadId({ channel: decodeSlackThread(adapter, recipient).channel, threadTs: root.id }),
  },
  isNotFound: error => isRecord(error) && isRecord(error.data) && error.data.error === "message_not_found",
}

export function slackConnector(options: SlackConnectorOptions): ChatConnector {
  const input = isRecord(options) ? options.adapter : undefined
  if (!isChatAdapter(input) && typeof input !== "function") throw channelErrors.CHANNEL_SLACK_ADAPTER_MISSING()
  return chatConnector(slackConnectorPlatform, typeof input === "function" ? input : () => input)
}

const slackWithoutOutbound = "Pass a Chat SDK adapter to `slack({ adapter })` to send or change messages."

/** The capabilities of a `slack()` Channel without an adapter: it receives but cannot send. */
export const receiveOnlySlackCapabilities: ChannelCapabilities = defineDriverCapabilities("slack", {
  send: false,
  pull: false,
  firehose: false,
  thread: false,
  update: false,
  delete: false,
  react: false,
}, {
  send: slackWithoutOutbound,
  pull: inspectCapabilities(slackCapabilities)?.reasons.pull ?? "Slack pushes events to a webhook.",
  firehose: inspectCapabilities(slackCapabilities)?.reasons.firehose ?? "Slack pushes events to a webhook.",
  thread: slackWithoutOutbound,
  update: slackWithoutOutbound,
  delete: slackWithoutOutbound,
  react: slackWithoutOutbound,
})

const discordConnectorPlatform: ChatConnectorPlatform = {
  name: "discord",
  label: "Discord",
  isNotFound: error => isRecord(error) && isRecord(error.originalError) && error.originalError.status === 404,
}

export function discordConnector(options: DiscordConnectorOptions = {}): ChatConnector {
  return chatConnector(discordConnectorPlatform, connectorAdapter(options.adapter, input => createDiscordAdapterFromEnv(input ?? {}, {})))
}

const telegramConnectorPlatform: ChatConnectorPlatform = {
  name: "telegram",
  label: "Telegram",
  isNotFound: error => error instanceof Error && /message to delete not found/i.test(error.message),
}

export function telegramConnector(options: TelegramConnectorOptions = {}): ChatConnector {
  return chatConnector(telegramConnectorPlatform, connectorAdapter(options.adapter, createTelegramAdapterFromEnv))
}

const discordApiBaseUrl = "https://discord.com/api/v10"

function discordThreadId(threadId: string): string | undefined {
  const parts = threadId.split(":")
  return parts[0] === "discord" ? maybeString(parts[3]) : undefined
}

function addDiscordThreadTitleSupport(adapter: Adapter, options: DiscordAdapterOptions, botToken: string | undefined): void {
  if (!botToken || typeof Reflect.get(adapter, "setThreadTitle") === "function") return
  Object.defineProperty(adapter, "setThreadTitle", {
    configurable: true,
    value: async (threadId: string, title: string) => {
      const id = discordThreadId(threadId)
      const name = title.replace(/\s+/g, " ").trim().slice(0, 100).trim()
      if (!id || !name) return
      const response = await fetch(`${(options.apiUrl || discordApiBaseUrl).replace(/\/+$/, "")}/channels/${id}`, {
        body: JSON.stringify({ name }),
        headers: {
          Authorization: `Bot ${botToken}`,
          "Content-Type": "application/json",
        },
        method: "PATCH",
      })
      if (!response.ok) {
        const error = await response.text().catch(() => response.statusText)
        throw channelErrors.CHANNEL_DISCORD_THREAD_TITLE_FAILED({ error, status: response.status })
      }
    },
  })
}
