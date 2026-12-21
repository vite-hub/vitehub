import { vi } from "vitest"

import { createChannel, defineChannel } from "../../src/index.ts"
import { installChannelKV, withChatSend } from "../../src/server/internal.ts"
import { createFakeKV } from "../support/runtime.ts"
import { defineChannelConformanceSuite, defineChannelInboundConformanceSuite, trackedHandler } from "./spec.ts"

import type { ChatConnector, TeamsChatMessage } from "../../src/adapters/chat.ts"
import type { ChannelCapabilities } from "../../src/capabilities.ts"
import type { ChannelConformanceHost } from "./spec.ts"

export function installFakeKV(): void {
  installChannelKV(createFakeKV().module as never)
}

export interface FakeChatThreads {
  encode: (thread: never) => string
  decode: (threadId: string) => unknown
}

const defaultThreads: FakeChatThreads = {
  decode: (threadId: string) => ({ threadId }),
  encode: ({ channel }: { channel: string }) => channel,
}

export function fakeChat(threads: FakeChatThreads = defaultThreads) {
  const state = { calls: 0, failing: false, missing: false, next: 100 }
  const enter = () => {
    state.calls++
    if (!state.failing) return
    state.failing = false
    throw new Error("The chat platform is unavailable.")
  }
  const adapter = {
    addReaction: vi.fn(async () => {
      enter()
    }),
    decodeThreadId: vi.fn(threads.decode),
    deleteMessage: vi.fn(async (_threadId: string, _messageId: string) => {
      enter()
      if (!state.missing) return
      state.missing = false
      throw Object.assign(new Error("The message is gone."), { code: "NOT_FOUND" })
    }),
    editMessage: vi.fn(async (threadId: string, messageId: string) => {
      enter()
      return { id: messageId, raw: {}, threadId }
    }),
    encodeThreadId: vi.fn(threads.encode),
    postChannelMessage: vi.fn(async (channelId: string) => {
      enter()
      return { id: String(state.next++), raw: {}, threadId: channelId }
    }),
    postMessage: vi.fn(async (threadId: string) => {
      enter()
      return { id: String(state.next++), raw: {}, threadId }
    }),
  }
  return {
    adapter,
    calls: () => state.calls,
    failure: { arm: () => { state.failing = true } },
    missing: { arm: () => { state.missing = true } },
  }
}

export function chatHostParts(fake: ReturnType<typeof fakeChat>): Pick<ChannelConformanceHost, "calls" | "failure" | "missing"> & { tracked: ReturnType<typeof trackedHandler> } {
  return { calls: fake.calls, failure: fake.failure, missing: fake.missing, tracked: trackedHandler() }
}

export function defineChatConformance(options: {
  capabilities: ChannelCapabilities
  connector: (adapter: ReturnType<typeof fakeChat>["adapter"]) => ChatConnector | ChatConnector<TeamsChatMessage>
  name: string
  recipient: string
  threads?: FakeChatThreads
}): void {
  installFakeKV()
  const fake = fakeChat(options.threads)
  const tracked = trackedHandler()
  const channel = createChannel(
    options.name,
    defineChannel({
      adapter: withChatSend({ kind: options.name }, options.capabilities, () => options.connector(fake.adapter) as ChatConnector<TeamsChatMessage>),
      on: { mention: tracked.handler },
    }),
  )
  defineChannelConformanceSuite({
    calls: fake.calls,
    capabilities: options.capabilities,
    channel,
    failure: fake.failure,
    missing: fake.missing,
    name: options.name,
    recipient: options.recipient,
  })
  defineChannelInboundConformanceSuite({
    channel,
    event: id => ({ data: { id }, id, name: "mention" }),
    failure: tracked.failure,
    handled: tracked.handled,
    invalid: { data: {}, id: "", name: "mention" },
    name: options.name,
  })
}
