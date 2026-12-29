import { afterEach, describe, expect, it, vi } from "vitest"

import { defineAgent, getAgentInvocations } from "../src/index.ts"
import { runAgentWithContext } from "../src/internal/agent-run.ts"
import { chatStreamSqlSource, registerChatStreamSql } from "../src/internal/chat-stream-sql.ts"
import { agentInvocationsDisabledKey, agentInvocationsFallbackKey, installAgentInvocations, installAgentInvocationsOverride, resolveAgentInvocationsSetting, resolveDefaultAgentInvocations } from "../src/invocations/app.ts"
import { lazyAgentInvocationStore } from "../src/invocations/lazy-store.ts"
import { canUseStoreCreateAndClaim } from "../src/invocations/store-capabilities.ts"
import { bindAgentInvocations, createMemoryAgentInvocationStore, defineAgentInvocations, storeSupportsAtomicTerminalRelease, storeSupportsBatchObservationUpdates } from "../src/invocations.ts"

const driver = { run: () => "done" }
const context = (runId: string) => ({ memo: vi.fn(), run: { runId }, runtime: "unknown" as const, waitUntil: vi.fn() })

afterEach(() => {
  installAgentInvocations({})
  installAgentInvocationsOverride(undefined)
})

describe("defineAgent() and the app-wide journal", () => {
  it("uses the stream connection of the store wrapped by a journal", () => {
    const store = createMemoryAgentInvocationStore()
    const open = vi.fn()
    registerChatStreamSql(store, open)

    expect(chatStreamSqlSource(defineAgentInvocations({ store }))).toBe(open)
    expect(open).not.toHaveBeenCalled()
  })

  it("records an Agent without its own journal in the app-wide journal", async () => {
    installAgentInvocations({ default: "memory" })
    const agent = defineAgent({ driver, name: "support" })
    expect(agent.invocations).toBe(getAgentInvocations())
    expect(Reflect.get(agent, agentInvocationsFallbackKey)).toBe(true)
    await runAgentWithContext(agent, context("app-wide"), { prompt: "Hello" })
    await expect(getAgentInvocations().getByRunId("app-wide", "support")).resolves.toMatchObject({ status: "completed" })
  })

  it("resolves the journal when it runs, so a journal installed later applies", () => {
    const agent = defineAgent({ driver, name: "early" })
    expect(agent.invocations).toBeUndefined()
    installAgentInvocations({ default: "memory" })
    expect(agent.invocations).toBe(resolveDefaultAgentInvocations())
  })

  it("accepts journal names, and false turns the journal off", async () => {
    installAgentInvocations({ default: "memory" })
    const named = defineAgent({ driver, invocations: "memory", name: "named" })
    expect(named.invocations).not.toBe(resolveDefaultAgentInvocations())
    await runAgentWithContext(named, context("named"), { prompt: "Hello" })
    await expect(named.invocations!.getByRunId("named", "named")).resolves.toMatchObject({ status: "completed" })

    const off = defineAgent({ driver, invocations: false, name: "off" })
    expect(off.invocations).toBeUndefined()
    expect(Reflect.get(off, agentInvocationsDisabledKey)).toBe(true)
    expect(defineAgent({ extends: off, name: "child" }).invocations).toBeUndefined()
  })

  it("lets a development override replace the app-wide journal, and an assigned journal wins", () => {
    installAgentInvocations({ default: "memory" })
    const fixture = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    installAgentInvocationsOverride(() => fixture)
    const agent = defineAgent({ driver, name: "fixture" })
    expect(agent.invocations).toBe(fixture)

    const assigned = defineAgentInvocations({ store: createMemoryAgentInvocationStore() })
    agent.invocations = assigned
    expect(agent.invocations).toBe(assigned)
    expect(Reflect.get(agent, agentInvocationsFallbackKey)).toBe(false)
  })

  it("preserves journal opt-outs when configured Agents are rebuilt", async () => {
    installAgentInvocations({ default: "memory" })
    const preset = defineAgent({
      options: {},
      configure: () => defineAgent({ driver, invocations: false, name: "off" }),
    })
    const extended = defineAgent({ extends: preset, name: "child" })
    const nested = defineAgent({ options: {}, configure: () => extended })

    for (const [index, agent] of [preset, extended, nested].entries()) {
      expect(Reflect.get(agent, agentInvocationsDisabledKey)).toBe(true)
      expect(agent.invocations).toBeUndefined()
      const runId = `configured-off-${index}`
      await runAgentWithContext(agent, context(runId), { prompt: "Hello" })
      await expect(getAgentInvocations().getByRunId(runId, agent.name)).resolves.toBeUndefined()
    }
  })

  it("lets an explicit journal override an inherited opt-out", async () => {
    installAgentInvocations({ default: "memory" })
    const preset = defineAgent({
      options: {},
      configure: () => defineAgent({ driver, invocations: false }),
    })
    const enabled = defineAgent({ extends: preset, invocations: "memory", name: "enabled" })
    const child = defineAgent({ extends: enabled, name: "child" })

    expect(Reflect.get(enabled, agentInvocationsDisabledKey)).toBeUndefined()
    expect(Reflect.get(child, agentInvocationsDisabledKey)).toBeUndefined()
    expect(Reflect.get(enabled, agentInvocationsFallbackKey)).not.toBe(true)
    expect(Reflect.get(child, agentInvocationsFallbackKey)).not.toBe(true)
    expect(child.invocations).toBe(enabled.invocations)
    expect(child.invocations).not.toBe(getAgentInvocations())
    await runAgentWithContext(child, context("enabled-child"), { prompt: "Hello" })
    await expect(enabled.invocations!.getByRunId("enabled-child", "child")).resolves.toMatchObject({ status: "completed" })
    await expect(getAgentInvocations().getByRunId("enabled-child", "child")).resolves.toBeUndefined()
  })

  it("forwards deferredDatabaseStore capabilities before and after open and falls back when createAndClaim is absent", async () => {
    const backing = createMemoryAgentInvocationStore()
    const createAndClaimSpy = vi.spyOn(backing, "createAndClaim")
    const getManySpy = vi.spyOn(backing, "getMany")
    const getSummariesSpy = vi.spyOn(backing, "getSummaries")
    const releaseSpy = vi.spyOn(backing, "release")
    let sawBatchedObservations = false
    let sawAtomicRelease = false
    const originalUpdate = backing.update.bind(backing)
    backing.update = (id, input, claimId) => {
      if (input.observations && input.observations.length > 1) sawBatchedObservations = true
      if (input.releaseClaim) sawAtomicRelease = true
      return originalUpdate(id, input, claimId)
    }

    const lazy = lazyAgentInvocationStore(async () => backing)
    expect(canUseStoreCreateAndClaim(lazy)).toBe(true)
    expect(storeSupportsBatchObservationUpdates(lazy)).toBe(false)
    expect(storeSupportsAtomicTerminalRelease(lazy)).toBe(false)
    await lazy.open()
    expect(storeSupportsBatchObservationUpdates(lazy)).toBe(true)
    expect(storeSupportsAtomicTerminalRelease(lazy)).toBe(true)

    installAgentInvocations({
      database: async () => ({
        createDatabaseAgentInvocationStore: () => backing,
      }),
    })
    const invocations = resolveAgentInvocationsSetting("database")!
    const journal = await bindAgentInvocations(invocations, {
      ...context("deferred-cap-run"),
      runtimeConfig: {},
    }, { agentName: "worker" })
    expect(createAndClaimSpy).toHaveBeenCalledTimes(1)
    expect(await journal!.running()).toBe(true)
    for (let index = 0; index < 8; index++) {
      await journal!.context.traceLog!.append({ attributes: { index }, name: "agent.tool.call", type: "run" })
    }
    await journal!.finish("completed")
    expect(sawBatchedObservations).toBe(true)
    expect(sawAtomicRelease).toBe(true)
    expect(releaseSpy).not.toHaveBeenCalled()

    const records = await invocations.getMany([journal!.id])
    const summaries = await invocations.getSummaries([journal!.id])
    expect(records.map(record => record.id)).toEqual([journal!.id])
    expect(summaries.map(summary => summary.id)).toEqual([journal!.id])
    expect(getManySpy).toHaveBeenCalledTimes(1)
    expect(getSummariesSpy).toHaveBeenCalledTimes(1)

    const fallbackBacking = createMemoryAgentInvocationStore()
    const createSpy = vi.spyOn(fallbackBacking, "create")
    const claimSpy = vi.spyOn(fallbackBacking, "claim")
    const { createAndClaim: _omitted, ...withoutCreateAndClaim } = fallbackBacking
    installAgentInvocations({
      database: async () => ({
        createDatabaseAgentInvocationStore: () => withoutCreateAndClaim as never,
      }),
    })
    const fallbackInvocations = resolveAgentInvocationsSetting("database")!
    const fallbackJournal = await bindAgentInvocations(fallbackInvocations, {
      ...context("deferred-fallback-run"),
      runtimeConfig: {},
    }, { agentName: "worker" })
    expect(fallbackJournal?.claimStatus).toBe("owned")
    expect(createSpy).toHaveBeenCalledTimes(1)
    expect(claimSpy).toHaveBeenCalledTimes(1)
    await fallbackJournal?.finish("completed")
  })
})
