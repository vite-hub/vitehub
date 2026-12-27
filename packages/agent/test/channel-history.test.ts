import { describe, expect, it, vi } from "vitest"
import { defineAgent } from "../src/index.ts"
import { channelAdapter, defineChannelTrigger } from "../src/channels.ts"
import { createMemoryAgentInvocationStore, defineAgentInvocations } from "../src/invocations.ts"
import type { AgentInvocationRecord } from "../src/invocations.ts"
import { createChannelWebhookRouteHandler } from "../src/server/internal.ts"

const timestamp = "2026-10-06T12:00:00.000Z"
const item = (id: string, thread = "t1") => ({ data: { message: { id }, thread: { id: thread } } })

describe("Collection history Invocation joins", () => {
  it.each([
    { deliveryChannel: "teams", expectedChannel: "teams" },
    { deliveryChannel: undefined, expectedChannel: "unknown" },
    { deliveryChannel: 42, expectedChannel: "unknown" },
  ])("joins legacy Invocations and reports $expectedChannel for delivery identity $deliveryChannel", async ({ deliveryChannel, expectedChannel }) => {
    const store = createMemoryAgentInvocationStore()
    const record = (id: string, annotations?: AgentInvocationRecord["annotations"], channelId = "productlane") => ({
      id, agentName: "bot-dev", channelId, annotations: { "productlane.thread": "t1", ...annotations },
      createdAt: timestamp, updatedAt: timestamp, status: "completed" as const, traceId: id,
      observations: [
        { name: "agent.invocation.start", type: "run" as const, sequence: 1, timestamp, attributes: { "agent.run.id": `productlane:${id}`, "input.hasContext": true, "input.hasDryRun": true, "input.prompt": "Synthetic customer prompt" } },
        { name: "agent.channel.delivery.effect", type: "lifecycle" as const, sequence: 2, timestamp, attributes: { "channel.effect.kind": "reply", ...(deliveryChannel === undefined ? {} : { "channel.effect.channel": deliveryChannel }), "channel.effect.content": "Synthetic unformatted draft" } },
        { name: "agent.invocation.finish", type: "run" as const, sequence: 3, timestamp, attributes: { "result.text": "Synthetic final text" } },
      ],
    })
    for (const r of [record("m1"), record("m2", { "vitehub.channel.key": "m2" }), record("other", undefined, "other"), record("broken"), record("wrong-thread"), record("empty"), record("annotated-other", { "vitehub.channel.key": "absent" })]) await store.create(r)
    const invocations = defineAgentInvocations({ store })
    const list = vi.spyOn(invocations, "list")
    const get = vi.spyOn(invocations, "get")
    const invocationItem = vi.fn(async (record: AgentInvocationRecord) => {
      if (record.id === "broken") throw new Error("Unreadable legacy input")
      if (record.id === "empty") return undefined
      if (record.id === "wrong-thread") return item("m1", "t2")
      return item(record.id, String(record.annotations?.["productlane.thread"]))
    })
    const channel = channelAdapter("productlane", {
      messages: false,
      history: { collection: { parseQuery: async query => query, page: async () => ({ items: [item("m1"), item("m2")], nextCursor: null }) },
        key: entry => entry.data.message.id, thread: entry => entry.data.thread.id, invocationItem },
      triggers: { webhook: defineChannelTrigger({ invoke: () => ({ input: { prompt: "unused" } }) }) },
      webhooks: { secretHeader: "x-test-secret", secret: () => "secret" },
    })
    const agent = defineAgent({ name: "bot-dev", channels: { productlane: channel }, driver: { run: () => "unused" }, invocations, runtime: false })
    const handler = createChannelWebhookRouteHandler(agent)
    const response = await handler(new Request("https://example.com/_vitehub/agents/bot-dev/webhooks/productlane", {
      method: "POST", body: JSON.stringify({ invocations: true }), headers: { "x-test-secret": "secret", "x-vitehub-channel-history": "1" },
    }), "productlane", { agentIdentity: { name: "discovered-file" } })
    expect(response.status).toBe(200)
    const body = await response.json() as { items: Array<{ invocations: Array<{ id: string }> }> }
    expect(body.items[0].invocations).toEqual([{ id: "m1", status: "completed", createdAt: timestamp, updatedAt: timestamp, dryRun: true, label: null,
      deliveries: [{ channel: expectedChannel, text: "Synthetic unformatted draft" }], text: "Synthetic final text" }])
    expect(body.items[1].invocations.map((r: { id: string }) => r.id)).toEqual(["m2"])
    expect(list).toHaveBeenCalledOnce()
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ agentName: "bot-dev" }))
    expect(get.mock.calls.map(([id]) => id)).not.toContain("other")
    expect(get.mock.calls.map(([id]) => id)).not.toContain("annotated-other")
    expect(invocationItem.mock.calls.map(([r]) => r.id)).not.toContain("m2")
  })

  it("validates invocationItem using the history diagnostic", () => {
    expect(() => channelAdapter("x", { history: {
      collection: { parseQuery: async () => ({}), page: async () => ({ items: [], nextCursor: null }) }, key: () => "m1",
      invocationItem: "invalid" as never,
    }, triggers: { webhook: defineChannelTrigger({ invoke: () => ({ input: { prompt: "unused" } }) }) } })).toThrow(/invocationItem.*must be a function/)
  })

  it("batches annotated reads with projected observations and fallback reads unprojected", async () => {
    const store = createMemoryAgentInvocationStore()
    const makeRecord = (id: string, annotations?: AgentInvocationRecord["annotations"]) => ({
      id, agentName: "bot-dev", channelId: "productlane", annotations: { triggeredBy: "webhook", ...annotations },
      createdAt: timestamp, updatedAt: timestamp, status: "completed" as const, traceId: id,
      observations: [
        { name: "agent.invocation.start", type: "run" as const, sequence: 1, timestamp, attributes: { "input.hasDryRun": false } },
        { name: "agent.tool.result", type: "capability" as const, sequence: 2, timestamp, attributes: { "custom.legacyKey": id, "tool.output": "heavy-payload" } },
        { name: "agent.channel.delivery.effect", type: "lifecycle" as const, sequence: 3, timestamp, attributes: { "channel.effect.kind": "reply", "channel.effect.channel": "productlane", "channel.effect.content": `reply-${id}` } },
        { name: "agent.invocation.finish", type: "run" as const, sequence: 4, timestamp, attributes: { "result.text": `final-${id}` } },
      ],
    })
    await store.create(makeRecord("ann-1", { "vitehub.channel.key": "ann-1", "vitehub.channel.thread": "t1" }))
    await store.create(makeRecord("legacy-1"))
    await store.create(makeRecord("ann-2", { "vitehub.channel.key": "ann-2", "vitehub.channel.thread": "t1" }))
    await store.create(makeRecord("ignored", { "vitehub.channel.key": "other-key" }))
    const invocations = defineAgentInvocations({ store })
    const getMany = vi.spyOn(invocations, "getMany")
    const get = vi.spyOn(invocations, "get")
    const invocationItem = vi.fn(async (record: AgentInvocationRecord) => {
      const toolObs = record.observations.find(obs => obs.name === "agent.tool.result")
      return toolObs ? item(String(toolObs.attributes?.["custom.legacyKey"]), "t1") : undefined
    })
    const channel = channelAdapter("productlane", {
      messages: false,
      history: {
        collection: { parseQuery: async query => query, page: async () => ({ items: [item("ann-1"), item("legacy-1"), item("ann-2")], nextCursor: null }) },
        key: entry => entry.data.message.id,
        thread: entry => entry.data.thread.id,
        invocationItem,
      },
      triggers: { webhook: defineChannelTrigger({ invoke: () => ({ input: { prompt: "unused" } }) }) },
      webhooks: { secretHeader: "x-test-secret", secret: () => "secret" },
    })
    const agent = defineAgent({ name: "bot-dev", channels: { productlane: channel }, driver: { run: () => "unused" }, invocations, runtime: false })
    const handler = createChannelWebhookRouteHandler(agent)
    const response = await handler(new Request("https://example.com/_vitehub/agents/bot-dev/webhooks/productlane", {
      method: "POST", body: JSON.stringify({ invocations: true }), headers: { "x-test-secret": "secret", "x-vitehub-channel-history": "1" },
    }), "productlane")
    expect(response.status).toBe(200)
    const body = await response.json() as { items: Array<{ key: string, invocations: Array<{ id: string, label: string | null, text?: string }> }> }
    expect(body.items.map(entry => [entry.key, entry.invocations.map(inv => [inv.id, inv.label, inv.text])])).toEqual([
      ["ann-1", [["ann-1", "webhook", "final-ann-1"]]],
      ["legacy-1", [["legacy-1", "webhook", "final-legacy-1"]]],
      ["ann-2", [["ann-2", "webhook", "final-ann-2"]]],
    ])
    expect(get).not.toHaveBeenCalled()
    expect(getMany).toHaveBeenCalledTimes(2)
    expect(getMany).toHaveBeenCalledWith(expect.arrayContaining(["ann-1", "ann-2"]), {
      observationNames: ["agent.invocation.start", "agent.channel.delivery.effect", "agent.invocation.finish"],
    })
    const annotatedCall = getMany.mock.calls.find(([, options]) => options?.observationNames !== undefined)
    expect(annotatedCall?.[0]).toHaveLength(2)
    expect(getMany).toHaveBeenCalledWith(["legacy-1"], undefined)
    expect(invocationItem).toHaveBeenCalledTimes(1)
  })

  it.each(["store", "invocations"])("bounds parallel get when %s lacks getMany", async layer => {
    const store = createMemoryAgentInvocationStore()
    const keys = Array.from({ length: 32 }, (_, index) => `k-${index}`)
    for (const key of keys) {
      await store.create({
        id: key, agentName: "bot-dev", channelId: "productlane", annotations: keys.indexOf(key) < 16 ? { "vitehub.channel.key": key } : {},
        createdAt: timestamp, updatedAt: timestamp, status: "completed", traceId: key,
        observations: [
          { name: "agent.invocation.start", type: "run", sequence: 1, timestamp, attributes: { "input.hasDryRun": false } },
          { name: "agent.invocation.finish", type: "run", sequence: 2, timestamp, attributes: { "result.text": `done-${key}` } },
        ],
      })
    }

    let inFlight = 0
    let maxInFlight = 0
    const { getMany: _getMany, ...storeWithoutGetMany } = store
    const customStore = {
      ...storeWithoutGetMany,
      async get(id: string, options?: Parameters<typeof store.get>[1]) {
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise(resolve => setTimeout(resolve, 2))
        try { return await store.get(id, options) }
        finally { inFlight -= 1 }
      },
    }
    const base = defineAgentInvocations({ store: customStore })
    const customInvocations = layer === "store" ? base : { ...base, getMany: undefined }
    const channel = channelAdapter("productlane", {
      messages: false,
      history: {
        collection: { parseQuery: async query => query, page: async () => ({ items: keys.map(key => item(key)), nextCursor: null }) },
        invocationItem: record => item(record.id),
        key: entry => entry.data.message.id,
      },
      triggers: { webhook: defineChannelTrigger({ invoke: () => ({ input: { prompt: "unused" } }) }) },
      webhooks: { secretHeader: "x-test-secret", secret: () => "secret" },
    })
    const agent = defineAgent({ name: "bot-dev", channels: { productlane: channel }, driver: { run: () => "unused" }, invocations: customInvocations as never, runtime: false })
    const handler = createChannelWebhookRouteHandler(agent)
    const response = await handler(new Request("https://example.com/_vitehub/agents/bot-dev/webhooks/productlane", {
      method: "POST", body: JSON.stringify({ invocations: true }), headers: { "x-test-secret": "secret", "x-vitehub-channel-history": "1" },
    }), "productlane")
    expect(response.status).toBe(200)
    const body = await response.json() as { items: Array<{ key: string, invocations: Array<{ text?: string }> }> }
    expect(body.items.map(entry => entry.invocations[0]?.text)).toEqual(keys.map(key => `done-${key}`))
    expect(maxInFlight).toBeGreaterThan(1)
    expect(maxInFlight).toBeLessThanOrEqual(8)
  })
})
