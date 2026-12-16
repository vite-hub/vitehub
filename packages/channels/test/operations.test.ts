import { afterEach, describe, expect, it } from "vitest"

import { createOperationRegistry, operationResultOf } from "@vite-hub/internal/operations"

import { defineChannel } from "../src/index.ts"
import { channelOperations, formatChannelCursors } from "../src/operations.ts"
import { setChannelRuntimeRegistry, useChannel } from "../src/server.ts"

import type { ChannelCursorsResult } from "../src/operations.ts"
import type { ChannelFirehoseConnectOptions, ChannelFirehoseItem, ChannelStore } from "../src/index.ts"

const registry = createOperationRegistry([{ operations: channelOperations }])
const context = { access: { mode: "console" as const, sections: "all" as const }, surface: "cli" as const, user: null }

const ticker = {
  kind: "ticker",
  async* firehose({ cursor, signal }: ChannelFirehoseConnectOptions): AsyncIterable<ChannelFirehoseItem<{ n: number }>> {
    if (cursor === undefined) yield { cursor: "0" }
    yield { cursor: "1", event: { n: 1 } }
    yield { cursor: "2", event: { n: 2 } }
    await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }))
  },
  pull: () => ({ events: [], cursor: "page-7" }),
}

function cursorStore(): ChannelStore & { values: Map<string, unknown> } {
  const values = new Map<string, unknown>()
  return {
    values,
    withIdempotency: async (_key, fn) => [undefined, await fn()],
    cursors: { get: async key => values.get(key), set: async (key, value) => void values.set(key, value) },
  }
}

async function read(input: { name?: string }) {
  const result = await registry.call("channels.cursors", input, { app: context, caller: "http" }).then(operationResultOf)
  if (!result.ok) throw new Error(result.message)
  return result.value as ChannelCursorsResult
}

async function keepFirehoseCursor(name: string) {
  const controller = new AbortController()
  const [error, done] = await useChannel<string>(name).firehose({
    batchSize: 2,
    collections: ["ticks"],
    onEvents: () => controller.abort(),
    signal: controller.signal,
  })
  expect(error).toBeUndefined()
  expect(done).toMatchObject({ channel: name, cursor: "2" })
}

afterEach(() => setChannelRuntimeRegistry(undefined))

describe("channels.cursors", () => {
  it("shows the cursors that a standalone Channel kept in its store", async () => {
    const store = cursorStore()
    setChannelRuntimeRegistry({
      ticks: async () => defineChannel({ adapter: ticker }),
      plain: async () => defineChannel({ adapter: { kind: "plain", send: async () => ({}) } }),
    }, undefined, { store })

    expect(await read({})).toEqual({
      channels: [
        { channel: "plain", cursorScope: "store", cursors: {}, driver: "plain", firehose: false, pull: false },
        { channel: "ticks", cursorScope: "store", cursors: {}, driver: "ticker", firehose: true, pull: true },
      ],
    })

    await keepFirehoseCursor("ticks")
    const [pullError] = await useChannel<string>("ticks").pull()
    expect(pullError).toBeUndefined()

    expect(await read({ name: "ticks" })).toEqual({
      channels: [{ channel: "ticks", cursorScope: "store", cursors: { firehose: "2", pull: "page-7" }, driver: "ticker", firehose: true, pull: true }],
    })
    expect(Object.fromEntries(store.values)).toEqual({ 'channel-firehose:["ticks"]': "2", 'channel-cursor:["ticks"]': "page-7" })
  })

  it("reads the in-memory cursor of a Channel without a cursor store", async () => {
    setChannelRuntimeRegistry({ ticks: async () => defineChannel({ adapter: ticker }) })
    await keepFirehoseCursor("ticks")
    const result = await read({ name: "ticks" })
    expect(result.channels[0]).toMatchObject({ cursorScope: "runtime", cursors: { firehose: "2" } })
    expect(formatChannelCursors(result)).toContain("2                ?\n? = No cursor in this runtime")
  })

  it("prints a table for the CLI and fails for a Channel that does not exist", async () => {
    setChannelRuntimeRegistry({ ticks: async () => defineChannel({ adapter: ticker }) }, async name => name === "inline" ? ticker : undefined, { store: cursorStore() })
    await keepFirehoseCursor("ticks")

    expect(formatChannelCursors(await read({}))).toBe([
      "CHANNEL  DRIVER  FIREHOSE  PULL  FIREHOSE CURSOR  PULL CURSOR",
      "ticks    ticker  yes       yes   2                -",
      "",
    ].join("\n"))
    expect(formatChannelCursors({ channels: [] })).toBe("No Channels.\n")

    expect(await registry.call("channels.cursors", { name: "missing" }, { app: context, caller: "http" }).then(operationResultOf)).toMatchObject({ ok: false })
    expect(await useChannel<string>("inline").pull()).toMatchObject([undefined, { cursor: "page-7" }])
    expect(await registry.call("channels.cursors", { name: "inline" }, { app: context, caller: "http" }).then(operationResultOf)).toMatchObject({ ok: false })
  })
})
