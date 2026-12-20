import { describe, expect, it } from "vitest"

import { defineCapabilityConformance } from "../../../internal/test-utils/conformance.ts"
import { createChannel, defineChannel } from "../../src/index.ts"

import type { ChannelCapabilities } from "../../src/capabilities.ts"
import type { ChannelAdapter, ChannelFirehoseOptions } from "../../src/types.ts"

export type ChannelOutcome = Promise<readonly [error: unknown, data: unknown]>

export interface ChannelConformanceFailure {
  arm: () => void
}

export interface ConformanceSendOptions {
  thread?: { key: string }
  idempotencyKey?: string
}

export interface ConformanceChannel {
  readonly capabilities: ChannelCapabilities
  send(message: string, options: object): ChannelOutcome
  pull(): ChannelOutcome
  firehose(options: ChannelFirehoseOptions<never>): ChannelOutcome
  message(id: string, options: object): {
    update(message: string): ChannelOutcome
    delete(): ChannelOutcome
    react(emoji: string): ChannelOutcome
  }
  receive(raw: unknown): ChannelOutcome
}

export interface OptionlessChannel {
  readonly capabilities: ChannelCapabilities
  send(message: string): ChannelOutcome
  pull(): ChannelOutcome
  firehose(options: ChannelFirehoseOptions<never>): ChannelOutcome
  message(id: string): {
    update(message: string): ChannelOutcome
    delete(): ChannelOutcome
    react(emoji: string): ChannelOutcome
  }
  receive(raw: unknown): ChannelOutcome
}

export function withoutOptions(channel: OptionlessChannel): ConformanceChannel {
  return {
    capabilities: channel.capabilities,
    message: id => channel.message(id),
    pull: () => channel.pull(),
    firehose: options => channel.firehose(options),
    receive: raw => channel.receive(raw),
    send: message => channel.send(message),
  }
}

export interface ChannelConformanceHost {
  name: string
  capabilities: ChannelCapabilities
  channel: ConformanceChannel
  recipient?: string
  calls: () => number
  failure?: ChannelConformanceFailure
  missing?: ChannelConformanceFailure
}

export interface ChannelInboundConformanceHost {
  name: string
  channel: ConformanceChannel
  event: (id: string) => unknown
  handled: () => number
  skipped?: unknown
  invalid?: unknown
  failure: ChannelConformanceFailure
}

export function trackedHandler() {
  let count = 0
  let failing = false
  return {
    handler: (): void => {
      if (failing) {
        failing = false
        throw new Error("The handler failed.")
      }
      count++
    },
    handled: () => count,
    failure: { arm: () => { failing = true } },
  }
}

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined
}

export function defineChannelConformanceSuite(host: ChannelConformanceHost): void {
  const { capabilities, channel } = host
  const target = "message-1"
  const options = host.recipient === undefined ? {} : { recipient: host.recipient }
  const send = (text: string, extra: ConformanceSendOptions = {}) => channel.send(text, { ...options, ...extra })
  const message = (id: string) => channel.message(id, options)
  const thread = { key: "build" }

  defineCapabilityConformance({
    capabilities,
    facts: capabilities.send ? [] : ["thread"],
    operations: {
      delete: () => message(target).delete(),
      pull: () => channel.pull(),
      firehose: () => channel.firehose({ collections: ["app.bsky.feed.post"], onEvents: () => {}, signal: AbortSignal.abort() }),
      react: () => message(target).react("thumbs_up"),
      send: () => send("Hello"),
      ...(capabilities.send ? { thread: () => send("Hello", { thread }) } : {}),
      update: () => message(target).update("Edited"),
    },
    primitive: "CHANNEL",
  })

  describe(`channel conformance: ${host.name}`, () => {
    it("reports the capabilities of the adapter", () => {
      expect(channel.capabilities).toBe(capabilities)
    })

    it.skipIf(!capabilities.send)("sends one message and returns its id", async () => {
      const before = host.calls()
      const [error, sent] = await send("Hello")
      expect(error).toBeUndefined()
      expect(String(field(sent, "id")).trim()).not.toBe("")
      expect(host.calls()).toBe(before + 1)
    })

    it.skipIf(capabilities.send)("sends nothing when the adapter cannot send", async () => {
      const before = host.calls()
      const [error] = await send("Hello")
      expect(field(error, "code")).toBe("CHANNEL_OPERATION_UNSUPPORTED")
      expect(host.calls()).toBe(before)
    })

    it.skipIf(!capabilities.send || capabilities.thread)("sends nothing when a thread is not supported", async () => {
      const before = host.calls()
      const [error] = await send("Hello", { thread })
      expect(field(error, "code")).toBe("CHANNEL_OPERATION_UNSUPPORTED")
      expect(field(error, "data")).toMatchObject({ operation: "thread" })
      expect(host.calls()).toBe(before)
    })

    it.skipIf(!capabilities.thread)("keeps the sends of one thread key under one root message", async () => {
      const [firstError, first] = await send("One", { thread })
      const [secondError, second] = await send("Two", { thread })
      expect(firstError).toBeUndefined()
      expect(secondError).toBeUndefined()
      expect(field(second, "recipient")).toBe(field(first, "recipient"))
    })

    it.skipIf(!capabilities.send)("posts once and returns the same receipt for the same idempotency key", async () => {
      const idempotencyKey = `key-${crypto.randomUUID()}`
      const before = host.calls()
      const [firstError, first] = await send("Once", { idempotencyKey })
      const [secondError, second] = await send("Once", { idempotencyKey })
      expect(firstError).toBeUndefined()
      expect(secondError).toBeUndefined()
      expect(field(second, "id")).toBe(field(first, "id"))
      expect(host.calls()).toBe(before + 1)
    })

    it.skipIf(!capabilities.update)("edits a message", async () => {
      const before = host.calls()
      const [error] = await message(target).update("Edited")
      expect(error).toBeUndefined()
      expect(host.calls()).toBe(before + 1)
    })

    it.skipIf(!capabilities.delete)("deletes a message", async () => {
      const before = host.calls()
      const [error] = await message(target).delete()
      expect(error).toBeUndefined()
      expect(host.calls()).toBe(before + 1)
    })

    it.skipIf(!capabilities.react)("adds a reaction", async () => {
      const before = host.calls()
      const [error] = await message(target).react("thumbs_up")
      expect(error).toBeUndefined()
      expect(host.calls()).toBe(before + 1)
    })

    it.skipIf(!capabilities.delete || !host.missing)("counts a message that the platform no longer has as removed", async () => {
      host.missing?.arm()
      const [error] = await message(target).delete()
      expect(error).toBeUndefined()
    })

    for (const operation of ["update", "delete", "react"] as const) {
      it.skipIf(capabilities[operation])(`changes nothing when ${operation} is not supported`, async () => {
        const before = host.calls()
        const [error] = operation === "update" ? await message(target).update("Edited") : operation === "delete" ? await message(target).delete() : await message(target).react("thumbs_up")
        expect(field(error, "code")).toBe("CHANNEL_OPERATION_UNSUPPORTED")
        expect(field(error, "data")).toMatchObject({ operation })
        expect(host.calls()).toBe(before)
      })
    }

    it("returns CHANNEL_INVALID_MESSAGE for an empty message id", async () => {
      const before = host.calls()
      const [error] = await message("").delete()
      expect(field(error, "code")).toBe("CHANNEL_INVALID_MESSAGE")
      expect(host.calls()).toBe(before)
    })

    it.skipIf(!capabilities.pull)("pulls a page of events", async () => {
      const [error, page] = await channel.pull()
      expect(error).toBeUndefined()
      expect(field(page, "results")).toBeInstanceOf(Array)
    })

    it.skipIf(!capabilities.send || !host.failure)("returns CHANNEL_SEND_FAILED for a provider failure on send", async () => {
      host.failure?.arm()
      const [error, sent] = await send("Hello")
      expect(sent).toBeUndefined()
      expect(field(error, "code")).toBe("CHANNEL_SEND_FAILED")
    })

    it.skipIf(!capabilities.react || !host.failure)("returns CHANNEL_MESSAGE_FAILED for a provider failure on a message operation", async () => {
      host.failure?.arm()
      const [error] = await message(target).react("thumbs_up")
      expect(field(error, "code")).toBe("CHANNEL_MESSAGE_FAILED")
      expect(field(error, "cause")).toBeInstanceOf(Error)
    })
  })
}

export function defineChannelInboundConformanceSuite(host: ChannelInboundConformanceHost): void {
  describe(`channel inbound conformance: ${host.name}`, () => {
    it("runs the handler once for a new event", async () => {
      const before = host.handled()
      const [error, receipt] = await host.channel.receive(host.event(crypto.randomUUID()))
      expect(error).toBeUndefined()
      expect(field(receipt, "status")).toBe("handled")
      expect(host.handled()).toBe(before + 1)
    })

    it("runs the handler once for the same event twice", async () => {
      const raw = host.event(crypto.randomUUID())
      const before = host.handled()
      const [, first] = await host.channel.receive(raw)
      const [error, second] = await host.channel.receive(raw)
      expect(error).toBeUndefined()
      expect(field(first, "status")).toBe("handled")
      expect(field(second, "status")).toBe("duplicate")
      expect(field(second, "id")).toBe(field(first, "id"))
      expect(host.handled()).toBe(before + 1)
    })

    it("runs the handler for each distinct event", async () => {
      const before = host.handled()
      await host.channel.receive(host.event(crypto.randomUUID()))
      await host.channel.receive(host.event(crypto.randomUUID()))
      expect(host.handled()).toBe(before + 2)
    })

    it.skipIf(host.skipped === undefined)("ignores an event that the adapter skips", async () => {
      const before = host.handled()
      const [error, receipt] = await host.channel.receive(host.skipped)
      expect(error).toBeUndefined()
      expect(field(receipt, "status")).toBe("ignored")
      expect(host.handled()).toBe(before)
    })

    it.skipIf(host.invalid === undefined)("returns CHANNEL_INVALID_RECEIVE for an event that the adapter cannot read", async () => {
      const before = host.handled()
      const [error] = await host.channel.receive(host.invalid)
      expect(field(error, "code")).toBe("CHANNEL_INVALID_RECEIVE")
      expect(host.handled()).toBe(before)
    })

    it("returns CHANNEL_RECEIVE_FAILED when the handler throws, and runs it again on a retry", async () => {
      const raw = host.event(crypto.randomUUID())
      host.failure.arm()
      const [error] = await host.channel.receive(raw)
      expect(field(error, "code")).toBe("CHANNEL_RECEIVE_FAILED")
      const before = host.handled()
      const [retryError, retry] = await host.channel.receive(raw)
      expect(retryError).toBeUndefined()
      expect(field(retry, "status")).toBe("handled")
      expect(host.handled()).toBe(before + 1)
    })
  })
}

export function defineInboundOnlyConformance<TAdapter extends ChannelAdapter>(options: {
  adapter: TAdapter
  capabilities: ChannelCapabilities
  channelName?: string
  eventName: string
  invalid?: unknown
  name: string
  skipped?: unknown
}): void {
  const tracked = trackedHandler()
  const channel = withoutOptions(createChannel(
    options.channelName ?? options.name,
    defineChannel({ adapter: options.adapter, on: { [options.eventName]: tracked.handler } }),
  ) as unknown as OptionlessChannel)
  defineChannelConformanceSuite({
    calls: () => 0,
    capabilities: options.capabilities,
    channel,
    name: options.name,
  })
  defineChannelInboundConformanceSuite({
    channel,
    event: id => ({ data: { id }, id, name: options.eventName }),
    failure: tracked.failure,
    handled: tracked.handled,
    invalid: options.invalid ?? { data: {}, id: "", name: options.eventName },
    name: options.name,
    ...(options.skipped !== undefined ? { skipped: options.skipped } : {}),
  })
}
