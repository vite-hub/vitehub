import { rm } from "node:fs/promises"

import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest"

import { onRunFailed } from "@vite-hub/runtime/internal/run-failed"

import {
  createMemoryAgentInvocationStore,
  failInterruptedAgentInvocations,
  readAgentInvocationWorkload,
  summarizeAgentInvocationWorkload,
} from "../src/server.ts"

import type { RunFailedEvent } from "@vite-hub/runtime/internal/run-failed"

const createdAt = "2026-08-30T10:00:00.000Z"

function createRunning(store: ReturnType<typeof createMemoryAgentInvocationStore>, id: string, traceId = "trace") {
  return store.create({ createdAt, id, observations: [], status: "running", traceId, updatedAt: createdAt })
}

const temporaryDirectories = new Set<string>()

afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  await Promise.all([...temporaryDirectories].map(path => rm(path, { force: true, recursive: true })))
  temporaryDirectories.clear()
})

describe("Agent Invocation host recovery", () => {
  it("fails only interrupted active invocations", async () => {
    const store = createMemoryAgentInvocationStore()
    const create = (id: string, status: "completed" | "pending" | "running", createdAt: string) => store.create({
      createdAt,
      id,
      observations: [],
      status,
      traceId: `trace-${id}`,
      updatedAt: createdAt,
    })
    create("old-pending", "pending", "2026-08-30T10:00:00.000Z")
    create("new-running", "running", "2026-08-30T12:00:00.000Z")
    create("completed", "completed", "2026-08-30T09:00:00.000Z")

    const failures: RunFailedEvent[] = []
    const stop = onRunFailed((event) => {
      failures.push(event)
    })
    try {
      await expect(failInterruptedAgentInvocations(store, {
        before: Date.parse("2026-08-30T11:00:00.000Z"),
        recover: () => true,
      })).resolves.toBe(1)
    }
    finally {
      stop()
    }
    await expect(Promise.resolve(store.get("old-pending"))).resolves.toMatchObject({
      error: { message: "The host stopped before this Agent Invocation finished." },
      status: "failed",
    })
    await expect(Promise.resolve(store.get("new-running"))).resolves.toMatchObject({ status: "running" })
    expect(failures).toEqual([{ event: "invocation.failed", agent: null, invocationId: "old-pending", error: { message: "The host stopped before this Agent Invocation finished." }, failedAt: expect.any(String) }])
  })

  it.each(["chat", "manual", "gmail"])("does not retry an interrupted %s run outside mailbox sync", async (origin) => {
    const store = createMemoryAgentInvocationStore()
    await store.create({
      annotations: { "vitehub.channel.key": "m1" },
      createdAt, executionMode: "inline", id: origin, observations: [], origin, status: "running", traceId: origin, updatedAt: createdAt,
    })
    expect(await failInterruptedAgentInvocations(store, { recover: () => true })).toBe(1)
    expect((await store.getSummary(origin))?.retryPending).toBeFalsy()
  })

  it("recovers a Gmail handoff lost before running and spends the retry only once", async () => {
    const store = createMemoryAgentInvocationStore()
    await store.create({
      annotations: { "vitehub.channel.key": "m1", "vitehub.gmail.retries": 1, "vitehub.invocation.executionPending": false },
      createdAt, id: "handoff", observations: [], origin: "gmail", status: "pending", traceId: "handoff", updatedAt: createdAt,
    })
    for (let sweep = 0; sweep < 2; sweep++) {
      expect(await failInterruptedAgentInvocations(store, { recover: () => true })).toBe(0)
      expect(await store.getSummary("handoff")).toMatchObject({
        annotations: { "vitehub.gmail.retries": 0, "vitehub.invocation.executionPending": true },
        status: "pending",
      })
    }
  })

  it("scopes shared-store recovery to the owning process host", async () => {
    const store = createMemoryAgentInvocationStore()
    store.create({ agentName: "babysitter-worker", createdAt, id: "worker", observations: [], status: "running", traceId: "worker", updatedAt: createdAt })
    store.create({ agentName: "console-worker", createdAt, id: "other", observations: [], status: "running", traceId: "other", updatedAt: createdAt })

    await expect(failInterruptedAgentInvocations(store, {
      agentName: "babysitter-worker",
      before: Date.parse("2026-08-30T11:00:00.000Z"),
      recover: () => true,
    })).resolves.toBe(1)
    await expect(Promise.resolve(store.get("worker"))).resolves.toMatchObject({ status: "failed" })
    await expect(Promise.resolve(store.get("other"))).resolves.toMatchObject({ status: "running" })
  })

  it("fails the Invocation when its interrupted steps cannot be saved", async () => {
    const backing = createMemoryAgentInvocationStore()
    backing.create({ createdAt, id: "interrupted", observations: [], status: "running", traceId: "trace", updatedAt: createdAt })
    const store = { ...backing, getSteps: () => [{ key: "begin", value: "1" }] }
    const error = vi.spyOn(console, "error").mockImplementation(() => {})

    await expect(failInterruptedAgentInvocations(store, {
      before: Date.parse("2026-08-30T11:00:00.000Z"),
      interruptedSteps: async () => { throw new Error("index conflict") },
      recover: () => true,
    })).resolves.toBe(1)
    await expect(Promise.resolve(store.get("interrupted"))).resolves.toMatchObject({ status: "failed" })
    expect(error).toHaveBeenCalledWith(expect.stringContaining("steps could not be saved"), expect.objectContaining({ message: "index conflict" }))
  })

  it("does not fail or emit again from a stale recovery scan", async () => {
    const store = createMemoryAgentInvocationStore()
    createRunning(store, "interrupted")
    let reportScanned!: () => void
    const scanned = new Promise<void>((resolve) => { reportScanned = resolve })
    let resume!: (recover: boolean) => void
    const recoveryDecision = new Promise<boolean>((resolve) => { resume = resolve })
    const listener = vi.fn()
    onTestFinished(onRunFailed(listener))
    onTestFinished(() => resume(false))
    const stale = failInterruptedAgentInvocations(store, {
      recover: () => {
        reportScanned()
        return recoveryDecision
      },
    })
    await scanned
    await expect(failInterruptedAgentInvocations(store, { recover: () => true })).resolves.toBe(1)
    resume(true)
    await expect(stale).resolves.toBe(0)
    expect(listener).toHaveBeenCalledOnce()
  })

  it("recovers every page without taking work claimed by another host", async () => {
    const store = createMemoryAgentInvocationStore()
    for (let index = 0; index < 101; index += 1) {
      store.create({
        createdAt,
        id: `old-${index}`,
        observations: [],
        status: "running",
        traceId: `trace-${index}`,
        updatedAt: createdAt,
      })
    }
    await store.claim("old-100", "live-host", 60_000)

    await expect(failInterruptedAgentInvocations(store, {
      before: Date.parse("2026-08-30T11:00:00.000Z"),
      claimLeaseMs: 1,
      limit: 25,
      recover: invocation => invocation.id !== "old-100",
    })).resolves.toBe(100)
    await expect(Promise.resolve(store.get("old-0"))).resolves.toMatchObject({ status: "failed" })
    await expect(Promise.resolve(store.get("old-100"))).resolves.toMatchObject({ status: "running" })
  })

  it("takes over a stopped host claim after the recovery timeout", async () => {
    vi.useFakeTimers()
    const store = createMemoryAgentInvocationStore()
    createRunning(store, "interrupted")
    await store.claim("interrupted", "stopped-host", 100)

    const recovery = failInterruptedAgentInvocations(store, {
      before: Date.parse("2026-08-30T11:00:00.000Z"),
      claimLeaseMs: 20,
      recoveryTimeoutMs: 20,
      recover: () => true,
    })
    await vi.advanceTimersByTimeAsync(20)

    await expect(recovery).resolves.toBe(1)
    await expect(Promise.resolve(store.get("interrupted"))).resolves.toMatchObject({ status: "failed" })
  })

  it("preserves work reclaimed by a live host during the recovery timeout", async () => {
    vi.useFakeTimers()
    const store = createMemoryAgentInvocationStore()
    createRunning(store, "reclaimed")
    await store.claim("reclaimed", "live-host", 100)
    let stopped = true
    const recover = vi.fn(() => stopped)

    const recovery = failInterruptedAgentInvocations(store, {
      before: Date.parse("2026-08-30T11:00:00.000Z"),
      claimLeaseMs: 20,
      recoveryTimeoutMs: 20,
      recover,
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(recover).toHaveBeenCalledOnce()
    stopped = false
    await vi.advanceTimersByTimeAsync(20)

    await expect(recovery).resolves.toBe(0)
    await expect(Promise.resolve(store.get("reclaimed"))).resolves.toMatchObject({ status: "running" })
  })

  it("preserves a claim renewed between the final recovery check and takeover", async () => {
    vi.useFakeTimers()
    const store = createMemoryAgentInvocationStore()
    createRunning(store, "renewed")
    await store.claim("renewed", "stopped-host", 100)
    let recoveries = 0

    const recovery = failInterruptedAgentInvocations(store, {
      before: Date.parse("2026-08-30T11:00:00.000Z"),
      claimLeaseMs: 20,
      recoveryTimeoutMs: 20,
      recover: async () => {
        recoveries += 1
        if (recoveries === 2) await store.claim("renewed", "live-host", 100, { replaceExisting: true })
        return true
      },
    })
    await vi.advanceTimersByTimeAsync(20)

    await expect(recovery).resolves.toBe(0)
    await expect(Promise.resolve(store.get("renewed"))).resolves.toMatchObject({ status: "running" })
  })

  it("excludes provider-owned durable work from process recovery", async () => {
    const store = createMemoryAgentInvocationStore()
    createRunning(store, "host-owned", "host")
    createRunning(store, "provider-owned", "provider")

    await expect(failInterruptedAgentInvocations(store, {
      before: Date.parse("2026-08-30T11:00:00.000Z"),
      recover: invocation => invocation.id === "host-owned",
    })).resolves.toBe(1)
    await expect(Promise.resolve(store.get("provider-owned"))).resolves.toMatchObject({ status: "running" })
  })

  it("preserves Workflow work when the recovery scan does not see its ownership", async () => {
    const store = createMemoryAgentInvocationStore()
    await store.create({ createdAt, executionMode: "workflow", id: "provider-owned", observations: [], status: "running", traceId: "trace", updatedAt: createdAt })
    const page = await store.list({ status: ["running"] })
    vi.spyOn(store, "list").mockResolvedValue({
      ...page,
      invocations: page.invocations.map(invocation => ({ ...invocation, executionMode: undefined })),
    })

    await expect(failInterruptedAgentInvocations(store, {
      before: Date.parse("2026-08-30T11:00:00.000Z"),
      recover: invocation => invocation.executionMode !== "workflow",
    })).resolves.toBe(0)
    expect(await store.getSummary("provider-owned")).toMatchObject({ status: "running" })
    expect(await store.getClaimToken("provider-owned")).toBeUndefined()
  })

  it("rejects repeated recovery cursors before processing the repeated page", async () => {
    const store = createMemoryAgentInvocationStore()
    createRunning(store, "interrupted")
    const invocation = {
      cursor: "interrupted",
      createdAt,
      id: "interrupted",
      status: "running" as const,
      traceId: "trace",
      updatedAt: createdAt,
    }
    const list = vi.spyOn(store, "list").mockResolvedValue({ cursor: "same", invocations: [invocation] })
    const recover = vi.fn(() => true)

    await expect(failInterruptedAgentInvocations(store, {
      before: Date.parse("2026-08-30T11:00:00.000Z"),
      recover,
    })).rejects.toThrow("Agent Invocation listing returned a repeated pagination cursor")
    expect(list).toHaveBeenCalledTimes(2)
    expect(recover).toHaveBeenCalledTimes(2)
    await expect(Promise.resolve(store.get("interrupted"))).resolves.toMatchObject({ status: "failed" })
  })

  it("retries blocked claims before rejecting a repeated recovery cursor", async () => {
    vi.useFakeTimers()
    const store = createMemoryAgentInvocationStore()
    createRunning(store, "interrupted")
    await store.claim("interrupted", "stopped-host", 100)
    const page = await store.list({ status: ["running"] })
    const list = vi.spyOn(store, "list").mockResolvedValue({ ...page, cursor: "same" })
    const recover = vi.fn(() => true)
    const update = vi.spyOn(store, "update")
    const recovery = failInterruptedAgentInvocations(store, {
      before: Date.parse("2026-08-30T11:00:00.000Z"),
      claimLeaseMs: 20,
      recoveryTimeoutMs: 20,
      recover,
    })
    const rejection = expect(recovery).rejects.toThrow("Agent Invocation listing returned a repeated pagination cursor")

    await vi.advanceTimersByTimeAsync(19)
    expect(list).toHaveBeenCalledTimes(2)
    expect(recover).toHaveBeenCalledOnce()
    expect(update).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)

    await rejection
    expect(recover).toHaveBeenCalledTimes(3)
    expect(update).toHaveBeenCalledOnce()
    await expect(Promise.resolve(store.get("interrupted"))).resolves.toMatchObject({ status: "failed" })
  })

  it("summarizes current and stale work", () => {
    expect(summarizeAgentInvocationWorkload([
      { createdAt: "2026-08-30T09:00:00.000Z", status: "running" },
      { createdAt: "2026-08-30T11:00:00.000Z", status: "pending" },
      { createdAt: "2026-08-30T08:00:00.000Z", status: "completed" },
      { createdAt: "2026-08-30T08:00:00.000Z", status: "failed" },
      { createdAt: "2026-08-30T08:00:00.000Z", status: "cancelled" },
    ], Date.parse("2026-08-30T10:00:00.000Z"))).toEqual({
      active: 1,
      completed: 1,
      failed: 1,
      stale: 1,
      total: 5,
    })
  })

  it("rejects repeated invocation workload cursors", async () => {
    const list = vi.fn(async () => ({
      cursor: "same",
      invocations: [],
    }))

    await expect(readAgentInvocationWorkload({ list }, Date.parse("2026-08-30T10:00:00.000Z"))).rejects.toThrow(
      "Agent Invocation listing returned a repeated pagination cursor",
    )
    expect(list).toHaveBeenCalledTimes(3)
  })

  it("reads recent and all active Agent Invocations through the public list interface", async () => {
    const list = vi.fn(async (options = {}) => {
      if (!("status" in options)) {
        return {
          invocations: [
            invocationSummary("current", "pending", "2026-08-30T10:01:00.000Z"),
            invocationSummary("complete", "completed", "2026-08-30T09:50:00.000Z"),
            invocationSummary("failed", "failed", "2026-08-30T09:40:00.000Z"),
            invocationSummary("cancelled", "cancelled", "2026-08-30T09:30:00.000Z"),
          ],
        }
      }

      if (!options.cursor) {
        return {
          cursor: "opaque-next-page",
          invocations: [
            invocationSummary("current", "pending", "2026-08-30T10:01:00.000Z"),
            invocationSummary("stale", "running", "2026-08-30T09:00:00.000Z"),
          ],
        }
      }

      return { invocations: [invocationSummary("older-active", "running", "2026-08-30T10:02:00.000Z")] }
    })

    await expect(readAgentInvocationWorkload({ list }, Date.parse("2026-08-30T10:00:00.000Z"))).resolves.toEqual({
      active: 2,
      completed: 1,
      failed: 1,
      stale: 1,
      total: 6,
    })
    expect(list).toHaveBeenNthCalledWith(1, { limit: 100 })
    expect(list).toHaveBeenNthCalledWith(2, { cursor: undefined, limit: 100, status: ["pending", "running"] })
    expect(list).toHaveBeenNthCalledWith(3, { cursor: "opaque-next-page", limit: 100, status: ["pending", "running"] })
  })

  it("rejects a repeated cursor instead of looping during workload inspection", async () => {
    const invocation = invocationSummary("active", "running", "2026-08-30T10:00:00.000Z")
    const list = vi.fn(async (options = {}) => {
      if (!("status" in options)) return { invocations: [] }
      return { cursor: "same-cursor", invocations: [invocation] }
    })

    await expect(readAgentInvocationWorkload({ list }, Date.parse("2026-08-30T11:00:00.000Z")))
      .rejects.toThrow("repeated pagination cursor")
    expect(list).toHaveBeenCalledTimes(3)
  })

  it("rejects a repeated cursor before recovering the same page twice", async () => {
    const store = createMemoryAgentInvocationStore()
    const invocation = invocationSummary("interrupted", "running", "2026-08-30T10:00:00.000Z")
    const list = vi.spyOn(store, "list").mockResolvedValue({
      cursor: "same-cursor",
      invocations: [invocation],
    })
    const recover = vi.fn(() => true)

    await expect(failInterruptedAgentInvocations(store, {
      before: Date.parse("2026-08-30T11:00:00.000Z"),
      recover,
    })).rejects.toThrow("repeated pagination cursor")
    expect(list).toHaveBeenCalledTimes(2)
    expect(recover).toHaveBeenCalledOnce()
  })

  it("skips getClaimToken for unclaimed recoveries, uses getSummary on blocked retries, and keeps actively claimed runs", async () => {
    vi.useFakeTimers()
    const store = createMemoryAgentInvocationStore()
    for (let i = 0; i < 10; i++) {
      await store.create({
        createdAt,
        id: `stale-${i}`,
        observations: [{ attributes: { data: "x".repeat(1024) }, name: "agent.message.delta", sequence: 1, timestamp: createdAt, type: "run" }],
        status: "running",
        traceId: `trace-${i}`,
        updatedAt: createdAt,
      })
    }
    await store.claim("stale-0", "stopped-host", 100)
    await store.claim("stale-1", "live-host", 100)

    const getSpy = vi.spyOn(store, "get")
    const getSummarySpy = vi.spyOn(store, "getSummary")
    const getClaimTokenSpy = vi.spyOn(store, "getClaimToken")

    const recovery = failInterruptedAgentInvocations(store, {
      before: Date.parse("2026-08-30T11:00:00.000Z"),
      claimLeaseMs: 20,
      recoveryTimeoutMs: 20,
      recover: async (invocation) => {
        if (invocation.id === "stale-1" && getSummarySpy.mock.calls.some(([id]) => id === "stale-1")) {
          await store.claim("stale-1", "live-host", 100, { replaceExisting: true })
        }
        return true
      },
    })
    await vi.advanceTimersByTimeAsync(20)

    await expect(recovery).resolves.toBe(9)
    expect(getSpy).not.toHaveBeenCalled()
    expect(getClaimTokenSpy).toHaveBeenCalledTimes(2)
    expect(await store.getSummary("stale-0")).toMatchObject({ status: "failed" })
    expect(await store.getSummary("stale-1")).toMatchObject({ status: "running" })
  })
})

function invocationSummary(id: string, status: "cancelled" | "completed" | "failed" | "pending" | "running", createdAt: string) {
  return { createdAt, cursor: id, id, status, traceId: id, updatedAt: createdAt }
}
