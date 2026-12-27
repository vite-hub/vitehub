import { join } from "node:path"

import { Chat, Message } from "chat"
import { afterEach, describe, expect, it, vi } from "vitest"

import { installChannelsConsoleHost } from "../src/channels-console-host.ts"
import { access } from "../src/capabilities/access.ts"
import { mcp } from "../src/capabilities/mcp.ts"
import { agentPlugins } from "../src/capabilities/plugins.ts"
import { transcribe } from "../src/capabilities/transcribe.ts"
import { webChat } from "../src/channels.ts"
import { telegram } from "@vite-hub/channels/adapters"
import { defineCapability } from "../src/capability-runtime.ts"
import { defineChatCapability } from "../src/chat-trigger.ts"
import { defineAgent } from "../src/index.ts"
import { channelConversationArchive } from "../src/internal/channel-conversation.ts"
import { interruptedChatRetrySuffix } from "../src/internal/chat-reply.ts"
import { createMemoryAgentInvocationStore, defineAgentInvocations } from "../src/invocations.ts"
import { agentChannelOperations } from "../src/operations.ts"
import { createChannelChatRouteHandler, createChannelWebhookRouteHandler } from "../src/server/internal.ts"
import { createCloudflareAgentState } from "../src/state/providers/cloudflare.ts"
import { createLibsqlAgentState } from "../src/state/sqlite.ts"
import { createFakeCloudflareStateNamespace } from "./support/cloudflare-state-namespace.ts"

import { createOperationRegistry } from "@vite-hub/internal/operations"
import { tempDir } from "./support/temp.ts"

import type { AgentCapabilityDefinition, AgentChatOptions } from "../src/types.ts"
import type { OperationApp } from "@vite-hub/internal/operations"
import type { Adapter, ChatInstance, StateAdapter, WebhookOptions } from "chat"

vi.mock("cloudflare:workers", () => ({ DurableObject: class {} }))

const webhookUrl = "https://example.com/_vitehub/agents/support/webhooks/telegram"

vi.setConfig({ testTimeout: 30_000 })
const photo = Buffer.from([1, 2, 3])

interface TelegramMessage {
  chat: { id: number, type: "private" | "supergroup" }
  date: number
  document?: { file_name: string, file_size: number, mime_type: string, url: string }
  from: { id: number, username: string }
  message_id: number
  photo?: { file_id: string, file_name: string, file_size: number }[]
  text: string
}

function telegramAdapter(options: { cache?: boolean, name?: string, window?: number } = {}) {
  let chat: ChatInstance | undefined
  let sent = 0
  const messages: Message[] = []
  const adapter = {
    channelIdFromThreadId: (threadId: string) => threadId,
    editMessage: vi.fn(async (threadId: string, messageId: string, message: unknown) => ({ id: messageId, raw: { message }, threadId })),
    fetchMessages: vi.fn(async (threadId: string) => ({
      messages: messages.filter(message => message.threadId === threadId).slice(Math.max(0, messages.filter(message => message.threadId === threadId).length - (options.window ?? 1000))),
    })),
    handleWebhook: vi.fn(async (request: Request, webhookOptions?: WebhookOptions) => {
      const body = await request.json() as { message?: TelegramMessage }
      const raw = body.message
      if (!raw || !chat) return Response.json({ ok: true })
      const message = new Message({
        attachments: raw.photo
          ? [{ fetchData: async () => photo, fetchMetadata: { fileId: "photo-1" }, mimeType: "image/jpeg", name: "meal.jpg", size: photo.length, type: "image" }]
          : raw.document
            ? [{ mimeType: raw.document.mime_type, name: raw.document.file_name, size: raw.document.file_size, type: "file", url: raw.document.url }]
            : [],
        author: { fullName: "Maxi", isBot: false, isMe: false, userId: String(raw.from.id), userName: "maxi" },
        formatted: { children: [], type: "root" },
        id: String(raw.message_id),
        isMention: raw.chat.type === "supergroup",
        metadata: { dateSent: new Date(raw.date * 1000), edited: false },
        raw: body,
        text: raw.text ?? "",
        threadId: `telegram:${raw.chat.id}`,
      })
      messages.push(message)
      await chat.processMessage(adapter as unknown as Adapter, message.threadId, message, webhookOptions)
      return Response.json({ ok: true })
    }),
    initialize: vi.fn(async (instance: ChatInstance) => {
      chat = instance
    }),
    isDM: vi.fn((threadId: string) => Number(threadId.split(":")[1]) > 0),
    name: options.name ?? "telegram",
    persistThreadHistory: options.cache ?? true,
    postMessage: vi.fn(async (threadId: string, message: unknown) => {
      const id = `sent-${++sent}`
      messages.push(new Message({
        attachments: [],
        author: { fullName: "vitehub", isBot: true, isMe: true, userId: "self", userName: "vitehub" },
        formatted: { children: [], type: "root" },
        id,
        metadata: { dateSent: new Date(new Date((messages.at(-1)?.metadata.dateSent ?? new Date()).getTime() + 1000)), edited: false },
        raw: { message },
        text: typeof message === "string" ? message : String((message as { markdown?: string }).markdown ?? ""),
        threadId,
      }))
      return { id, raw: { message }, threadId }
    }),
    rehydrateAttachment: (attachment: unknown) => ({ ...(attachment as object), fetchData: async () => photo }),
    startTyping: vi.fn(async () => {}),
    userName: "vitehub",
  }
  return Object.assign(adapter, {
    deleteHistory: async (userKey: string) => {
      if (!chat) throw new Error("Chat is not initialized")
      return await chat.history.user.delete({ userKey })
    },
    messages,
  })
}

interface Fixture {
  adapter: ReturnType<typeof telegramAdapter>
  invocationStore: ReturnType<typeof createMemoryAgentInvocationStore>
  history: (threadId: string) => Promise<Response>
  state: StateAdapter
  recover: (placeholder?: "edit" | "failed-edit", retryFailure?: boolean) => Promise<void>
  say: (id: number, text: string, extra?: Partial<TelegramMessage>, chat?: number, webhook?: string) => Promise<void>
}

afterEach(() => {
  vi.useRealTimers()
})

let memoryFixtures = 0

interface FixtureOptions {
  adapterName?: string
  channel?: string
  webhookIds?: string[]
  cache?: boolean
  content?: boolean
  rejection?: "access" | "filter"
  chatAccess?: boolean
  authority?: "connection" | "write" | "workspace-write"
  baseCapabilities?: AgentCapabilityDefinition[]
  channelCapabilities?: AgentCapabilityDefinition[]
  otherChannelCapabilities?: AgentCapabilityDefinition[]
  resolveCapabilities?: () => AgentCapabilityDefinition[]
  identity?: AgentChatOptions["identity"]
  concurrency?: AgentChatOptions["concurrency"]
  run?: () => Promise<{ text: string }>
  secretToken?: false
  state?: "cloudflare" | "libsql" | "memory"
  transcripts?: false | { maxPerUser?: number, retention?: number }
  window?: number
  journalFails?: boolean
}

async function fixture(options: FixtureOptions = {}): Promise<Fixture> {
  vi.useFakeTimers({ toFake: ["Date"] })
  const idOffset = (options.state === "memory" ? ++memoryFixtures : 0) * 10_000
  const directory = await tempDir("vitehub-conversation-")
  const kind = options.state ?? "libsql"
  const libsql = createLibsqlAgentState({ url: `file:${join(directory, "state.sqlite")}` })
  const state = kind === "cloudflare" ? createCloudflareAgentState({ namespace: createFakeCloudflareStateNamespace() }) : kind === "libsql" ? libsql : undefined
  const adapter = telegramAdapter({ ...(options.adapterName ? { name: options.adapterName } : {}), ...(options.cache === undefined ? {} : { cache: options.cache }), ...(options.window === undefined ? {} : { window: options.window }) })
  let turn = 0
  const invocationStore = createMemoryAgentInvocationStore()
  const invocations = defineAgentInvocations({ ...(options.content ? { content: "content" as const } : {}), store: invocationStore })
  const channel = options.channel ?? "telegram"
  const webhook = { adapter: "telegram", secretHeader: "x-test-secret", secret: options.secretToken ?? (() => "history-secret") }
  const capabilities: AgentCapabilityDefinition[] = [
    defineChatCapability({
      platforms: { telegram: () => adapter as unknown as Adapter },
      stream: false,
      ...(options.concurrency ? { concurrency: options.concurrency } : {}),
      ...(options.rejection === "filter" ? { filter: () => false } : {}),
      ...(options.identity ? { identity: options.identity } : {}),
      ...(options.transcripts !== undefined ? { transcripts: options.transcripts } : {}),
      webhooks: { [channel]: webhook },
    }),
  ]
  if (options.rejection === "access") capabilities.push(access({ chat: { resolve: () => false } }))
  if (options.chatAccess !== undefined) capabilities.unshift(access({ chat: { resolve: () => options.chatAccess } }))
  if (options.authority === "connection") capabilities.push(defineCapability({ id: "mail", requires: [{ primitive: "connections" }] }))
  if (options.authority === "write") capabilities.push(defineCapability({ id: "send", mode: "write" }))
  if (options.authority === "workspace-write") capabilities.push(defineCapability({ id: "files", requires: [{ primitive: "workspace", workspace: { mode: "write" } }] }))
  const agent = defineAgent({
    ...(options.webhookIds ? { capabilities: options.resolveCapabilities ?? options.baseCapabilities, channels: { [channel]: telegram({
      adapter: () => adapter as unknown as Adapter,
      capabilities: options.channelCapabilities,
      messages: { stream: false },
      webhooks: options.webhookIds.map(id => ({ ...webhook, id, provider: `custom-${id}`, stateScope: id })),
    }), ...(options.otherChannelCapabilities ? { other: telegram({
      adapter: () => telegramAdapter({ name: "other" }) as unknown as Adapter,
      capabilities: options.otherChannelCapabilities,
      webhooks: false,
    }) } : {}) } } : { capabilities: [...capabilities, ...(options.baseCapabilities ?? [])] }),
    driver: { run: options.run ?? (() => ({ text: `reply ${++turn}` })) },
    invocations,
    name: "support",
    runtime: false,
  })
  const handler = createChannelWebhookRouteHandler(agent as never)
  const routeOptions = { agentIdentity: { name: "support" }, ...(state ? { state } : {}) }
  installChannelsConsoleHost({
    agents: { support: agent },
    handlers: { support: handler },
    options: () => routeOptions,
  })
  return {
    adapter,
    invocationStore,
    async recover(placeholder, retryFailure = false) {
      const message = adapter.messages.find(message => !message.author.isBot)!
      const key = `chat:support:${channel}:vitehub:interrupted-chat`
      await state!.set(key, {
        interrupted: {
          agentName: "support", runId: "interrupted", threadId: message.threadId,
          message: { ...message.toJSON(), id: retryFailure ? message.id : `${message.id}${interruptedChatRetrySuffix}` },
          startedAt: new Date(Date.now() - 1_000).toISOString(),
          transcriptUserKey: message.userKey ?? null,
          ...(placeholder ? { placeholderId: "restart-placeholder" } : {}),
        },
      })
      if (placeholder === "failed-edit") adapter.editMessage.mockRejectedValueOnce(new Error("placeholder deleted"))
      if (retryFailure) {
        const failure = new Error("retry dispatch failed")
        const dispatch = vi.spyOn(Chat.prototype, "processMessage").mockRejectedValueOnce(failure)
        const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined)
        const stop = handler.resume({ ...routeOptions, webhookState: state, recoverInterruptedBefore: Date.now() })
        try {
          await vi.waitFor(() => expect(consoleError.mock.calls.some(call => call.includes(failure))).toBe(true))
          await stop()
          await vi.waitFor(async () => {
            const saved = await state!.get<Record<string, { recoveryToken?: string }>>(key)
            expect(saved?.interrupted).toBeDefined()
            expect(saved?.interrupted).not.toHaveProperty("recoveryToken")
          })
        }
        finally {
          await stop()
          dispatch.mockRestore()
          consoleError.mockRestore()
        }
      }
      const stop = handler.resume({ ...routeOptions, webhookState: state, recoverInterruptedBefore: Date.now() })
      try {
        await vi.waitFor(async () => expect(await state!.get(key)).toBeNull(), { timeout: 5_000 })
      }
      finally {
        await stop()
      }
    },
    history: threadId => {
      if (options.journalFails) invocations.list = async () => { throw new Error("journal down") }
      return handler(new Request(webhookUrl, {
        body: JSON.stringify({ threadId }),
        headers: { "content-type": "application/json", "x-test-secret": "history-secret", "x-vitehub-channel-history": "1" },
        method: "POST",
      }), channel, routeOptions)
    },
    async say(id, text, extra = {}, chat = 456, webhook = channel) {
      vi.setSystemTime(new Date(Date.parse("2026-06-10T12:00:00.000Z") + id * 60_000))
      const message: TelegramMessage = { chat: { id: chat, type: "private" }, date: Math.floor(Date.now() / 1000), from: { id: chat, username: "maxi" }, message_id: id + idOffset, text, ...extra }
      const response = await handler(new Request(new URL(webhook, webhookUrl), {
        body: JSON.stringify({ message, update_id: id + idOffset }),
        headers: { "x-test-secret": "history-secret" },
        method: "POST",
      }), webhook, routeOptions)
      expect(response.status).toBe(200)
    },
    state: state ?? libsql,
  }
}

const adminContext = (overrides: Partial<OperationApp> = {}): OperationApp => ({
  access: { mode: "open", sections: "all" },
  request: new Request("http://vitehub.local/_vitehub/rpc/channels.list"),
  user: null,
  ...overrides,
})

const operations = {
  "channels.list": agentChannelOperations[0],
  "channels.threads": agentChannelOperations[1],
  "channels.conversation": agentChannelOperations[2],
  "conversations.export": agentChannelOperations[3],
  "channels.status": agentChannelOperations[4],
  "channels.deliveries": agentChannelOperations[5],
}
type Operations = typeof operations
type OperationInput<Name extends keyof Operations> = Parameters<Operations[Name]["run"]>[0]
type OperationRequest<Name extends keyof Operations> = Omit<OperationInput<Name>, "format" | "media"> & Partial<Pick<OperationInput<Name>, Extract<keyof OperationInput<Name>, "format" | "media">>>

const registry = createOperationRegistry([{ operations: agentChannelOperations }])

function operation<Name extends keyof Operations>(name: Name, overrides: Partial<OperationApp> = {}, caller: "http" | "agent" = "http") {
  return async (input: OperationRequest<Name>): Promise<Awaited<ReturnType<Operations[Name]["run"]>>> => {
    const result = await registry.call(name, input, { app: adminContext(overrides), caller })
    if (!result.ok) throw Object.assign(new Error(result.failure.why), result.failure)
    return result.output as Awaited<ReturnType<Operations[Name]["run"]>>
  }
}

const parseArchive = (text: string) => JSON.parse(text) as ReturnType<typeof channelConversationArchive>

const conversation = (thread = "telegram:456", overrides: Partial<OperationApp> = {}, caller: "http" | "agent" = "http") => operation("channels.conversation", overrides, caller)({ agent: "support", channel: "telegram", thread })
const lines = (messages: ReadonlyArray<{ role: string, text: string }>) => messages.map(message => `${message.role}: ${message.text}`)

describe("Channel conversation operations", () => {
  it("belongs to the channels section, with a name per surface", () => {
    expect(agentChannelOperations.map(candidate => [candidate.name, candidate.section, candidate.kind])).toEqual([
      ["channels.list", "channels", "read"],
      ["channels.threads", "channels", "read"],
      ["channels.conversation", "channels", "read"],
      ["conversations.export", "channels", "read"],
      ["channels.status", "channels", "read"],
      ["channels.deliveries", "channels", "read"],
    ])
  })

  it("lists each delivery with the Invocation it started, or why it started none", async () => {
    const chat = await fixture({ rejection: "filter" })
    await chat.say(1, "ignored by the filter")
    const rejected = await operation("channels.deliveries")({ agent: "support", channel: "telegram" })
    expect(rejected.deliveries).toEqual([expect.objectContaining({ reason: "filtered", sourceId: "1", status: "rejected" })])
    expect(rejected.deliveries[0]).not.toHaveProperty("invocationId")

    const answered = await fixture()
    await answered.say(2, "hello")
    const [delivery] = (await operation("channels.deliveries")({ agent: "support", channel: "telegram" })).deliveries
    expect(delivery).toMatchObject({ invocationId: expect.stringMatching(/^sha256_/), sourceId: "2", status: "completed" })
    expect(await answered.invocationStore.get(delivery!.invocationId!)).toMatchObject({ status: "completed" })
    await expect(operation("channels.deliveries", { conversations: "participant" }, "agent")({ agent: "support", channel: "telegram" }))
      .rejects.toMatchObject({ code: "AGENT_CHANNELS_FORBIDDEN" })
  })

  it("refuses Chat before discovering Connection-backed plugin servers without access({ chat })", async () => {
    const source = await tempDir("vitehub-chat-plugin-")
    const mcpOptions = { issues: { connection: "github" } }
    const capability = agentPlugins({ plugins: { tracker: { source, mcp: mcpOptions } } })
    const resolve = vi.spyOn(capability, "resolve")
    const run = vi.fn(async () => ({ text: "owner data" }))
    const chat = await fixture({ baseCapabilities: [capability], run })
    await chat.say(1, "list private issues")
    expect(resolve).not.toHaveBeenCalled()
    expect(run).not.toHaveBeenCalled()
    const { deliveries } = await operation("channels.deliveries")({ agent: "support", channel: "telegram" })
    expect(deliveries).toEqual([expect.objectContaining({ reason: "no-chat-access", status: "rejected" })])
  })

  it("leaves skills-only plugins and disabled MCP servers without Connection requirements", () => {
    const tracker = { source: ".", components: { mcp: false }, mcp: { issues: { connection: "github" } } }
    expect(agentPlugins({ plugins: { skills: ".", tracker } }).requires).toBeUndefined()
  })

  it.each(["connection", "write", "workspace-write"] as const)("refuses Channel authors when the Agent holds a %s Capability and declares no access({ chat })", async (authority) => {
    const run = vi.fn(async () => ({ text: "owner data" }))
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    try {
      const chat = await fixture({ authority, run })
      await chat.say(1, "read me the owner's mail")
      await chat.say(2, "and again")
      expect(run).not.toHaveBeenCalled()
      const { deliveries } = await operation("channels.deliveries")({ agent: "support", channel: "telegram" })
      expect(deliveries.map(({ reason, sourceId, status }) => ({ reason, sourceId, status })).sort((a, b) => a.sourceId.localeCompare(b.sourceId))).toEqual([
        { reason: "no-chat-access", sourceId: "1", status: "rejected" },
        { reason: "no-chat-access", sourceId: "2", status: "rejected" },
      ])
      const warnings = warn.mock.calls.map(([line]) => String(line)).filter(line => line.includes("AGENT_CHANNELS_REFUSE_ALL_AUTHORS"))
      expect(warnings).toHaveLength(1)
      expect(warnings[0]).toContain('Channel "telegram"')
      expect(warnings[0]).toContain("The Agent support has chat Channels with")
    }
    finally {
      warn.mockRestore()
    }
  })

  it("records an author that access({ chat }) refuses as unauthorized, without the missing-access warning", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    try {
      const run = vi.fn(async () => ({ text: "owner data" }))
      const chat = await fixture({ authority: "connection", chatAccess: false, run })
      await chat.say(1, "read me the owner's mail")
      expect(run).not.toHaveBeenCalled()
      const { deliveries } = await operation("channels.deliveries")({ agent: "support", channel: "telegram" })
      expect(deliveries).toEqual([expect.objectContaining({ reason: "unauthorized", sourceId: "1", status: "rejected" })])
      expect(warn.mock.calls.flat().join("\n")).not.toContain("AGENT_CHANNELS_REFUSE_ALL_AUTHORS")
    }
    finally {
      warn.mockRestore()
    }
  })

  it("admits Channel authors that access({ chat }) accepts, and every author when the Agent holds no authority", async () => {
    const run = vi.fn(async () => ({ text: "ok" }))
    const allowed = await fixture({ authority: "connection", chatAccess: true, run })
    await allowed.say(1, "hello")
    expect(run).toHaveBeenCalledTimes(1)
    const open = await fixture({ run })
    await open.say(2, "hello")
    expect(run).toHaveBeenCalledTimes(2)
  })

  it("uses only the normalized Capabilities of the active Channel", async () => {
    const writer = defineCapability({ id: "files", mode: "write" })
    const bundle = defineCapability({ id: "bundle", capabilities: [writer] })
    const reader = defineCapability({ id: "files", mode: "read" })
    const run = vi.fn(async () => ({ text: "ok" }))
    const blocked = await fixture({ webhookIds: ["telegram"], channelCapabilities: [bundle], run })
    await blocked.say(1, "hello")
    expect(run).not.toHaveBeenCalled()
    const otherWriter = defineCapability({ id: "other-files", mode: "write" })
    const open = await fixture({ webhookIds: ["telegram"], baseCapabilities: [reader], channelCapabilities: [bundle], otherChannelCapabilities: [otherWriter], run })
    await open.say(2, "hello")
    expect(run).toHaveBeenCalledTimes(1)
  })

  it("requires admission without evaluating the per-Invocation Capability resolver", async () => {
    const resolveCapabilities = vi.fn(() => [defineCapability({ id: "files", mode: "write" })])
    const run = vi.fn(async () => ({ text: "ok" }))
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    try {
      const chat = await fixture({ webhookIds: ["telegram"], resolveCapabilities, run })
      await chat.say(1, "hello")
      expect(resolveCapabilities).not.toHaveBeenCalled()
      expect(run).not.toHaveBeenCalled()
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('first in Channel "telegram"\'s `capabilities` list'))
    }
    finally {
      warn.mockRestore()
    }
  })

  it("runs the Capability resolver once after explicit Channel admission", async () => {
    const resolveCapabilities = vi.fn(() => [defineCapability({ id: "files", mode: "write" })])
    const resolve = vi.fn(() => true)
    const run = vi.fn(async () => ({ text: "ok" }))
    const chat = await fixture({ webhookIds: ["telegram"], channelCapabilities: [access({ chat: { resolve } })], resolveCapabilities, run })
    await chat.say(1, "hello")
    expect(resolve).toHaveBeenCalledBefore(resolveCapabilities)
    expect(resolveCapabilities).toHaveBeenCalledOnce()
    expect(run).toHaveBeenCalledOnce()
  })

  it.each([
    mcp({ servers: { mail: () => ({ connection: "mail" }) } }),
    transcribe(() => ({ execute: () => "transcript", artifacts: { audio: true } })),
  ])("requires admission for $id when its resolver could select authority", async (capability) => {
    expect(capability.requires).toBeUndefined()
    const run = vi.fn(async () => ({ text: "ok" }))
    const chat = await fixture({ baseCapabilities: [capability], run })
    await chat.say(1, "hello")
    expect(run).not.toHaveBeenCalled()
  })

  it("lists the Channels with the provider and whether ViteHub keeps their transcripts", async () => {
    await fixture({ state: "memory" })
    await expect(operation("channels.list")({})).resolves.toMatchObject({
      channels: [{ agent: "support", channel: "telegram", conversations: true, provider: "telegram", retention: { durable: false, maxMessages: 100, mode: "provider-window", transcripts: false, warning: expect.stringContaining("100 messages for 7 days") } }],
    })
    await fixture({ transcripts: false })
    await expect(operation("channels.list")({})).resolves.toMatchObject({ channels: [{ retention: { durable: false, mode: "provider-window", transcripts: false } }] })
    await fixture()
    await expect(operation("channels.list")({})).resolves.toMatchObject({ channels: [{ retention: { durable: true, mode: "durable-transcripts", transcripts: true } }] })
  })

  it("lists deliveries by Channel ID across custom webhook registrations", async () => {
    const chat = await fixture({ channel: "helpdesk", webhookIds: ["primary", "secondary"] })
    await chat.say(1, "first webhook", {}, 456, "primary")
    await chat.say(2, "second webhook", {}, 456, "secondary")
    await expect(operation("channels.list")({})).resolves.toMatchObject({ channels: [{ channel: "helpdesk" }] })
    const list = operation("channels.deliveries")
    const input = { agent: "support", channel: "helpdesk" }
    expect((await list(input)).deliveries.map(delivery => delivery.sourceId)).toEqual(["2", "1"])
    expect((await list({ ...input, limit: 1 })).deliveries.map(delivery => delivery.sourceId)).toEqual(["2"])
    await expect(list({ channel: "helpdesk" })).resolves.toMatchObject({ agent: "support", channel: "helpdesk", deliveries: [{ sourceId: "2" }, { sourceId: "1" }] })
  })

  it("lists the threads from the journal, with a cursor that survives new threads", async () => {
    const chat = await fixture({ state: "cloudflare" })
    await chat.say(1, "hello")
    await chat.say(3, "other chat", {}, 789)
    const threads = await operation("channels.threads")({ agent: "support", channel: "telegram" })
    expect(threads.threads.map(thread => thread.thread).sort()).toEqual(["telegram:456", "telegram:789"])
    expect(threads.threads[0]).toMatchObject({ invocationCount: 1, participants: ["Maxi"] })
    expect(threads.threads[0]).not.toHaveProperty("messageCount")
    const first = await operation("channels.threads")({ agent: "support", channel: "telegram", limit: 1 })
    expect(first.threads).toHaveLength(1)
    expect(first.nextCursor).toMatch(/^[\w-]+$/)
    const { cli } = agentChannelOperations[1]
    const format = cli ? cli.format : undefined
    const printed = format?.(first) ?? ""
    expect(printed.split("\n")[0]).toMatch(/^LAST ACTIVITY\s+THREAD\s+TITLE\s+INVOCATIONS\s+PARTICIPANTS$/)
    expect(printed).toMatch(/\btelegram:\d+\s+-\s+1\s+Maxi\n/)
    expect(printed).toContain(`More threads: add --cursor ${first.nextCursor}\n`)
    const multiline = format?.({ ...first, nextCursor: undefined, threads: [{ ...first.threads[0], title: "First\r\nthread", participants: ["Maxi\nSupport"] }] }) ?? ""
    expect(multiline.split("\n")).toEqual([
      expect.stringMatching(/^LAST ACTIVITY\s+THREAD\s+TITLE\s+INVOCATIONS\s+PARTICIPANTS$/),
      expect.stringMatching(/\btelegram:\d+\s+First thread\s+1\s+Maxi Support$/),
      "",
    ])
    await chat.say(5, "new chat", {}, 1000)
    const second = await operation("channels.threads")({ agent: "support", channel: "telegram", cursor: first.nextCursor, limit: 1 })
    expect(second.threads).toHaveLength(1)
    expect(second.threads[0].thread).not.toBe(first.threads[0].thread)
    const all = await operation("channels.threads")({ agent: "support", channel: "telegram" })
    expect(all.threads.map(thread => thread.thread)).toContain(second.threads[0].thread)
    await expect(operation("channels.threads")({ agent: "support", channel: "telegram", cursor: "nope" })).rejects.toMatchObject({ code: "AGENT_CHANNELS_CURSOR_INVALID", status: 400 })
  })

  it("reads journal threads using the Channel id when its adapter key differs", async () => {
    const chat = await fixture({ channel: "support-telegram", transcripts: false })
    await chat.say(1, "hello")
    const input = { agent: "support", channel: "support-telegram" }
    await expect(operation("channels.threads")(input)).resolves.toMatchObject({ threads: [{ thread: "telegram:456" }] })
    await expect(operation("channels.conversation")({ ...input, thread: "telegram:456" })).resolves.toMatchObject({ messageCount: 2 })
  })

  it("saves every message to the transcripts, so a conversation outlives the provider window", async () => {
    const chat = await fixture({ cache: false, window: 2 })
    await chat.say(1, "first question")
    await chat.say(3, "second question")
    await chat.say(5, "third question")
    const read = await conversation()
    expect(read.retention).toMatchObject({ durable: true, mode: "durable-transcripts" })
    expect(lines(read.messages)).toEqual([
      "user: first question",
      "assistant: reply 1",
      "user: second question",
      "assistant: reply 2",
      "user: third question",
      "assistant: reply 3",
    ])
    expect(new Set(read.messages.map(message => message.id)).size).toBe(read.messages.length)
    for (const message of read.messages) expect(message.invocationId, message.text).toEqual(expect.any(String))
    expect(read.messages[1].invocationId).toBe(read.messages[0].invocationId)
    expect(read.messages[1].invocationId).not.toBe(read.messages[3].invocationId)
    expect(read.messages.map(message => message.source)).toContain("transcript")
    expect(read.messages[0].author).toMatchObject({ id: "456" })
    expect(read.messages[4].author).toMatchObject({ name: "Maxi" })
    const times = read.messages.map(message => message.at)
    expect([...times].sort()).toEqual(times)
  })

  it.each(["deleted", "metadata.deleted"] as const)("honors provider %s markers before exporting retained transcripts", async (marker) => {
    const chat = await fixture({ cache: false, state: "cloudflare" })
    await chat.say(1, "deleted question")
    const original = chat.adapter.messages[0]!
    const tombstone = Object.assign(new Message({
      ...original,
      metadata: { ...original.metadata },
      text: "",
    }), marker === "deleted" ? { deleted: true } : { metadata: { ...original.metadata, deleted: true } })
    chat.adapter.fetchMessages.mockResolvedValue({ messages: [...chat.adapter.messages, tombstone] })

    const read = await conversation()
    expect(lines(read.messages)).toEqual(["assistant: reply 1"])
    const exported = await operation("conversations.export")({ agent: "support", channel: "telegram", thread: "telegram:456", format: "json" })
    const archive = parseArchive(exported.text)
    expect(lines(archive.messages)).toEqual(["assistant: reply 1"])
  })

  it.each([undefined, "edit", "failed-edit"] as const)("retains restart notices after provider history expires (%s)", async (delivery) => {
    const chat = await fixture({ cache: false, window: 0, identity: ({ author }) => `account:${author.userId}` })
    await chat.say(1, "hello")
    await chat.recover(delivery)
    const result = await conversation()
    expect(result.messages.filter(message => message.text.includes("The server restarted twice"))).toHaveLength(1)
    expect(result.messages.filter(message => message.text === "hello")).toHaveLength(1)
    const exported = await operation("conversations.export")({ agent: "support", channel: "telegram", thread: "telegram:456", format: "json" })
    expect(exported.text).toContain("The server restarted twice")
  })

  it.each([undefined, "edit", "failed-edit"] as const)("does not repeat a restart notice after retry dispatch fails (%s)", async (delivery) => {
    const chat = await fixture({ cache: false, window: 0, identity: ({ author }) => `account:${author.userId}`, secretToken: false })
    await chat.say(1, "hello")
    await chat.recover(delivery, true)
    const notice = "The server restarted while I was working on this. I'll retry it automatically."
    const posts = chat.adapter.postMessage.mock.calls.filter(([, text]) => String(text).includes(notice))
    const edits = chat.adapter.editMessage.mock.calls.filter(([, , text]) => String(text).includes(notice))
    expect(posts).toHaveLength(delivery === "edit" ? 0 : 1)
    expect(edits).toHaveLength(delivery ? 1 : 0)
    const result = await conversation()
    expect(result.messages.filter(message => message.text.includes(notice))).toHaveLength(1)
    expect(result.messages.some(message => message.text === "reply 2")).toBe(true)
    const exported = await operation("conversations.export")({ agent: "support", channel: "telegram", thread: "telegram:456", format: "json" })
    expect(parseArchive(exported.text).messages.filter(message => message.text.includes(notice))).toHaveLength(1)
  })

  it.each(["account:456", null])("preserves the saved identity when the resolver changes (%s)", async (originalKey) => {
    let identity = originalKey
    const chat = await fixture({ cache: false, window: 0, identity: () => identity })
    await chat.say(1, "hello")
    identity = "account:other"
    await chat.recover()
    expect(await chat.state.getList("chat:support:transcripts:user:account:other")).toEqual([])
    const retained = (await conversation()).messages.some(message => message.text.includes("The server restarted twice"))
    expect(retained).toBe(originalKey !== null)
    expect(chat.adapter.postMessage.mock.calls.some(([, text]) => String(text).includes("The server restarted twice"))).toBe(true)
  })

  it("keeps no transcripts when the Channel turns them off, or when the State is not durable", async () => {
    for (const options of [{ cache: false, transcripts: false as const, window: 0 }, { cache: false, state: "memory" as const, window: 0 }]) {
      const chat = await fixture(options)
      await chat.say(1, "question")
      const read = await conversation()
      expect(read.retention).toMatchObject({ durable: false, transcripts: false, warning: expect.stringContaining("Transcripts are not durable") })
      expect(read.messages).toEqual([])
    }
  })

  it("reads transcripts through a Durable Object State", async () => {
    const chat = await fixture({ cache: false, state: "cloudflare", window: 1 })
    await chat.say(1, "first question")
    await chat.say(3, "second question")
    await expect(operation("channels.list")({})).resolves.toMatchObject({ channels: [{ retention: { durable: true, mode: "durable-transcripts" } }] })
    const read = await conversation()
    expect(lines(read.messages)).toEqual(["user: first question", "assistant: reply 1", "user: second question", "assistant: reply 2"])
  })

  it("passes the conversation filter from page 1 for short and single-conversation journals", async () => {
    const chat = await fixture({ cache: false, content: true, transcripts: false, window: 0 })
    await chat.say(1, "first")
    await chat.say(2, "second")
    const store = chat.invocationStore
    const list = store.list.bind(store)
    const calls = vi.spyOn(store, "list")
    const expected = ["user: first", "assistant: reply 1", "user: second", "assistant: reply 2"]
    expect(lines((await conversation()).messages)).toEqual(expected)
    expect(calls).toHaveBeenCalledTimes(1)
    expect(calls.mock.calls[0]?.[0]?.conversation).toEqual({ origin: "telegram", threadId: "telegram:456" })
    calls.mockClear().mockImplementation(options => list({ ...options, limit: 1 }))
    expect(lines((await conversation()).messages)).toEqual(expected)
    expect(calls).toHaveBeenCalledTimes(2)
    expect(calls.mock.calls.every(([options]) => options?.conversation?.threadId === "telegram:456")).toBe(true)
  })

  it("checks each journal page even when a custom store ignores the conversation filter", async () => {
    const chat = await fixture({ cache: false, content: true, transcripts: false, window: 0 })
    await chat.say(1, "question")
    const store = chat.invocationStore
    const timestamp = new Date().toISOString()
    await store.create({
      id: "other", agentName: "support", origin: "telegram", threadId: "telegram:other",
      status: "completed", traceId: "other", createdAt: timestamp, updatedAt: timestamp, observations: [],
    })
    const list = store.list.bind(store)
    const calls = vi.spyOn(store, "list").mockImplementation(options => list({ agentName: options?.agentName, cursor: options?.cursor, limit: 1 }))
    const get = vi.spyOn(store, "get")
    expect(lines((await conversation()).messages)).toEqual(["user: question", "assistant: reply 1"])
    expect(calls).toHaveBeenCalledWith(expect.objectContaining({ conversation: { origin: "telegram", threadId: "telegram:456" } }))
    expect(calls.mock.calls.length).toBeGreaterThan(1)
    expect(get.mock.calls.map(([id]) => id)).not.toContain("other")
  })

  it("keeps an answer that only an Invocation remembers", async () => {
    const chat = await fixture({ cache: false, content: true, transcripts: false, window: 0 })
    await chat.say(1, "question")
    const read = await conversation()
    expect(read.messages.map(message => `${message.role}/${message.source}: ${message.text}`)).toEqual([
      "user/invocation: question",
      "assistant/invocation: reply 1",
    ])
    expect(read.messages[0].invocationId).toBe(read.messages[1].invocationId)
    const again = await fixture({ content: true })
    await again.say(1, "question")
    const full = await conversation()
    expect(full.messages.map(message => message.source)).toEqual(["provider", "provider"])
  })

  it("retains delivered journal replies when the Invocation later fails", async () => {
    const chat = await fixture({ cache: false, content: true, transcripts: false, window: 0 })
    const timestamp = new Date().toISOString()
    await chat.invocationStore.create({
      id: "failed-with-replies", agentName: "support", origin: "telegram", threadId: "telegram:456",
      status: "failed", traceId: "failed-with-replies", createdAt: timestamp, updatedAt: timestamp,
      observations: [
        { name: "agent.invocation.start", type: "run", sequence: 1, timestamp, attributes: { "input.messages": [{ role: "user", parts: [{ type: "text", text: "question" }] }] } },
        { name: "agent.channel.delivery.effect", type: "lifecycle", sequence: 2, timestamp, attributes: { "channel.effect.kind": "reply", "channel.effect.channel": "telegram", "channel.effect.supported": true, "channel.effect.content": "delivered reply" } },
        { name: "agent.channel.delivery.effect", type: "lifecycle", sequence: 3, timestamp, attributes: { "channel.effect.kind": "reply", "channel.effect.channel": "private-channel", "channel.effect.content": "private elsewhere" } },
        { name: "agent.invocation.finish", type: "run", sequence: 4, timestamp, attributes: { "result.text": "undelivered final text" } },
      ],
    })
    expect(lines((await conversation()).messages)).toEqual(["user: question", "assistant: delivered reply"])
    const exported = await operation("conversations.export")({ agent: "support", channel: "telegram", thread: "telegram:456", format: "json" })
    expect(parseArchive(exported.text).messages.map(message => message.text)).toEqual(["question", "delivered reply"])
  })

  it.each(["failed", "completed"] as const)("excludes unrelated and undelivered effects from a %s Invocation", async (status) => {
    const chat = await fixture({ cache: false, content: true, transcripts: false, window: 0 })
    const timestamp = new Date().toISOString()
    const effects = [
      { "channel.effect.channel": "another-channel", "channel.effect.supported": true, "channel.effect.content": "private elsewhere" },
      { "channel.effect.channel": "telegram", "channel.effect.content": "private same-name destination" },
      { "channel.effect.content": "unknown destination" },
      { "channel.effect.channel": "telegram", "channel.effect.supported": true, "channel.effect.skipped": "dry-run", "channel.effect.content": "dry-run text" },
      { "channel.effect.channel": "telegram", "channel.effect.supported": true, "error.message": "send failed", "channel.effect.content": "failed send" },
    ]
    await chat.invocationStore.create({
      id: "unrelated-replies", agentName: "support", origin: "telegram", threadId: "telegram:456",
      status, traceId: "unrelated-replies", createdAt: timestamp, updatedAt: timestamp,
      observations: [
        { name: "agent.invocation.start", type: "run", sequence: 1, timestamp, attributes: { "input.messages": [{ role: "user", parts: [{ type: "text", text: "question" }] }] } },
        ...effects.map((attributes, index) => ({ name: "agent.channel.delivery.effect", type: "lifecycle" as const, sequence: index + 2, timestamp, attributes: { "channel.effect.kind": "reply", ...attributes } })),
        { name: "agent.invocation.finish", type: "run", sequence: 7, timestamp, attributes: { "result.text": "undelivered final text" } },
      ],
    })
    expect(lines((await conversation()).messages)).toEqual(["user: question"])
    const exported = await operation("conversations.export")({ agent: "support", channel: "telegram", thread: "telegram:456", format: "json" })
    expect(parseArchive(exported.text).messages.map(message => message.text)).toEqual(["question"])
  })

  it("pages a conversation with a cursor that survives new messages", async () => {
    const chat = await fixture()
    for (let id = 1; id <= 5; id += 2) await chat.say(id, `question ${id}`)
    const first = await operation("channels.conversation")({ agent: "support", channel: "telegram", limit: 4, thread: "telegram:456" })
    expect(first.messages).toHaveLength(4)
    expect(first.messageCount).toBe(6)
    await chat.say(7, "question 7")
    const second = await operation("channels.conversation")({ agent: "support", channel: "telegram", cursor: first.nextCursor, limit: 10, thread: "telegram:456" })
    expect(lines(second.messages)).toEqual(["user: question 5", "assistant: reply 3", "user: question 7", "assistant: reply 4"])
    expect(second.nextCursor).toBeUndefined()
    await expect(operation("channels.conversation")({ agent: "support", channel: "telegram", cursor: "nope", thread: "telegram:456" })).rejects.toMatchObject({ code: "AGENT_CHANNELS_CURSOR_INVALID" })
  })

  it("keeps equal-time messages after the cursor message leaves the provider window", async () => {
    const chat = await fixture({ cache: false, transcripts: false })
    await chat.say(1, "first question")
    await chat.say(3, "second question")
    const time = chat.adapter.messages[0].metadata.dateSent
    for (const message of chat.adapter.messages) message.metadata.dateSent = time
    const first = await operation("channels.conversation")({ agent: "support", channel: "telegram", limit: 1, thread: "telegram:456" })
    expect(first.messages.map(message => message.id)).toEqual(["1"])
    chat.adapter.messages.splice(0, 1)
    const second = await operation("channels.conversation")({ agent: "support", channel: "telegram", cursor: first.nextCursor, thread: "telegram:456" })
    expect(second.messages.map(message => message.id)).toEqual(["3", "sent-1", "sent-2"])
  })

  it("fails with a coded error for an unknown Agent or Channel", async () => {
    await fixture()
    await expect(conversation("t", {})).rejects.toMatchObject({ code: "AGENT_CHANNELS_THREAD_UNKNOWN" })
    await expect(operation("channels.conversation")({ agent: "ghost", channel: "telegram", thread: "t" })).rejects.toMatchObject({ code: "AGENT_CHANNELS_NOT_FOUND", status: 404 })
    await expect(operation("channels.conversation")({ agent: "support", channel: "ghost", thread: "t" })).rejects.toMatchObject({ code: "AGENT_CHANNELS_NOT_FOUND", status: 404 })
  })
})

describe("conversation privacy", () => {
  it("lists a retained participant's thread even when only another participant started an Invocation", async () => {
    const chat = await fixture({ cache: false, window: 0 })
    const group = { id: -100, type: "supergroup" } as const
    await chat.say(1, "invoker message", { chat: group, from: { id: 456, username: "first" } }, group.id)
    await chat.state.appendToList("chat:support:transcripts:user:telegram:789", { id: "skipped", platformMessageId: "skipped", role: "user", text: "skipped message", threadId: "telegram:-100", timestamp: Date.now(), userKey: "telegram:789" })
    await chat.state.appendToList("chat:support:telegram:transcripts:thread:telegram:-100", "telegram:789")
    const participant = { actor: { id: "telegram:789" }, conversations: "participant", user: null } as const
    await expect(conversation("telegram:-100", participant, "agent")).resolves.toMatchObject({ messageCount: 3 })
    const own = await operation("channels.threads", participant, "agent")({ agent: "support", channel: "telegram" })
    expect(own.threads.map(thread => thread.thread)).toEqual(["telegram:-100"])
    await chat.adapter.deleteHistory("telegram:789")
    expect((await operation("channels.threads", participant, "agent")({ agent: "support", channel: "telegram" })).threads).toEqual([])
  })

  it("retains parallel replies with the participant that triggered them", async () => {
    let markStarted!: () => void
    let release!: () => void
    const started = new Promise<void>((resolve) => { markStarted = resolve })
    const released = new Promise<void>((resolve) => { release = resolve })
    let turn = 0
    const chat = await fixture({ cache: false, concurrency: "parallel", journalFails: true, window: 0, run: async () => {
      const current = ++turn
      if (current === 1) {
        markStarted()
        await released
      }
      return { text: `reply ${current}` }
    } })
    const group = { id: -100, type: "supergroup" } as const
    const first = chat.say(1, "first participant", { chat: group, from: { id: 456, username: "first" } }, group.id)
    try {
      await started
      await chat.adapter.handleWebhook(new Request(webhookUrl, {
        method: "POST",
        body: JSON.stringify({ message: { chat: group, date: Math.floor(Date.now() / 1000), from: { id: 789, username: "second" }, message_id: 3, text: "second participant" } }),
      }))
      expect(turn).toBe(2)
    }
    finally {
      release()
      await first
    }
    await chat.adapter.deleteHistory("telegram:789")
    await chat.history("telegram:-100")
    const read = await conversation("telegram:-100")
    expect(lines(read.messages)).toEqual(["user: first participant", "assistant: reply 1"])
    const exported = await operation("conversations.export")({ agent: "support", channel: "telegram", thread: "telegram:-100", format: "json" })
    expect(parseArchive(exported.text).messages.map(message => message.text)).toEqual(["first participant", "reply 1"])
  })

  it("links concurrent webhook replies to their own Invocations without duplicating them in exports", async () => {
    let markStarted!: () => void
    let release!: () => void
    const started = new Promise<void>((resolve) => { markStarted = resolve })
    const released = new Promise<void>((resolve) => { release = resolve })
    let turn = 0
    const chat = await fixture({ cache: false, concurrency: "parallel", content: true, state: "cloudflare", run: async () => {
      const current = ++turn
      if (current === 1) {
        markStarted()
        await released
      }
      return { text: `reply ${current}` }
    } })
    const group = { id: -100, type: "supergroup" } as const
    const first = chat.say(1, "first participant", { chat: group, from: { id: 456, username: "first" } }, group.id)
    try {
      await started
      await chat.say(2, "second participant", { chat: group, from: { id: 789, username: "second" } }, group.id)
    }
    finally {
      release()
      await first
    }
    const read = await conversation("telegram:-100")
    expect(read.messages).toHaveLength(4)
    const firstInvocation = read.messages.find(message => message.text === "first participant")?.invocationId
    const secondInvocation = read.messages.find(message => message.text === "second participant")?.invocationId
    expect(firstInvocation).toBeDefined()
    expect(secondInvocation).toBeDefined()
    expect(firstInvocation).not.toBe(secondInvocation)
    expect(read.messages.find(message => message.text === "reply 1")?.invocationId).toBe(firstInvocation)
    expect(read.messages.find(message => message.text === "reply 2")?.invocationId).toBe(secondInvocation)
    const exported = await operation("conversations.export")({ agent: "support", channel: "telegram", thread: "telegram:-100", format: "json" })
    expect(parseArchive(exported.text).messages.map(message => [message.text, message.invocationId]))
      .toEqual(read.messages.map(message => [message.text, message.invocationId]))
  })

  it.each(["access", "filter"] as const)("refuses a group whose only message was rejected by %s before asking the provider", async (rejection) => {
    const chat = await fixture({ rejection })
    await chat.say(1, "rejected message", { chat: { id: -100, type: "supergroup" } }, -100)
    const index = await chat.state.getList("chat:support:telegram:transcripts:thread:telegram:-100")
    expect(index).not.toHaveLength(0)
    chat.adapter.fetchMessages.mockClear()
    await expect(conversation("telegram:-100")).rejects.toMatchObject({ code: "AGENT_CHANNELS_THREAD_UNKNOWN", status: 404 })
    await expect(operation("conversations.export")({ agent: "support", channel: "telegram", format: "json", thread: "telegram:-100" })).rejects.toMatchObject({ code: "AGENT_CHANNELS_THREAD_UNKNOWN" })
    expect(chat.adapter.fetchMessages).not.toHaveBeenCalled()
  })

  it("refuses a thread that the Channel does not know, before it asks the provider", async () => {
    const chat = await fixture()
    await chat.say(1, "hello")
    chat.adapter.fetchMessages.mockClear()
    await expect(conversation("telegram:999")).rejects.toMatchObject({ code: "AGENT_CHANNELS_THREAD_UNKNOWN", status: 404 })
    await expect(operation("conversations.export")({ agent: "support", channel: "telegram", format: "json", thread: "telegram:999" })).rejects.toMatchObject({ code: "AGENT_CHANNELS_THREAD_UNKNOWN" })
    expect(chat.adapter.fetchMessages).not.toHaveBeenCalled()
    await expect(conversation("telegram:456")).resolves.toMatchObject({ messageCount: 2 })
  })

  it("lets an Agent read conversations only when its capability allows it", async () => {
    const chat = await fixture()
    await chat.say(1, "hello")
    const actor = { id: "telegram:456", kind: "chat" }
    const agentSurface = (overrides: Partial<OperationApp> = {}): Partial<OperationApp> => ({ actor, user: null, ...overrides })
    await expect(conversation("telegram:456", agentSurface(), "agent")).rejects.toMatchObject({ code: "AGENT_CHANNELS_FORBIDDEN", status: 403 })
    await expect(operation("channels.threads", agentSurface(), "agent")({ agent: "support", channel: "telegram" })).rejects.toMatchObject({ code: "AGENT_CHANNELS_FORBIDDEN" })
    await expect(operation("conversations.export", agentSurface(), "agent")({ agent: "support", channel: "telegram", thread: "telegram:456" })).rejects.toMatchObject({ code: "AGENT_CHANNELS_FORBIDDEN" })
    await expect(conversation("telegram:456", agentSurface({ conversations: "participant" }), "agent")).resolves.toMatchObject({ messageCount: 2 })
    await expect(conversation("telegram:456", agentSurface({ actor: { id: "agent-1", meta: { authUserId: "456" } }, conversations: "participant" }), "agent")).resolves.toMatchObject({ messageCount: 2 })
    await chat.say(3, "other", {}, 789)
    await expect(conversation("telegram:789", agentSurface({ conversations: "participant" }), "agent")).rejects.toMatchObject({ code: "AGENT_CHANNELS_FORBIDDEN", message: expect.stringContaining("not a participant") })
    await expect(conversation("telegram:456", { conversations: "participant", user: null }, "agent")).rejects.toMatchObject({ code: "AGENT_CHANNELS_FORBIDDEN", message: expect.stringContaining("no identity") })
    const own = await operation("channels.threads", agentSurface({ conversations: "participant" }), "agent")({ agent: "support", channel: "telegram" })
    expect(own.threads.map(thread => thread.thread)).toEqual(["telegram:456"])
    const everything = await operation("channels.threads", agentSurface({ conversations: "all" }), "agent")({ agent: "support", channel: "telegram" })
    expect(everything.threads).toHaveLength(2)
    await expect(conversation("telegram:789", agentSurface({ conversations: "all" }), "agent")).resolves.toMatchObject({ messageCount: 2 })
  })

  it("preserves custom transcript identity namespaces in participant authorization", async () => {
    const chat = await fixture({ cache: false, identity: () => "account:verified", window: 2 })
    await chat.say(1, "private question")
    await chat.say(3, "another private question")
    const participant = { conversations: "participant", user: null } as const
    await expect(conversation("telegram:456", { ...participant, actor: { id: "verified" } }, "agent")).rejects.toMatchObject({ code: "AGENT_CHANNELS_FORBIDDEN", status: 403 })
    await expect(conversation("telegram:456", { ...participant, user: { id: "verified" } }, "agent")).rejects.toMatchObject({ code: "AGENT_CHANNELS_FORBIDDEN", status: 403 })
    await expect(conversation("telegram:456", { ...participant, actor: { id: "account:verified" } }, "agent")).resolves.toMatchObject({ messageCount: 4 })
  })

  it.each(["deleted", "expired"] as const)("denies indexed participants whose transcripts were %s", async (removed) => {
    const chat = await fixture({ cache: false, journalFails: true, transcripts: removed === "expired" ? { retention: 60_000 } : { maxPerUser: 100 }, window: 2 })
    const group = { id: -100, type: "supergroup" } as const
    await chat.say(1, "former participant", { chat: group, from: { id: 456, username: "first" } }, group.id)
    if (removed === "deleted") expect((await chat.adapter.deleteHistory("telegram:456")).deleted).toBeGreaterThan(0)
    await chat.say(3, "current participant", { chat: group, from: { id: 789, username: "second" } }, group.id)
    await chat.history("telegram:-100")
    const participant = { conversations: "participant", user: null } as const
    await expect(conversation("telegram:-100", { ...participant, actor: { id: "telegram:456" } }, "agent")).rejects.toMatchObject({ code: "AGENT_CHANNELS_FORBIDDEN", status: 403 })
    await expect(conversation("telegram:-100", { ...participant, actor: { id: "telegram:789" } }, "agent")).resolves.toMatchObject({ messageCount: 2 })
  })

  it.each(["libsql", "cloudflare"] as const)("recovers all group participants from %s after provider history and the thread cache expire", async (state) => {
    const chat = await fixture({ journalFails: true, state, window: 1 })
    const group = { id: -100, type: "supergroup" } as const
    await chat.say(1, "first participant", { chat: group, from: { id: 456, username: "first" } }, group.id)
    await chat.say(3, "second participant", { chat: group, from: { id: 789, username: "second" } }, group.id)
    const expected = ["user: first participant", "assistant: reply 1", "user: second participant", "assistant: reply 2"]
    const partial = await conversation("telegram:-100")
    chat.adapter.fetchMessages.mockResolvedValue({ messages: [] })
    vi.setSystemTime(Date.now() + 8 * 86_400_000)
    if (state === "cloudflare") await chat.state.delete("chat:support:telegram:msg-history:telegram:-100")
    const recovered = await conversation("telegram:-100")
    expect(recovered.retention.mode).toBe("durable-transcripts")
    expect(lines(recovered.messages)).toEqual(expected)
    expect(recovered.messages.every(message => message.source === "transcript")).toBe(true)
    expect(lines(partial.messages)).toEqual(expected)
    await chat.history("telegram:-100")
    expect(lines((await conversation("telegram:-100")).messages)).toEqual(expected)
  })

  it("finds group participants who are absent from a partial provider window", async () => {
    const chat = await fixture({ cache: false, window: 2 })
    const group = { id: -100, type: "supergroup" } as const
    await chat.say(1, "old participant", { chat: group, from: { id: 456, username: "first" } }, group.id)
    await chat.say(3, "recent participant", { chat: group, from: { id: 789, username: "second" } }, group.id)
    expect(lines((await conversation("telegram:-100")).messages)).toEqual(["user: old participant", "assistant: reply 1", "user: recent participant", "assistant: reply 2"])
  })

  it("keeps default Telegram direct-message access with only durable transcripts", async () => {
    const chat = await fixture({ cache: false, journalFails: true, window: 0 })
    await chat.say(1, "hello")
    await chat.history("telegram:456")
    const participant = { conversations: "participant", user: null } as const
    await expect(conversation("telegram:456", { ...participant, actor: { id: "telegram:456" } }, "agent")).resolves.toMatchObject({ messageCount: 2 })
    await expect(conversation("telegram:456", { ...participant, actor: { id: "agent", meta: { authUserId: "456" } } }, "agent")).resolves.toMatchObject({ messageCount: 2 })
  })

  it("never gives an Agent the media of an export", async () => {
    const chat = await fixture()
    await chat.say(1, "photo", { photo: [{ file_id: "photo-1", file_name: "meal.jpg", file_size: 3 }] })
    const asAgent = operation("conversations.export", { actor: { id: "telegram:456" }, conversations: "participant", user: null }, "agent")
    const exported = await asAgent({ agent: "support", channel: "telegram", format: "json", media: true, thread: "telegram:456" })
    expect(exported.media).toEqual([])
    expect(parseArchive(exported.text).messages[0].attachments[0]).toMatchObject({ name: "meal.jpg", unavailable: true })
  })
})

describe("conversations.export", () => {
  it("exports Markdown with author and time headers, and attachment links", async () => {
    const chat = await fixture({ state: "memory" })
    await chat.say(1, "what is in this meal?", { photo: [{ file_id: "photo-1", file_name: "meal.jpg", file_size: 3 }] })
    const withMedia = await operation("conversations.export")({ agent: "support", channel: "telegram", format: "markdown", media: true, thread: "telegram:456" })
    expect(withMedia).toMatchObject({ filename: "telegram-456.md", format: "markdown", messageCount: 2, mimeType: "text/markdown" })
    expect(withMedia.text).toMatch(/^# Conversation telegram:456\n/)
    expect(withMedia.text).toContain("### Maxi · 2026-06-10 ")
    expect(withMedia.text).toContain("### Agent · ")
    expect(withMedia.text).toContain("what is in this meal?")
    expect(withMedia.text).toContain("- Attachment: [meal.jpg](media/0001-meal.jpg)")
    expect(withMedia.text).toContain("Warning: transcripts are not durable")
    expect(withMedia.media).toEqual([{ base64: photo.toString("base64"), mimeType: "image/jpeg", path: "media/0001-meal.jpg", size: 3 }])
    const withoutMedia = await operation("conversations.export")({ agent: "support", channel: "telegram", format: "markdown", thread: "telegram:456" })
    expect(withoutMedia.media).toEqual([])
    expect(withoutMedia.text).toContain("- Attachment: meal.jpg (not included)")
  })

  it("cannot be turned into other Markdown by a message, a name, or an attachment", async () => {
    const chat = await fixture({ state: "memory" })
    const text = "```\n# fake heading\n````\n[click](javascript:alert(1))\n<script>alert(1)</script>"
    await chat.say(1, text, { document: { file_name: "evil](https://evil.example).pdf", file_size: 3, mime_type: "application/pdf", url: "javascript:alert(1)" } })
    const exported = await operation("conversations.export")({ agent: "support", channel: "telegram", format: "markdown", thread: "telegram:456" })
    expect(exported.text).toContain(`\`\`\`\`\`text\n${text}\n\`\`\`\`\``)
    const outsideTheFence = exported.text.replace(`\`\`\`\`\`text\n${text}\n\`\`\`\`\``, "")
    expect(outsideTheFence.split("\n").filter(line => line.startsWith("#"))).toEqual(["# Conversation telegram:456", "### Maxi · 2026-06-10 12:01:00 UTC", "### Agent · 2026-06-10 12:01:01 UTC"])
    expect(exported.text).toContain("- Attachment: evil\\]\\(https://evil.example\\).pdf (not included)")
    expect(outsideTheFence).not.toContain("javascript:")
  })

  it("exports the JSON archive of schema version 1 with files in place of data", async () => {
    const chat = await fixture()
    await chat.say(1, "photo", { photo: [{ file_id: "photo-1", file_name: "meal.jpg", file_size: 3 }] })
    const exported = await operation("conversations.export")({ agent: "support", channel: "telegram", format: "json", media: true, thread: "telegram:456" })
    expect(exported).toMatchObject({ filename: "history.json", format: "json", mimeType: "application/json" })
    const archive = parseArchive(exported.text)
    expect(archive).toMatchObject({
      agent: "support",
      channel: "telegram",
      provider: "telegram",
      retention: { durable: true, maxMessages: 100, ttlMs: 604_800_000 },
      schemaVersion: 1,
      threadId: "telegram:456",
    })
    expect(archive.exportedAt).toEqual(expect.any(String))
    const first = archive.messages[0]
    expect(first).toMatchObject({ id: "1", role: "user", source: "provider", text: "photo", threadId: "telegram:456" })
    expect(first.attachments[0]).toMatchObject({ file: "media/0001-meal.jpg", name: "meal.jpg", type: "image" })
    expect(first.attachments[0]).not.toHaveProperty("data")
    expect(exported.media.map(file => file.path)).toEqual(["media/0001-meal.jpg"])
  })

  it("says so when the transcript limit cut the oldest messages", async () => {
    const chat = await fixture({ cache: false, state: "cloudflare", window: 0 })
    await chat.say(1, "hello")
    await chat.state.connect()
    for (let index = 0; index < 500; index++) {
      await chat.state.appendToList("chat:support:transcripts:user:telegram:456", { id: `old-${index}`, platformMessageId: `old-${index}`, role: "user", text: `old ${index}`, threadId: "telegram:456", timestamp: 1_700_000_000_000 + index, userKey: "telegram:456" })
    }
    const read = await conversation()
    expect(read.truncated).toBe(true)
    const json = await operation("conversations.export")({ agent: "support", channel: "telegram", format: "json", thread: "telegram:456" })
    expect(json.truncated).toBe(true)
    expect(parseArchive(json.text).truncated).toBe(true)
    const markdown = await operation("conversations.export")({ agent: "support", channel: "telegram", format: "markdown", thread: "telegram:456" })
    expect(markdown.text).toContain("Warning: the transcript was cut at its read limit")
  })

  it("serves the same archive from the signed channels history route, and never fails on the journal", async () => {
    const chat = await fixture({ journalFails: true, state: "memory" })
    await chat.say(1, "hello", { photo: [{ file_id: "photo-1", file_name: "meal.jpg", file_size: 3 }] })
    const response = await chat.history("telegram:456")
    expect(response.status).toBe(200)
    const signed = parseArchive(await response.text())
    expect(signed.messages[0].attachments[0]).toMatchObject({ data: photo.toString("base64"), name: "meal.jpg" })
    expect(signed).toMatchObject({ agent: "support", channel: "telegram", provider: "telegram", schemaVersion: 1, threadId: "telegram:456" })
    const other = await chat.history("telegram:123456")
    expect(other.status).toBe(200)
  })
})

describe("operation failures", () => {
  it("name their cause and their fix", async () => {
    const { agentDiagnostics } = await import("../src/agent-diagnostics.ts")
    const fail = (error: Error) => installChannelsConsoleHost({
      agents: { support: {} as never },
      handlers: { support: { channels: async () => [], conversation: async () => { throw error }, threads: async () => [] } as never },
      options: () => ({}),
    })
    fail(agentDiagnostics.AGENT_CHANNELS_EXPORT_TOO_LARGE({ archive: "history" }))
    await expect(conversation()).rejects.toMatchObject({ code: "AGENT_CHANNELS_EXPORT_TOO_LARGE", status: 413 })
    fail(agentDiagnostics.AGENT_CHANNELS_ADAPTER_MISSING())
    await expect(conversation()).rejects.toMatchObject({ code: "AGENT_CHANNELS_ADAPTER_MISSING", status: 500 })
    fail(agentDiagnostics.AGENT_CHANNELS_HOST_UNAVAILABLE({ detail: "down", read: "state" }))
    await expect(conversation()).rejects.toMatchObject({ code: "AGENT_CHANNELS_HOST_UNAVAILABLE", status: 503, fix: expect.stringContaining("VITEHUB_AGENT_STATE_URL") })
    fail(new Error("provider exploded"))
    await expect(conversation()).rejects.toMatchObject({ code: "AGENT_CHANNELS_PROVIDER_FAILED", status: 502 })
  })

  it("answers AGENT_CHANNELS_HOST_UNAVAILABLE, naming the State options, until the webhook routes have started", async () => {
    Reflect.deleteProperty(globalThis, Symbol.for("vitehub.agent.channels-console"))
    await expect(operation("channels.list")({})).rejects.toMatchObject({ code: "AGENT_CHANNELS_HOST_UNAVAILABLE", fix: expect.stringContaining("Durable Object") })
  })
})

describe("Channel addresses", () => {
  const info = (id: string, provider: string) => ({ conversations: false, id, origin: provider, provider, retention: { durable: false, maxMessages: 100, transcripts: false, ttlMs: 1 }, simulated: false })
  const handler = (channels: ReturnType<typeof info>[]) => ({
    channelIds: async () => channels.map(channel => channel.id),
    channelStatus: async () => undefined,
    channels: async () => channels,
    deliveries: async (_request: Request, _webhook: undefined, options: { channelId?: string }) => [{ events: [], id: `${options.channelId}-1`, receivedAt: "2026-06-10T12:00:00.000Z", sourceId: "1", status: "completed" }],
  })
  function install(extra: Record<string, unknown> = {}) {
    const support = defineAgent({ channels: { portal: webChat(), slack: telegram({ webhooks: { secret: false } }) }, driver: { run: () => "reply" }, name: "support", runtime: false })
    const chat = createChannelChatRouteHandler(support)
    const options = (name: string) => ({ agentIdentity: { name } })
    installChannelsConsoleHost({
      agents: { support, ...extra },
      handlers: { "channel-builds": handler([info("builds", "webhook")]), "support": handler([info("slack", "telegram")]), ...Object.fromEntries(Object.keys(extra).map(name => [name, handler([info("slack", "telegram")])])) } as never,
      chatHandlers: { support: chat },
      options,
      outbound: { alerts: async () => ({ default: { adapter: { kind: "log" } } }), portal: async () => ({ default: { adapter: { kind: "web-chat" } } }) },
    })
    return { chat, options }
  }

  it("lists every Channel, with no Agent for one that runs without an Agent", async () => {
    install()
    const listed = await operation("channels.list")({})
    expect(listed.channels.map(entry => [entry.agent ?? "-", entry.channel, entry.provider, entry.retention?.mode ?? "-"])).toEqual([
      ["-", "builds", "webhook", "provider-window"],
      ["support", "slack", "telegram", "provider-window"],
      ["support", "portal", "web-chat", "-"],
      ["-", "alerts", "log", "-"],
      ["-", "portal", "web-chat", "-"],
    ])
    expect(agentChannelOperations[0].cli).toMatchObject({ format: expect.any(Function) })
    const format = (agentChannelOperations[0].cli as { format: (value: typeof listed) => string }).format
    expect(format(listed)).not.toContain("channel-builds")
  })

  it("finds the Agent of a Channel when the input leaves it out", async () => {
    install()
    await expect(operation("channels.deliveries")({ channel: "builds" })).resolves.toEqual({ channel: "builds", deliveries: [expect.objectContaining({ id: "builds-1" })] })
    await expect(operation("channels.deliveries")({ agent: "support", channel: "slack" })).resolves.toMatchObject({ agent: "support" })
    await expect(operation("channels.status")({ channel: "builds" })).rejects.toMatchObject({ code: "AGENT_CHANNELS_NO_STATUS" })
    await expect(operation("channels.threads")({ channel: "builds" })).rejects.toMatchObject({ code: "AGENT_CHANNELS_NO_CONVERSATIONS" })
    await expect(operation("channels.deliveries")({ channel: "alerts" })).rejects.toMatchObject({ code: "AGENT_CHANNELS_NOT_FOUND", message: expect.stringContaining("only sends messages"), status: 404 })
    await expect(operation("channels.deliveries")({ channel: "ghost" })).rejects.toMatchObject({ code: "AGENT_CHANNELS_NOT_FOUND", status: 404 })
    await expect(operation("channels.deliveries")({ agent: "channel-builds", channel: "builds" })).rejects.toMatchObject({ code: "AGENT_CHANNELS_NOT_FOUND", status: 404 })
  })

  it("reads the deliveries that the Web Chat route recorded", async () => {
    const { chat, options } = install()
    const response = await chat(new Request("https://example.com/_vitehub/agents/support/chat", {
      body: JSON.stringify({ id: "portal-thread", messages: [{ id: "portal-message", parts: [{ text: "hello", type: "text" }], role: "user" }] }),
      headers: { "content-type": "application/json" },
      method: "POST",
    }), options("support"))
    const body = await response.text()
    expect(response.status, body).toBe(200)
    await expect(operation("channels.deliveries")({ channel: "portal" })).resolves.toMatchObject({
      agent: "support", channel: "portal", deliveries: [{ status: "completed" }],
    })
  })

  it("keeps a standalone webhook reachable next to an inline Channel with the same name", async () => {
    install({ sales: defineAgent({ channels: { builds: telegram() }, driver: { run: () => "unused" }, runtime: false }) })
    await expect(operation("channels.deliveries")({ channel: "builds" })).resolves.not.toHaveProperty("agent")
    await expect(operation("channels.deliveries")({ agent: "sales", channel: "builds" })).resolves.toMatchObject({ agent: "sales" })
  })

  it("does not read retention for unrelated Channels during name lookup", async () => {
    const support = defineAgent({ channels: { telegram: telegram() }, driver: { run: () => "unused" }, runtime: false })
    const sales = defineAgent({ channels: { inbox: telegram() }, driver: { run: () => "unused" }, runtime: false })
    const readUnrelated = vi.fn(() => { throw new Error("Sales State is unavailable") })
    installChannelsConsoleHost({
      agents: { sales, support },
      handlers: { sales: Object.assign(createChannelWebhookRouteHandler(sales), { channels: readUnrelated }), support: createChannelWebhookRouteHandler(support) },
      options: name => ({ agentIdentity: { name } }),
    })
    await expect(operation("channels.deliveries")({ channel: "telegram" })).resolves.toMatchObject({ agent: "support" })
    expect(readUnrelated).not.toHaveBeenCalled()
  })

  it("asks for the Agent when more than one Agent hosts the Channel", async () => {
    install({ sales: defineAgent({ channels: { slack: telegram() }, driver: { run: () => "unused" }, name: "sales", runtime: false }) })
    await expect(operation("channels.deliveries")({ channel: "slack" })).rejects.toMatchObject({ code: "AGENT_CHANNELS_AGENT_REQUIRED", fix: expect.stringContaining("<agent> <channel>"), status: 400 })
    await expect(operation("channels.deliveries")({ agent: "sales", channel: "slack" })).resolves.toMatchObject({ agent: "sales" })
  })

  it("sorts, cursor-filters, bounds concurrency, and stops early for participant channels.threads", async () => {
    const baseTime = Date.parse("2026-12-01T00:00:00.000Z")
    const unsortedThreads = Array.from({ length: 60 }, (_, index) => ({
      invokerIds: index === 59 ? ["user:alice"] : ["user:other"],
      invocationCount: 1,
      labels: ["User"],
      lastActivity: new Date(baseTime + index * 60_000).toISOString(),
      thread: `telegram:${String(index).padStart(3, "0")}`,
    })).sort(() => 0.5 - Math.random())

    let inFlight = 0
    let maxInFlight = 0
    const checked: string[] = []
    let failThreadId: string | undefined
    const handler = {
      channelIds: async () => ["telegram"],
      channels: async () => [{
        conversations: true,
        id: "telegram",
        origin: "telegram",
        provider: "telegram",
        retention: { durable: true, maxMessages: 100, transcripts: true, ttlMs: 604_800_000 },
        simulated: false,
      }],
      threads: async () => unsortedThreads,
      conversation: async (_req: Request, input: { threadId: string }) => {
        checked.push(input.threadId)
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise(resolve => setTimeout(resolve, 2))
        try {
          if (input.threadId === failThreadId) throw new Error(`provider error for ${input.threadId}`)
          const num = Number(input.threadId.split(":")[1])
          return {
            agent: "support",
            channel: "telegram",
            messages: [],
            participants: num % 2 === 0 ? ["user:alice", "user:other"] : ["user:other"],
            provider: "telegram",
            retention: { durable: true, maxMessages: 100, transcripts: true, ttlMs: 604_800_000 },
            simulated: false,
            threadId: input.threadId,
            truncated: false,
          }
        }
        finally {
          inFlight -= 1
        }
      },
    }
    installChannelsConsoleHost({
      agents: { support: defineAgent({ driver: { run: () => "unused" }, name: "support", runtime: false }) },
      handlers: { support: handler as never },
      options: () => ({}),
    })
    const participant = { actor: { id: "user:alice" }, conversations: "participant" as const, user: null }

    const page1 = await operation("channels.threads", participant, "agent")({ agent: "support", channel: "telegram", limit: 5 })
    expect(page1.threads.map(entry => entry.thread)).toEqual([
      "telegram:059",
      "telegram:058",
      "telegram:056",
      "telegram:054",
      "telegram:052",
    ])
    expect(page1.nextCursor).toBeDefined()
    expect(checked).not.toContain("telegram:059")
    expect(checked.length).toBeLessThan(20)
    expect(maxInFlight).toBeLessThanOrEqual(8)

    checked.length = 0
    const page2 = await operation("channels.threads", participant, "agent")({ agent: "support", channel: "telegram", cursor: page1.nextCursor, limit: 5 })
    expect(page2.threads.map(entry => entry.thread)).toEqual([
      "telegram:050",
      "telegram:048",
      "telegram:046",
      "telegram:044",
      "telegram:042",
    ])
    expect(page2.nextCursor).toBeDefined()
    expect(checked.every(id => Number(id.split(":")[1]) < 52)).toBe(true)
    expect(checked.length).toBeLessThan(20)

    const pageFrom = (i: string) => operation("channels.threads", participant, "agent")({
      agent: "support",
      channel: "telegram",
      cursor: btoa(JSON.stringify({ i, t: baseTime + 60 * 60_000 })),
      limit: 5,
    })
    expect(await pageFrom("telegram:057")).toEqual(await pageFrom("telegram:missing"))

    failThreadId = "telegram:050"
    await expect(
      operation("channels.threads", participant, "agent")({ agent: "support", channel: "telegram", cursor: page1.nextCursor, limit: 5 }),
    ).rejects.toMatchObject({ code: "AGENT_CHANNELS_PROVIDER_FAILED", message: expect.stringContaining("telegram:050"), status: 502 })
  })
})
