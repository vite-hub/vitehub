import { inspectCapabilities } from "@vite-hub/runtime/capabilities"
import { afterEach, describe, expect, it, vi } from "vitest"

import * as capabilities from "../src/capabilities.ts"
import { bluesky, stripe, webhook } from "../src/adapters.ts"
import { createChannel, defineChannel, useChannel } from "../src/index.ts"
import { setChannelRuntimeRegistry } from "../src/runtime/state.ts"

function chatAdapter() {
  return {
    kind: "chat",
    send: vi.fn(async (_message: string, _options?: { recipient?: string }) => ({ id: "m-1", recipient: "general" })),
    update: vi.fn(async (id: string, _message: string, _options?: { recipient?: string }) => ({ id })),
    delete: vi.fn(async (_id: string, _options?: { recipient?: string }) => {}),
    react: vi.fn(async (_id: string, _emoji: string, _options?: { recipient?: string }) => {}),
  }
}

declare global {
  interface ViteHubChannelDefinitionModules {
    chat: { default: { adapter: ReturnType<typeof chatAdapter> } }
  }
}

afterEach(() => setChannelRuntimeRegistry(undefined))

describe("capabilities", () => {
  it("gives a reason for each false flag of each adapter", () => {
    for (const [name, value] of Object.entries(capabilities)) {
      const report = inspectCapabilities(value)
      expect(report, name).toBeDefined()
      for (const [flag, enabled] of Object.entries(report?.flags ?? {})) {
        if (enabled === false) expect(report?.reasons[flag], `${name}.${flag}`).toMatch(/\S/)
      }
    }
  })

  it("reads the capabilities of the built-in adapters", () => {
    expect(createChannel("hooks", { adapter: webhook({ secret: false }) }).capabilities).toBe(capabilities.webhookCapabilities)
    expect(createChannel("payments", { adapter: stripe() }).capabilities).toBe(capabilities.stripeCapabilities)
    expect(createChannel("social", { adapter: bluesky({ connection: "bluesky" }) }).capabilities).toBe(capabilities.blueskyCapabilities)
  })

  it("infers the flags of a custom adapter from its methods", () => {
    const channel = createChannel("custom", { adapter: { kind: "custom", send: async () => ({}), delete: async () => {} } })
    expect({ ...channel.capabilities }).toEqual({ send: true, pull: false, firehose: false, thread: true, update: false, delete: true, react: false })
    expect(inspectCapabilities(channel.capabilities)).toMatchObject({ driver: "custom", reasons: { update: 'The "custom" adapter has no `update()`.' } })
  })

  it("returns CHANNEL_OPERATION_UNSUPPORTED for a thread on an adapter without threads", async () => {
    const send = vi.fn(async (_message: string, _options: { thread?: { key: string } }) => ({}))
    const channel = createChannel("dm", { adapter: { kind: "discord", channelCapabilities: capabilities.discordCapabilities, send } })
    const [error] = await channel.send("Hi", { thread: { key: "build" } })
    expect(error).toMatchObject({ code: "CHANNEL_OPERATION_UNSUPPORTED", data: { driver: "discord", operation: "thread" } })
    expect(send).not.toHaveBeenCalled()
  })

  it("resolves the adapter flags before the first send", async () => {
    const adapter = chatAdapter()
    const load = vi.fn(async () => defineChannel({ adapter }))
    setChannelRuntimeRegistry({ chat: load })
    const channel = useChannel("chat")
    expect(channel.capabilitiesLoaded).toBe(false)
    expect(channel.capabilities.send).toBe(false)
    expect(load).not.toHaveBeenCalled()
    const [error, flags] = await channel.loadCapabilities()
    if (error) throw error
    expect(channel.capabilitiesLoaded).toBe(true)
    expect(channel.capabilities).toBe(flags)
    expect(flags).toMatchObject({ send: true, pull: false })
    expect(adapter.send).not.toHaveBeenCalled()
    if (flags.send) await channel.send("Hi")
    expect(adapter.send).toHaveBeenCalledOnce()
    expect(load).toHaveBeenCalledOnce()

    const missing = useChannel("missing" as "chat")
    expect((await missing.loadCapabilities())[0]).toMatchObject({ code: "CHANNEL_DEFINITION_FAILED" })
    expect(missing.capabilitiesLoaded).toBe(false)
  })
})

describe("message(id)", () => {
  it("keeps the recipient when it replays a custom adapter's receipt", async () => {
    const send = vi.fn(async (_message: string) => ({ id: "m-2", recipient: "general" }))
    const remove = vi.fn(async (_id: string, _options: { recipient: string }) => {})
    const channel = createChannel("replay-address", { adapter: { kind: "chat", send, delete: remove } })
    const options = { idempotencyKey: "one" }
    const [firstError, first] = await channel.send("Hi", options)
    if (firstError) throw firstError
    const [replayError, replay] = await channel.send("Hi", options)
    if (replayError) throw replayError
    expect(replay).toEqual(first)
    expect(send).toHaveBeenCalledOnce()
    await channel.message(replay.id, { recipient: replay.recipient }).delete()
    expect(remove).toHaveBeenCalledWith("m-2", { recipient: "general" })
  })
  it("updates, deletes, and reacts through the adapter", async () => {
    const adapter = chatAdapter()
    const message = createChannel("chat", { adapter }).message("m-1", { recipient: "general" })

    expect(await message.update("Done")).toEqual([undefined, { channel: "chat", id: "m-1" }])
    expect(await message.react("thumbs_up")).toEqual([undefined, { channel: "chat", id: "m-1" }])
    expect(await message.delete()).toEqual([undefined, { channel: "chat", id: "m-1" }])
    expect(adapter.update).toHaveBeenCalledWith("m-1", "Done", { recipient: "general" })
    expect(adapter.react).toHaveBeenCalledWith("m-1", "thumbs_up", { recipient: "general" })
    expect(adapter.delete).toHaveBeenCalledWith("m-1", { recipient: "general" })
  })

  it("returns CHANNEL_OPERATION_UNSUPPORTED with the reason when the flag is false", async () => {
    const send = vi.fn(async () => ({}))
    const channel = createChannel("social", { adapter: { kind: "bluesky", channelCapabilities: capabilities.blueskyCapabilities, send } })
    const [error, result] = await channel.message("at://post").update("Edited")
    expect(error).toMatchObject({ code: "CHANNEL_OPERATION_UNSUPPORTED", data: { driver: "bluesky", operation: "update", reason: "Bluesky posts cannot be edited." } })
    expect(result).toBeUndefined()
  })

  it("returns CHANNEL_INVALID_MESSAGE for an empty ID, update, or emoji", async () => {
    const adapter = chatAdapter()
    const channel = createChannel("chat", { adapter })
    expect((await channel.message("").delete())[0]).toMatchObject({ code: "CHANNEL_INVALID_MESSAGE" })
    expect((await channel.message("m-1").update(" "))[0]).toMatchObject({ code: "CHANNEL_INVALID_MESSAGE" })
    expect((await channel.message("m-1").react(""))[0]).toMatchObject({ code: "CHANNEL_INVALID_MESSAGE" })
    expect(adapter.update).not.toHaveBeenCalled()
    expect(adapter.react).not.toHaveBeenCalled()
  })

  it("returns CHANNEL_MESSAGE_FAILED with the adapter error as the cause", async () => {
    const cause = new Error("message_not_found")
    const channel = createChannel("chat", { adapter: { ...chatAdapter(), update: async () => { throw cause } } })
    const [error] = await channel.message("m-1").update("Done")
    expect(error).toMatchObject({ code: "CHANNEL_MESSAGE_FAILED", cause })
  })

  it("loads a discovered Channel before it calls the adapter", async () => {
    const adapter = chatAdapter()
    setChannelRuntimeRegistry({ chat: async () => defineChannel({ adapter }) })
    expect(await useChannel("chat").message("m-1", { recipient: "general" }).update("Done")).toEqual([undefined, { channel: "chat", id: "m-1" }])
    const [error] = await useChannel("missing" as "chat").message("m-1").delete()
    expect(error).toMatchObject({ code: "CHANNEL_DEFINITION_FAILED" })
  })
})

describe("webhook({ ackTimeout })", () => {
  it("takes a duration or false", () => {
    expect(() => defineChannel({ adapter: webhook({ secret: false, ackTimeout: "10s" }) })).not.toThrow()
    expect(() => defineChannel({ adapter: webhook({ secret: false, ackTimeout: false }) })).not.toThrow()
  })

  it("fails a bare number with RUNTIME_DURATION_INVALID", () => {
    expect(() => defineChannel({ adapter: webhook({ secret: false, ackTimeout: 5000 as never }) })).toThrow(expect.objectContaining({ code: "RUNTIME_DURATION_INVALID" }))
  })

  it("names ackTimeout when the adapter sets ackTimeoutMs", () => {
    expect(() => defineChannel({ adapter: webhook({ secret: false, ackTimeoutMs: 5000 } as never) })).toThrow(expect.objectContaining({ code: "CHANNELS_C0011", message: expect.stringContaining("`ackTimeout`") }))
  })
})
