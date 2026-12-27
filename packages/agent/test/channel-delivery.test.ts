import { describe, expect, it, onTestFinished, vi } from "vitest"

import { activeAgentChannelDelivery, agentChannelDeliveryMessageIdentity, agentChannelDeliveryOwnershipVerifier, agentChannelDeliveryPayloadFingerprint, agentChannelDeliverySourceId, bindAgentChannelDeliveryMessage, bindAgentChannelDeliveryPayload, detachAgentChannelDelivery, openAgentChannelDelivery, readAgentChannelDeliveries, resumeAgentChannelDelivery, resumeAgentChannelDeliveryMessage, resumeAgentChannelDeliveryPayload, resumeWorkflowAgentChannelDelivery, setAgentChannelDeliveryWorkflowResolver, withAgentChannelDeliveryOwnershipVerifier } from "../src/internal/channel-delivery.ts"

import type { Lock, StateAdapter } from "chat"
import type { AgentRuntimeContext } from "../src/types.ts"

describe("Agent Channel delivery source identity", () => {
  it("scopes top-level activity IDs to providers that define them", () => {
    expect(agentChannelDeliverySourceId("teams", { id: "activity-1" })).toBe("activity-1")
    expect(agentChannelDeliverySourceId("discord", { id: "interaction-1" })).toBe("interaction-1")
    expect(agentChannelDeliverySourceId("custom", { id: "resource-1" })).toBeUndefined()
    expect(agentChannelDeliverySourceId("custom", { event: { id: "event-1" }, id: "resource-1" })).toBe("event-1")
  })

  it("gives each Teams edit its own identity", () => {
    const edit = { channelData: { eventType: "editMessage" }, id: "1766459963017", timestamp: "2025-12-23T03:21:02.000Z", type: "messageUpdate" }
    expect(agentChannelDeliverySourceId("teams", edit)).toBe("1766459963017:update:2025-12-23T03:21:02.000Z")
    expect(agentChannelDeliverySourceId("teams", { ...edit, timestamp: "2025-12-23T03:22:40.000Z" })).toBe("1766459963017:update:2025-12-23T03:22:40.000Z")
    expect(agentChannelDeliverySourceId("teams", { ...edit, timestamp: undefined })).toBeUndefined()
  })

  it("fingerprints equivalent provider payloads independently of key order", async () => {
    await expect(agentChannelDeliveryPayloadFingerprint({ event: { id: 7, type: "message" }, team: "one" }))
      .resolves.toBe(await agentChannelDeliveryPayloadFingerprint({ team: "one", event: { type: "message", id: 7 } }))
  })

  it("fingerprints a payload the same on every host locale and keeps English fingerprints", async () => {
    const slack = { event: { channel: "C1", text: "hi", ts: "1.2", type: "message", user: "U1" }, team_id: "T1", type: "event_callback" }
    const teams = { channelData: { tenant: { id: "t" } }, channelId: "msteams", id: "1", localTimestamp: "2026-11-23T11:00:00.000+01:00", locale: "en-US", serviceUrl: "https://smba.trafficmanager.net/emea/", text: "hi", textFormat: "plain", type: "message" }
    const fingerprintIn = async (locale: string, payload: unknown) => {
      const collator = new Intl.Collator(locale)
      const localeCompare = vi.spyOn(String.prototype, "localeCompare").mockImplementation(function (this: string, that: string) {
        return collator.compare(this, that)
      })
      try {
        return await agentChannelDeliveryPayloadFingerprint(payload)
      }
      finally {
        localeCompare.mockRestore()
      }
    }
    expect(await fingerprintIn("en", slack)).toBe("e7c0c61d03ca4194d549dd17dc989b45b5f183f2547ce69264f697c11d35259c")
    expect(await fingerprintIn("en", teams)).toBe("a1f14ea58e09a8b403f7738ff409c890c95d17723cf19182be1594d550c15da0")
    for (const locale of ["cs", "lt", "et"]) {
      expect(await fingerprintIn(locale, slack)).toBe(await fingerprintIn("en", slack))
      expect(await fingerprintIn(locale, teams)).toBe(await fingerprintIn("en", teams))
    }
  })

  it("extracts Telegram message identity separately from provider event identity", () => {
    const payload = { message: { chat: { id: 456 }, message_id: 7 }, update_id: 42 }
    expect(agentChannelDeliverySourceId("telegram", payload)).toBe("42")
    expect(agentChannelDeliveryMessageIdentity("telegram", payload)).toEqual({ messageId: "7", threadId: "telegram:456" })
  })

  it("keeps identical provider event IDs separate across Channels", async () => {
    silenceConsole("info")
    const state = stateAdapter()
    const first = await openAgentChannelDelivery(state, {
      agentName: "support",
      channelId: "telegram-primary",
      provider: "telegram",
      scope: "webhook:support:telegram",
      sourceId: "42",
    })
    const second = await openAgentChannelDelivery(state, {
      agentName: "support",
      channelId: "telegram-secondary",
      provider: "telegram",
      scope: "webhook:support:telegram",
      sourceId: "42",
    })

    expect(second.duplicate).toBe(false)
    expect(second.delivery.id).not.toBe(first.delivery.id)
  })
})

function silenceConsole(method: "error" | "info") {
  const spy = vi.spyOn(console, method).mockImplementation(() => undefined)
  onTestFinished(() => spy.mockRestore())
  return spy
}

function openGithubDelivery(state: StateAdapter, sourceId: string) {
  return openAgentChannelDelivery(state, {
    agentName: "support",
    provider: "github",
    scope: "webhook:support",
    sourceId,
  })
}

function stateAdapter(): StateAdapter {
  const values = new Map<string, unknown>()
  const lists = new Map<string, unknown[]>()
  const locks = new Set<string>()
  const adapter: unknown = {
    acquireLock: async (key: string) => {
      if (locks.has(key)) return null
      locks.add(key)
      return { expiresAt: Date.now() + 5_000, threadId: key, token: key }
    },
    appendToList: async (key: string, value: unknown, options?: { maxLength?: number }) => {
      const list = [...(lists.get(key) || []), value]
      lists.set(key, options?.maxLength ? list.slice(-options.maxLength) : list)
    },
    connect: async () => undefined,
    extendLock: async (lock: Lock) => locks.has(lock.threadId),
    get: async (key: string) => values.get(key) ?? null,
    getList: async (key: string) => [...(lists.get(key) || [])],
    delete: async (key: string) => {
      values.delete(key)
      lists.delete(key)
    },
    releaseLock: async (lock: Lock) => void locks.delete(lock.threadId),
    set: async (key: string, value: unknown) => void values.set(key, value),
    setIfNotExists: async (key: string, value: unknown) => {
      if (values.has(key)) return false
      values.set(key, value)
      return true
    },
  }
  return adapter as StateAdapter
}

describe("Agent Channel delivery journal", () => {
  it("normalizes omitted Workflow capabilities before resuming delivery", async () => {
    silenceConsole("info")
    const state = stateAdapter()
    const delivery = await openAgentChannelDelivery(state, {
      agentName: "support",
      channelId: "telegram",
      provider: "telegram",
      scope: "chat:support:telegram",
      sourceId: "workflow-normalized-capabilities",
    })
    detachAgentChannelDelivery(delivery)
    const { runAgentWorkflowDefinition } = await import("../src/runtime/workflow.ts")
    setAgentChannelDeliveryWorkflowResolver(async (_agent, context) => {
      expect(context.capabilities).toEqual({})
      return await resumeAgentChannelDelivery(state, delivery.delivery.id)
    })

    onTestFinished(() => setAgentChannelDeliveryWorkflowResolver(async () => undefined))
    await expect(runAgentWorkflowDefinition({} as never, {
      id: "workflow-normalized-capabilities",
      name: "support",
      payload: {
        input: {
          context: {
            "vitehub.channelDelivery": {
              channelId: "telegram",
              deliveryId: delivery.delivery.id,
              provider: "telegram",
              state: "chat",
            },
          },
        },
        requestUrl: "https://example.com",
      },
      driver: "cloudflare",
    }, async (_agent, context) => {
      expect(context.capabilities).toEqual({})
      return "completed"
    })).resolves.toBe("completed")
  })

  it.each(["persisted", "missing", "error"] as const)("checks durable Workflow ownership before an active tracker: %s", async (result) => {
    silenceConsole("info")
    const state = stateAdapter()
    const active = await openAgentChannelDelivery(state, {
      agentName: "support",
      channelId: "telegram",
      provider: "telegram",
      scope: "chat:support:telegram",
      sourceId: `workflow-active-${result}`,
    })
    const persisted = { ...active, claimed: true, event: vi.fn(active.event) }
    const failure = new Error("Durable ownership unavailable")
    const resolve = vi.fn(async () => {
      if (result === "error") throw failure
      return result === "persisted" ? persisted : undefined
    })
    setAgentChannelDeliveryWorkflowResolver(resolve)
    onTestFinished(() => {
      detachAgentChannelDelivery(active)
      setAgentChannelDeliveryWorkflowResolver(async () => undefined)
    })
    const resumed = resumeWorkflowAgentChannelDelivery({}, {
      memo: vi.fn(),
      runtime: "unknown",
      waitUntil: vi.fn(),
    }, {
      channelId: "telegram",
      deliveryId: active.delivery.id,
      provider: "telegram",
      state: "chat",
    })
    if (result === "error") await expect(resumed).rejects.toBe(failure)
    else await expect(resumed).resolves.toBe(result === "persisted" ? persisted : active)
    expect(resolve).toHaveBeenCalledOnce()
  })

  it("resumes Workflow custody through the installed host State owner", async () => {
    silenceConsole("info")
    const state = stateAdapter()
    const delivery = await openAgentChannelDelivery(state, {
      agentName: "support",
      channelId: "telegram",
      provider: "telegram",
      scope: "chat:support:telegram",
      sourceId: "workflow-host-state",
    })
    detachAgentChannelDelivery(delivery)
    await import("../src/server/routes.ts")
    const { setAgentChannelDeliveryWorkflowStateResolver } = await import("../src/server/route-handlers.ts")
    setAgentChannelDeliveryWorkflowStateResolver(() => ({ state: () => state }))
    onTestFinished(() => setAgentChannelDeliveryWorkflowStateResolver(() => ({})))
    const resumed = await resumeWorkflowAgentChannelDelivery({}, {
      request: new Request("https://example.com"),
      runtime: "unknown",
      runtimeConfig: {},
    } as never, {
      channelId: "telegram",
      deliveryId: delivery.delivery.id,
      provider: "telegram",
      state: "chat",
    })

    expect(resumed?.delivery.id).toBe(delivery.delivery.id)
  })

  it("keeps provider retries on one durable, inspectable timeline", async () => {
    silenceConsole("info")
    const state = stateAdapter()
    const input = {
      agentName: "support",
      channelId: "discord",
      provider: "discord",
      scope: "channel:42",
      sourceId: "message:7",
    }

    const first = await openAgentChannelDelivery(state, input)
    await first.event({ runId: "run:7", type: "invocation.started" })
    const retry = await openAgentChannelDelivery(state, input)
    await retry.event({ attempt: 2, error: "provider unavailable", type: "retrying" })
    const resumed = await resumeAgentChannelDelivery(state, first.delivery.id)
    await resumed?.event({ messageId: "reply:9", type: "outbound.completed" })
    await resumed?.event({ type: "completed" })

    expect(retry.duplicate).toBe(true)
    expect(retry.delivery.id).toBe(first.delivery.id)
    await expect(readAgentChannelDeliveries(state)).resolves.toEqual([
      expect.objectContaining({
        agentName: "support",
        id: first.delivery.id,
        provider: "discord",
        sourceId: "message:7",
        events: expect.arrayContaining([
          expect.objectContaining({ type: "received" }),
          expect.objectContaining({ type: "duplicate" }),
          expect.objectContaining({ attempt: 2, type: "retrying" }),
          expect.objectContaining({ messageId: "reply:9", type: "outbound.completed" }),
          expect.objectContaining({ type: "completed" }),
        ]),
      }),
    ])
  })

  it("surfaces a failed delivery without persisting message content", async () => {
    silenceConsole("info")
    const state = stateAdapter()
    const delivery = await openAgentChannelDelivery(state, {
      agentName: "support",
      provider: "github",
      scope: "webhook:support:github",
      sourceId: "delivery-9",
    })

    await delivery.event({ error: "signature mismatch", type: "rejected" })

    await expect(readAgentChannelDeliveries(state)).resolves.toEqual([
      expect.objectContaining({
        status: "rejected",
        events: expect.arrayContaining([expect.objectContaining({ error: "signature mismatch", type: "rejected" })]),
      }),
    ])
  })

  it("emits a structured fallback when the durable journal cannot write", async () => {
    const error = silenceConsole("error")
    const state = stateAdapter()
    const appendToList = state.appendToList.bind(state)
    state.appendToList = async (key, value, options) => {
      if (key.endsWith(":events")) throw new Error("state unavailable")
      return await appendToList(key, value, options)
    }

    await expect(openAgentChannelDelivery(state, {
      agentName: "support",
      provider: "telegram",
      scope: "chat:support:telegram",
      sourceId: "update-10",
    })).rejects.toThrow("state unavailable")
    expect(error.mock.calls.map(([entry]) => String(entry)).join("\n")).toContain('"event":"journal.failed"')
  })

  it("does not renew a journal lock it took less than 10 seconds ago", async () => {
    silenceConsole("info")
    const state = stateAdapter()
    const extendLock = vi.spyOn(state, "extendLock")
    const delivery = await openGithubDelivery(state, "fresh-lock")
    await delivery.event({ type: "completed" })

    expect(extendLock).not.toHaveBeenCalled()
  })

  it("stops a journal write when a store slower than 10 seconds lost the lock", async () => {
    silenceConsole("error")
    const state = stateAdapter()
    const now = vi.spyOn(Date, "now")
    const getList = state.getList.bind(state)
    state.getList = async <T>(key: string) => {
      now.mockReturnValue(Date.now() + 11_000)
      return await getList<T>(key)
    }
    state.extendLock = async () => false

    await expect(openGithubDelivery(state, "slow-store"))
      .rejects.toThrow("Lost ownership of the Agent Channel delivery journal lock.")
    expect(await getList("deliveries:index")).toEqual([])
    now.mockRestore()
  })

  it("preserves committed journal success when lock cleanup fails", async () => {
    const error = silenceConsole("error")
    silenceConsole("info")
    const state = stateAdapter()
    state.releaseLock = async () => {
      throw new Error("lock cleanup unavailable")
    }

    const delivery = await openGithubDelivery(state, "release-failure")

    expect(delivery.delivery.sourceId).toBe("release-failure")
    expect(error.mock.calls.map(([entry]) => String(entry)).join("\n")).toContain('"event":"journal.lock-release.failed"')
    await expect(readAgentChannelDeliveries(state)).resolves.toEqual([
      expect.objectContaining({ sourceId: "release-failure", status: "received" }),
    ])
  })

  it("reconciles inspection after an event append outlives its record write", async () => {
    const error = silenceConsole("error")
    silenceConsole("info")
    const state = stateAdapter()
    const set = state.set.bind(state)
    let failRecordWrite = false
    state.set = async (key, value, ttlMs) => {
      if (failRecordWrite && key.startsWith("deliveries:source:")) {
        failRecordWrite = false
        throw new Error("record unavailable")
      }
      await set(key, value, ttlMs)
    }
    const delivery = await openGithubDelivery(state, "partial-terminal")

    failRecordWrite = true
    await expect(delivery.event({ type: "completed" })).rejects.toThrow("record unavailable")

    await expect(readAgentChannelDeliveries(state)).resolves.toEqual([
      expect.objectContaining({ status: "completed" }),
    ])
    expect(error.mock.calls.map(([entry]) => String(entry)).join("\n")).toContain('"event":"journal.failed"')
  })

  it("repairs the inspection index after a partially failed open", async () => {
    silenceConsole("info")
    const state = stateAdapter()
    const appendToList = state.appendToList.bind(state)
    let failIndex = true
    state.appendToList = async (key, value, options) => {
      if (key === "deliveries:index" && failIndex) {
        failIndex = false
        throw new Error("index unavailable")
      }
      await appendToList(key, value, options)
    }
    const input = { agentName: "support", provider: "github", scope: "webhook:support", sourceId: "delivery-10" }

    await expect(openAgentChannelDelivery(state, input)).rejects.toThrow("index unavailable")
    const reopened = await openAgentChannelDelivery(state, input)

    expect(reopened.duplicate).toBe(true)
    await expect(readAgentChannelDeliveries(state)).resolves.toEqual([
      expect.objectContaining({ id: reopened.delivery.id, sourceId: "delivery-10" }),
    ])
  })

  it("bounds event-history reads before applying the inspection limit", async () => {
    silenceConsole("info")
    const state = stateAdapter()
    for (const sourceId of ["one", "two", "three"]) {
      await openGithubDelivery(state, sourceId)
    }
    const getList = vi.spyOn(state, "getList")

    await expect(readAgentChannelDeliveries(state, 1)).resolves.toHaveLength(1)

    expect(getList.mock.calls.filter(([key]) => String(key).endsWith(":events"))).toHaveLength(1)
  })

  it("bounds the inspection index by admissions without rewriting lifecycle updates", async () => {
    silenceConsole("info")
    const state = stateAdapter()
    const first = await openGithubDelivery(state, "delivery-0")
    let secondId: string | undefined
    for (let index = 1; index < 10_000; index++) {
      const delivery = await openGithubDelivery(state, `delivery-${index}`)
      if (index === 1) secondId = delivery.delivery.id
    }

    await first.event({ type: "accepted" })
    await state.delete("deliveries:index:trim")
    const newest = await openGithubDelivery(state, "delivery-10000")
    const ids = await state.getList<string>("deliveries:index")

    expect(ids).toHaveLength(10_000)
    expect(new Set(ids)).toHaveLength(10_000)
    expect(ids).not.toContain(first.delivery.id)
    expect(ids?.at(0)).toBe(secondId)
    expect(ids?.at(-1)).toBe(newest.delivery.id)
  }, 10_000)

  it("deletes the records of a delivery that leaves the index", async () => {
    silenceConsole("info")
    const state = stateAdapter()
    const input = { agentName: "support", provider: "github", scope: "webhook:support" }
    const first = await openAgentChannelDelivery(state, { ...input, sourceId: "delivery-0" })
    await first.event({ type: "completed" })
    await bindAgentChannelDeliveryMessage(state, first, "github", "pr", "1")
    await bindAgentChannelDeliveryPayload(state, first, "github", ["old", "shared"])
    let second: Awaited<ReturnType<typeof openAgentChannelDelivery>> | undefined
    for (let index = 1; index < 10_000; index++) {
      const delivery = await openAgentChannelDelivery(state, { ...input, sourceId: `delivery-${index}` })
      if (index === 1) second = delivery
    }
    await bindAgentChannelDeliveryPayload(state, second!, "github", ["shared"])
    await state.delete("deliveries:index:trim")
    await openAgentChannelDelivery(state, { ...input, sourceId: "delivery-10000" })

    expect(await state.get("deliveries:message:github%3Apr%3A1")).toBeNull()
    expect(await state.get("deliveries:payload:github%3Aold")).toBeNull()
    expect(await state.get("deliveries:payload:github%3Ashared")).toBe(second!.delivery.id)
    expect(await state.getList(`deliveries:${first.delivery.id}:aliases`)).toEqual([])
    expect(await state.getList("deliveries:index")).not.toContain(first.delivery.id)
    expect(await state.get(`deliveries:${first.delivery.id}`)).toBeNull()
    expect(await state.getList(`deliveries:${first.delivery.id}:events`)).toEqual([])
    expect(await resumeAgentChannelDelivery(state, first.delivery.id)).toBeUndefined()
    expect(await state.get(`deliveries:${second!.delivery.id}`)).toMatchObject({ id: second!.delivery.id })
    expect((await openAgentChannelDelivery(state, { ...input, sourceId: "delivery-0" })).duplicate).toBe(false)
  }, 20_000)

  it("preserves a delivery re-admitted during overflow cleanup", async () => {
    silenceConsole("info")
    const state = stateAdapter()
    const input = { agentName: "support", provider: "github", scope: "webhook:support", sourceId: "concurrent-oldest" }
    const oldest = await openAgentChannelDelivery(state, input)
    for (let index = 1; index < 10_000; index++) {
      await state.appendToList("deliveries:index", `filler-${index}`)
    }
    const appendToList = state.appendToList.bind(state)
    let retry: Awaited<ReturnType<typeof openAgentChannelDelivery>> | undefined
    state.appendToList = async (key, value, options) => {
      await appendToList(key, value, options)
      if (key === "deliveries:index" && options?.maxLength && !retry) {
        state.appendToList = appendToList
        retry = await openAgentChannelDelivery(state, input)
      }
    }

    await state.delete("deliveries:index:trim")

    await openAgentChannelDelivery(state, { ...input, sourceId: "overflow" })

    expect(retry?.duplicate).toBe(true)
    expect(await state.getList("deliveries:index")).toContain(oldest.delivery.id)
    expect(await resumeAgentChannelDelivery(state, oldest.delivery.id)).toBeDefined()
    expect(await state.getList(`deliveries:${oldest.delivery.id}:events`)).toEqual([
      expect.objectContaining({ type: "received" }),
      expect.objectContaining({ type: "duplicate" }),
    ])
    expect((await openAgentChannelDelivery(state, input)).delivery.id).toBe(oldest.delivery.id)
  })

  it("keeps a re-admitted delivery when the trim's lock on it expired", async () => {
    silenceConsole("info")
    const state = stateAdapter()
    const input = { agentName: "support", provider: "github", scope: "webhook:support", sourceId: "expired-oldest" }
    const oldest = await openAgentChannelDelivery(state, input)
    for (let index = 1; index < 10_000; index++) {
      await state.appendToList("deliveries:index", `filler-${index}`)
    }
    const lockKey = `deliveries:${oldest.delivery.id}:journal-lock`
    const recordKey = `deliveries:${oldest.delivery.id}`
    const acquireLock = state.acquireLock.bind(state)
    const get = state.get.bind(state)
    const getList = state.getList.bind(state)
    let trimHoldsOldest = false
    let retried = false
    let retry: Awaited<ReturnType<typeof openAgentChannelDelivery>> | undefined
    state.acquireLock = async (threadId, ttlMs) => {
      const lock = await acquireLock(threadId, ttlMs)
      if (threadId === lockKey && lock) trimHoldsOldest = true
      return lock
    }
    state.get = async <T>(key: string) => {
      const snapshot = await get<T>(key)
      if (key === recordKey && trimHoldsOldest && !retried) {
        retried = true
        await state.releaseLock({ expiresAt: 0, threadId: lockKey, token: lockKey })
        retry = await openAgentChannelDelivery(state, input)
      }
      return snapshot
    }
    await state.delete("deliveries:index:trim")

    await openAgentChannelDelivery(state, { ...input, sourceId: "overflow" })

    expect(retry?.duplicate).toBe(true)
    expect(await getList("deliveries:index")).toContain(oldest.delivery.id)
    expect(await resumeAgentChannelDelivery(state, oldest.delivery.id)).toBeDefined()
    expect(await getList(`deliveries:${oldest.delivery.id}:events`)).toEqual([
      expect.objectContaining({ type: "received" }),
      expect.objectContaining({ type: "duplicate" }),
    ])
  })

  it("reads the full inspection index once per trim, not on every admission", async () => {
    silenceConsole("info")
    const state = stateAdapter()
    for (let index = 0; index < 10_000; index++) {
      await state.appendToList("deliveries:index", `filler-${index}`)
    }
    const getList = vi.spyOn(state, "getList")
    for (let index = 0; index < 100; index++) {
      await openGithubDelivery(state, `delivery-${index}`)
    }

    expect(getList.mock.calls.filter(([key]) => key === "deliveries:index")).toHaveLength(1)
  })

  it("skips a trimmed delivery locked by an active worker without blocking or deleting it", async () => {
    silenceConsole("info")
    const state = stateAdapter()
    const input = { agentName: "support", provider: "github", scope: "webhook:support" }
    const locked = await openAgentChannelDelivery(state, { ...input, sourceId: "locked-oldest" })
    const unlocked = await openAgentChannelDelivery(state, { ...input, sourceId: "unlocked-second" })
    for (let index = 2; index < 10_001; index++) {
      await state.appendToList("deliveries:index", `filler-${index}`)
    }
    const heldLock = await state.acquireLock(`deliveries:${locked.delivery.id}:journal-lock`, 30_000)
    expect(heldLock).not.toBeNull()
    await state.delete("deliveries:index:trim")

    await openAgentChannelDelivery(state, { ...input, sourceId: "overflow" })

    expect(await state.get(`deliveries:${locked.delivery.id}`)).toMatchObject({ id: locked.delivery.id })
    expect(await state.getList(`deliveries:${locked.delivery.id}:events`)).toHaveLength(1)
    expect(await state.get(`deliveries:${unlocked.delivery.id}`)).toBeNull()
    await state.releaseLock(heldLock!)
  })

  it("offloads trim cleanup through waitUntil when provided and awaits it when omitted", async () => {
    silenceConsole("info")
    const state = stateAdapter()
    const input = { agentName: "support", provider: "github", scope: "webhook:support" }
    const oldest = await openAgentChannelDelivery(state, { ...input, sourceId: "waituntil-oldest" })
    for (let index = 1; index < 10_000; index++) {
      await state.appendToList("deliveries:index", `filler-${index}`)
    }
    let releaseDelete!: () => void
    const deleteGate = new Promise<void>((resolve) => { releaseDelete = resolve })
    const deleteRecord = state.delete.bind(state)
    state.delete = async (key) => {
      if (key === `deliveries:${oldest.delivery.id}`) await deleteGate
      await deleteRecord(key)
    }
    const background: Promise<unknown>[] = []
    await state.delete("deliveries:index:trim")

    await openAgentChannelDelivery(state, { ...input, sourceId: "overflow-bg" }, { waitUntil: (promise) => { background.push(promise) } })

    expect(background).toHaveLength(1)
    expect(await state.get(`deliveries:${oldest.delivery.id}`)).toMatchObject({ id: oldest.delivery.id })
    releaseDelete()
    await Promise.all(background)
    expect(await state.get(`deliveries:${oldest.delivery.id}`)).toBeNull()
  })

  it("skips redundant record, event, and source calls on a new delivery admission", async () => {
    silenceConsole("info")
    const state = stateAdapter()
    await state.set("deliveries:index:trim", "active")
    const get = vi.spyOn(state, "get")
    const getList = vi.spyOn(state, "getList")
    const set = vi.spyOn(state, "set")

    const delivery = await openGithubDelivery(state, "fast-path-new")

    expect(delivery.duplicate).toBe(false)
    expect(get).not.toHaveBeenCalled()
    expect(getList).not.toHaveBeenCalled()
    expect(set).not.toHaveBeenCalled()
    await expect(readAgentChannelDeliveries(state)).resolves.toEqual([
      expect.objectContaining({ id: delivery.delivery.id, sourceId: "fast-path-new", status: "received" }),
    ])
  })

  it("reads deliveries in bounded parallel batches preserving order and scope filtering", async () => {
    silenceConsole("info")
    const state = stateAdapter()
    await state.set("deliveries:index:trim", "active")
    for (let index = 0; index < 25; index++) {
      await openAgentChannelDelivery(state, {
        agentName: "support",
        provider: "github",
        scope: index % 2 === 0 ? "webhook:alpha" : "webhook:beta",
        sourceId: `item-${index}`,
      })
    }
    const getList = vi.spyOn(state, "getList")

    const alpha = await readAgentChannelDeliveries(state, 5, "webhook:alpha")

    expect(alpha.map((entry) => entry.sourceId)).toEqual(["item-24", "item-22", "item-20", "item-18", "item-16"])
    expect(getList.mock.calls.filter(([key]) => String(key).endsWith(":events"))).toHaveLength(5)
  })

  it("serializes concurrent same-process delivery events without timer polling", async () => {
    silenceConsole("info")
    vi.useFakeTimers()
    try {
      const state = stateAdapter()
      const delivery = await openGithubDelivery(state, "concurrent-events")

      await Promise.all([
        delivery.event({ type: "invocation.failed", error: "timeout" }),
        delivery.event({ type: "outbound.failed", error: "timeout" }),
        delivery.event({ type: "failed", error: "timeout" }),
      ])

      const [inspected] = await readAgentChannelDeliveries(state)
      expect(inspected?.events.map((entry) => entry.type)).toEqual(["received", "invocation.failed", "outbound.failed", "failed"])
    } finally {
      vi.useRealTimers()
    }
  })

  it("trims the index after overlapping admissions", async () => {
    silenceConsole("info")
    const state = stateAdapter()
    const input = { agentName: "support", provider: "github", scope: "webhook:support" }
    for (let index = 0; index < 10_000; index++) {
      await state.appendToList("deliveries:index", `filler-${index}`)
    }
    await Promise.all(Array.from({ length: 50 }, (_, index) => openAgentChannelDelivery(state, { ...input, sourceId: `overlap-${index}` })))
    await state.delete("deliveries:index:trim")
    await openAgentChannelDelivery(state, { ...input, sourceId: "after-overlap" })

    expect(await state.getList("deliveries:index")).toHaveLength(10_000)
  })

  it("de-duplicates concurrent admission references during inspection", async () => {
    silenceConsole("info")
    const state = stateAdapter()
    const appendToList = state.appendToList.bind(state)
    state.appendToList = async (key, value, options) => {
      await appendToList(key, value, options)
      if (key === "deliveries:index") await appendToList(key, value, options)
    }
    const delivery = await openGithubDelivery(state, "duplicate-index")

    await expect(readAgentChannelDeliveries(state)).resolves.toEqual([
      expect.objectContaining({ id: delivery.delivery.id }),
    ])
  })

  it("keeps a retried oldest timeline discoverable through admission overflow", async () => {
    silenceConsole("info")
    const state = stateAdapter()
    const input = { agentName: "support", provider: "github", scope: "webhook:support", sourceId: "oldest-retry" }
    const oldest = await openAgentChannelDelivery(state, input)
    for (let index = 1; index < 10_000; index++) {
      await openAgentChannelDelivery(state, { ...input, sourceId: `overflow-${index}` })
    }

    await openAgentChannelDelivery(state, input)
    await state.delete("deliveries:index:trim")
    await openAgentChannelDelivery(state, { ...input, sourceId: "overflow-10000" })

    await expect(readAgentChannelDeliveries(state, 10_000)).resolves.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: oldest.delivery.id })]),
    )
  }, 10_000)

  it("keeps terminal settlement when a delayed queued event arrives", async () => {
    silenceConsole("info")
    const state = stateAdapter()
    const delivery = await openAgentChannelDelivery(state, { agentName: "support", provider: "discord", scope: "chat:support", sourceId: "message-11" })

    await delivery.event({ type: "completed" })
    await delivery.event({ type: "queued" })

    await expect(readAgentChannelDeliveries(state)).resolves.toEqual([
      expect.objectContaining({ status: "completed" }),
    ])
  })

  it("preserves terminal status after duplicate admissions truncate event history", async () => {
    silenceConsole("info")
    const state = stateAdapter()
    const input = { agentName: "support", provider: "github", scope: "webhook:support", sourceId: "completed-duplicate" }
    const delivery = await openAgentChannelDelivery(state, input)
    await delivery.event({ type: "completed" })

    for (let index = 0; index < 256; index++) await openAgentChannelDelivery(state, input)

    const [inspection] = await readAgentChannelDeliveries(state)
    expect(inspection?.events).toHaveLength(256)
    expect(inspection?.events.some(event => event.type === "completed")).toBe(false)
    expect(inspection?.status).toBe("completed")
  })

  it("initializes persisted status from legacy history before appending", async () => {
    silenceConsole("info")
    const state = stateAdapter()
    const input = { agentName: "support", provider: "github", scope: "webhook:support", sourceId: "legacy-completed" }
    const delivery = await openAgentChannelDelivery(state, input)
    await delivery.event({ type: "completed" })
    const recordKey = `deliveries:${delivery.delivery.id}`
    const sourceKey = `deliveries:source:${encodeURIComponent(`${input.provider}:${input.scope}:${input.sourceId}`)}`
    const stored = await state.get<Record<string, unknown>>(recordKey)
    const { journalRetrySignaled: _journalRetrySignaled, journalStatus: _journalStatus, ...legacy } = stored || {}
    await state.set(recordKey, legacy)
    await state.set(sourceKey, legacy)

    await openAgentChannelDelivery(state, input)

    await expect(readAgentChannelDeliveries(state)).resolves.toEqual([
      expect.objectContaining({ status: "completed" }),
    ])
  })

  it.each([
    [["rejected", "accepted", "duplicate"], "rejected"],
    [["rejected", "accepted", "duplicate", "received"], "rejected"],
    [["completed", "invocation.started", "duplicate", "queued"], "completed"],
  ] as const)("does not replay applied events after a duplicate: %j", async (types, status) => {
    silenceConsole("info")
    const state = stateAdapter()
    const delivery = await openGithubDelivery(state, `replay-${types.join("-")}`)
    for (const type of types) await delivery.event({ type })

    await expect(readAgentChannelDeliveries(state)).resolves.toEqual([expect.objectContaining({ status })])
  })

  it("keeps the status of trimmed events when later events replay", async () => {
    silenceConsole("info")
    const state = stateAdapter()
    const delivery = await openGithubDelivery(state, "replay-trimmed")
    await delivery.event({ type: "rejected" })
    await delivery.event({ type: "accepted" })
    for (let index = 0; index < 300; index++) await delivery.event({ type: "duplicate" })
    await delivery.event({ type: "queued" })

    const [inspection] = await readAgentChannelDeliveries(state)
    expect(inspection?.events.some(event => event.type === "rejected")).toBe(false)
    expect(inspection?.status).toBe("rejected")
  })

  it("does not let a stale tracker overwrite newer terminal status", async () => {
    silenceConsole("info")
    const state = stateAdapter()
    const delivery = await openGithubDelivery(state, "concurrent-completed")
    const stale = await resumeAgentChannelDelivery(state, delivery.delivery.id)

    await delivery.event({ type: "completed" })
    await stale?.event({ type: "outbound.completed" })

    await expect(readAgentChannelDeliveries(state)).resolves.toEqual([
      expect.objectContaining({ status: "completed" }),
    ])
  })

  it("lets a reopened attempt replace a recoverable terminal status", async () => {
    silenceConsole("info")
    const state = stateAdapter()
    const input = { agentName: "support", provider: "github", scope: "webhook:support", sourceId: "delivery-retry" }
    const first = await openAgentChannelDelivery(state, input)
    await first.event({ type: "rejected" })
    const retry = await openAgentChannelDelivery(state, input)
    await retry.event({ type: "accepted" })
    await retry.event({ type: "completed" })

    await expect(readAgentChannelDeliveries(state)).resolves.toEqual([
      expect.objectContaining({ status: "completed" }),
    ])
  })

  it("lets a new Workflow attempt replace a transient terminal failure", async () => {
    silenceConsole("info")
    const state = stateAdapter()
    const delivery = await openAgentChannelDelivery(state, { agentName: "support", provider: "telegram", scope: "chat:support", sourceId: "workflow-retry" })
    await delivery.event({ type: "invocation.started" })
    await delivery.event({ type: "failed" })
    await delivery.event({ type: "invocation.started" })
    await delivery.event({ type: "completed" })

    await expect(readAgentChannelDeliveries(state)).resolves.toEqual([
      expect.objectContaining({ status: "completed" }),
    ])
  })

  it.each(["completed", "rejected"] as const)("keeps %s terminal when an unmarked Workflow attempt arrives", async (terminal) => {
    silenceConsole("info")
    const state = stateAdapter()
    const delivery = await openAgentChannelDelivery(state, { agentName: "support", provider: "telegram", scope: "chat:support", sourceId: `workflow-${terminal}` })
    await delivery.event({ type: terminal })
    await delivery.event({ type: "invocation.started" })

    await expect(readAgentChannelDeliveries(state)).resolves.toEqual([
      expect.objectContaining({ status: terminal }),
    ])
  })

  it("does not retain a duplicate tracker after terminal settlement", async () => {
    silenceConsole("info")
    const state = stateAdapter()
    const input = { agentName: "support", provider: "github", scope: "webhook:support", sourceId: "delivery-terminal" }
    const first = await openAgentChannelDelivery(state, input)
    await first.event({ type: "completed" })

    const duplicate = await openAgentChannelDelivery(state, input)

    expect(duplicate.duplicate).toBe(true)
    expect(activeAgentChannelDelivery(first.delivery.id)).toBeUndefined()
  })

  it("does not retain a tracker when terminal evidence cannot be written", async () => {
    silenceConsole("info")
    silenceConsole("error")
    const state = stateAdapter()
    const delivery = await openGithubDelivery(state, "terminal-write-failure")
    state.appendToList = async () => { throw new Error("state unavailable") }

    await expect(delivery.event({ type: "completed" })).rejects.toThrow("state unavailable")

    expect(activeAgentChannelDelivery(delivery.delivery.id)).toBeUndefined()
  })

  it("does not duplicate terminal evidence when a committed write reports failure", async () => {
    silenceConsole("info")
    silenceConsole("error")
    const state = stateAdapter()
    const delivery = await openGithubDelivery(state, "ambiguous-terminal-write")
    const appendToList = state.appendToList.bind(state)
    let reportFailure = true
    state.appendToList = async (key, value, options) => {
      await appendToList(key, value, options)
      if (reportFailure && key.endsWith(":events")) {
        reportFailure = false
        throw new Error("response unavailable")
      }
    }

    await expect(delivery.event({ runId: "run-1", type: "completed" })).rejects.toThrow("response unavailable")
    await expect(delivery.event({ runId: "run-1", type: "completed" })).resolves.toMatchObject({ runId: "run-1", type: "completed" })

    const deliveries = await readAgentChannelDeliveries(state)
    expect(deliveries).toEqual([expect.objectContaining({ status: "completed" })])
    expect(deliveries[0]?.events.filter((event) => event.runId === "run-1" && event.type === "completed")).toHaveLength(1)
  })

  it("detaches process-local custody after durable handoff", async () => {
    silenceConsole("info")
    const delivery = await openAgentChannelDelivery(stateAdapter(), {
      agentName: "support",
      provider: "telegram",
      scope: "channel:support:telegram",
      sourceId: "update-handoff",
    })

    detachAgentChannelDelivery(delivery)

    expect(activeAgentChannelDelivery(delivery.delivery.id)).toBeUndefined()
  })

  it("resumes provider-event custody through a durable message alias", async () => {
    silenceConsole("info")
    const state = stateAdapter()
    const delivery = await openAgentChannelDelivery(state, {
      agentName: "support",
      provider: "telegram",
      scope: "channel:support:telegram",
      sourceId: "update-42",
    })
    await bindAgentChannelDeliveryMessage(state, delivery, "telegram", "telegram:456", "7")

    const resumed = await resumeAgentChannelDeliveryMessage(state, "telegram", "telegram:456", "7")

    expect(resumed?.delivery.id).toBe(delivery.delivery.id)
  })

  it("resumes custom-provider custody through a durable payload alias", async () => {
    silenceConsole("info")
    const state = stateAdapter()
    const payload = { custom: { message: "opaque", thread: 9 } }
    const fingerprint = await agentChannelDeliveryPayloadFingerprint(payload)
    const delivery = await openAgentChannelDelivery(state, {
      agentName: "support",
      provider: "custom",
      scope: "channel:support:custom",
      sourceId: "provider-event-9",
    })
    await bindAgentChannelDeliveryPayload(state, delivery, "custom", [fingerprint!])

    const resumed = await resumeAgentChannelDeliveryPayload(state, "custom", [(await agentChannelDeliveryPayloadFingerprint({ custom: { thread: 9, message: "opaque" } }))!])

    expect(resumed?.delivery.id).toBe(delivery.delivery.id)
  })

  it("batches readAgentChannelDeliveries via getMany and getLists when supported", async () => {
    silenceConsole("info")
    const base = stateAdapter()
    for (let index = 0; index < 12; index++) {
      const opened = await openAgentChannelDelivery(base, {
        agentName: "support",
        provider: "github",
        scope: index % 2 === 0 ? "webhook:support:a" : "webhook:support:b",
        sourceId: `src-${index}`,
      })
      await opened.event({ type: "completed" })
    }
    const getMany = vi.fn(async (keys: readonly string[]) => await Promise.all(keys.map(key => base.get(key))))
    const getLists = vi.fn(async (keys: readonly string[]) => await Promise.all(keys.map(key => base.getList(key))))
    let directGetCalls = 0
    let directGetListCalls = 0
    const deliveries = await readAgentChannelDeliveries(
      {
        get: async <T = unknown>(key: string) => {
          directGetCalls += 1
          return await base.get<T>(key)
        },
        getList: async <T = unknown>(key: string) => {
          directGetListCalls += 1
          return await base.getList<T>(key)
        },
        getMany,
        getLists,
      },
      4,
      "webhook:support:a",
    )

    expect(deliveries.map(entry => entry.sourceId)).toEqual(["src-10", "src-8", "src-6", "src-4"])
    expect(deliveries.every(entry => entry.status === "completed" && entry.events.length === 2)).toBe(true)
    expect(getMany).toHaveBeenCalledOnce()
    expect(getLists).toHaveBeenCalledOnce()
    expect(getLists.mock.calls[0]?.[0]).toHaveLength(4)
    expect(directGetCalls).toBe(0)
    expect(directGetListCalls).toBe(1)
  })

  it("falls back to bounded parallel reads when a custom StateAdapter lacks getMany and getLists", async () => {
    silenceConsole("info")
    const base = stateAdapter()
    for (let index = 0; index < 20; index++) {
      const opened = await openGithubDelivery(base, `fallback-${index}`)
      await opened.event({ type: "completed" })
    }
    let inFlight = 0
    let maxInFlight = 0
    const trackedState = {
      async get<T = unknown>(key: string): Promise<T | null> {
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise(resolve => setTimeout(resolve, 2))
        try { return await base.get<T>(key) }
        finally { inFlight -= 1 }
      },
      async getList<T = unknown>(key: string): Promise<T[]> {
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise(resolve => setTimeout(resolve, 2))
        try { return await base.getList<T>(key) }
        finally { inFlight -= 1 }
      },
    }

    const deliveries = await readAgentChannelDeliveries(trackedState, 15)
    expect(deliveries.map(entry => entry.sourceId)).toEqual(Array.from({ length: 15 }, (_, index) => `fallback-${19 - index}`))
    expect(deliveries.every(entry => entry.status === "completed")).toBe(true)
    expect(maxInFlight).toBeGreaterThan(1)
    expect(maxInFlight).toBeLessThanOrEqual(8)
  })
})

describe("Agent Channel delivery ownership verifier", () => {
  it("ignores a verifier installed under a global symbol", () => {
    const runtime = { [Symbol.for("vitehub.agent.channel-delivery-ownership-verifier")]: vi.fn() }

    expect(agentChannelDeliveryOwnershipVerifier(runtime as never)).toBeUndefined()
  })

  it("keeps the installed verifier when the runtime context is copied", () => {
    const verify = vi.fn(async () => {})
    const runtimeContext: AgentRuntimeContext = { memo: (_key, create) => create(), runtime: "unknown", waitUntil: vi.fn() }
    const runtime = withAgentChannelDeliveryOwnershipVerifier(runtimeContext, verify)

    expect(agentChannelDeliveryOwnershipVerifier({ ...runtime })).toBe(verify)
  })
})
