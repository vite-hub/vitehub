import { vi } from "vitest"

import { installChannelKV } from "@vite-hub/channels/server/internal"
import { trackedHandler } from "../../../channels/test/conformance/spec.ts"

import type { ChannelConformanceHost } from "../../../channels/test/conformance/spec.ts"

export function installFakeKV(): void {
  const store = new Map<string, unknown>()
  installChannelKV({
    kv: {
      delete: async (key: string) => {
        store.delete(key)
        return [null, undefined]
      },
      get: async (key: string) => [null, store.get(key) ?? null],
      set: async (key: string, value: unknown) => {
        store.set(key, value)
        return [null, undefined]
      },
    },
  } as never)
}

export interface FakeChatThreads {
  encode: (thread: never) => string
  decode: (threadId: string) => unknown
}

export function fakeChat(threads: FakeChatThreads) {
  const state = { calls: 0, failing: false, missing: false, next: 100 }
  const enter = () => {
    state.calls++
    if (!state.failing) return
    state.failing = false
    throw new Error("The platform failed.")
  }
  const adapter = {
    addReaction: vi.fn(async (_threadId: string, _messageId: string, _emoji: string) => {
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
