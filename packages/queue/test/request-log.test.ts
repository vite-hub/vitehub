import { afterAll, beforeEach, expect, it, vi } from "vitest"

import { enableViteHubTestMode } from "@vite-hub/runtime/internal/test-mode-setup"

import { runWithQueueRuntimeEvent, setQueueRuntimeConfig, setQueueRuntimeRegistry } from "../src/internal/runtime/state.ts"
import { createVercelQueueClient } from "../src/providers/vercel.ts"
import { namedQueueHandle } from "../src/runtime/client.ts"
import type { VercelQueueBatchSendResult } from "../src/types.ts"

const mode = enableViteHubTestMode()

function requestEvent() {
  const log = { set: vi.fn(), warn: vi.fn(), error: vi.fn() }
  const pending: Promise<unknown>[] = []
  const req = Object.assign(new Request("https://shop.example/orders", { method: "POST" }), { context: { log } })
  return { event: { req, waitUntil: (promise: Promise<unknown>) => pending.push(promise) }, log, pending }
}

beforeEach(async () => {
  await mode.reset()
  enableViteHubTestMode()
  setQueueRuntimeConfig({ driver: "local" }, vi.fn())
  setQueueRuntimeRegistry({ welcome: async () => ({ run: vi.fn() }) })
})

it.each(["mixed", "unknown"] as const)("records accepted Vercel jobs and reports the failed ones (%s outcomes)", async (outcomes) => {
  Reflect.deleteProperty(globalThis, Symbol.for("vitehub.test"))
  const { event, log } = requestEvent()
  const results = [
    { status: "sent", messageId: "message-0" },
    { status: "failed", error: "Unavailable", retryable: true, statusCode: 503 },
    { status: "deferred", messageId: null },
  ] satisfies VercelQueueBatchSendResult[]
  const failure = new Error("Unavailable")
  const client = await createVercelQueueClient({
    driver: "vercel",
    topic: "welcome",
    client: {
      handleCallback: vi.fn(),
      send: vi.fn(),
      sendBatch: async () => {
        if (outcomes === "unknown") throw failure
        return results
      },
    },
  })
  setQueueRuntimeConfig({ driver: "vercel" }, () => client)

  const [error, sent] = await runWithQueueRuntimeEvent(event, () => namedQueueHandle("welcome").sendBatch(results.map(() => ({ payload: {} }))))

  if (outcomes === "mixed") {
    expect(error).toBeUndefined()
    expect(sent).toMatchObject({ errors: [{ code: "QUEUE_PROVIDER_FAILED", index: 1 }], sent: [{ index: 0, messageId: "message-0" }, { index: 2 }] })
    expect(log.set.mock.calls).toEqual([[{ queue: { enqueued: 2, jobIds: ["message-0"] } }]])
  }
  else {
    expect(sent).toBeUndefined()
    expect(error?.code).toBe("QUEUE_PROVIDER_FAILED")
    expect(error?.cause).toBe(failure)
    expect(log.set).not.toHaveBeenCalled()
  }
})

afterAll(async () => {
  await mode.reset()
  Reflect.deleteProperty(globalThis, Symbol.for("vitehub.test"))
  setQueueRuntimeConfig(undefined)
  setQueueRuntimeRegistry(undefined)
})

it("names the jobs that a request enqueues on its wide event, and keeps the list short", async () => {
  const { event, log, pending } = requestEvent()

  const ids = await runWithQueueRuntimeEvent(event, async () => {
    const [, first] = await namedQueueHandle("welcome").send({ userId: 1 })
    namedQueueHandle("welcome").defer({ userId: 2 })
    await Promise.all(pending)
    const [, batch] = await namedQueueHandle("welcome").sendBatch(Array.from({ length: 24 }, (_, day) => ({ payload: { day } })))
    return [first?.messageId, ...(batch?.sent ?? []).map(result => result.messageId)]
  })

  expect(log.set.mock.calls).toEqual([
    [{ queue: { enqueued: 1, jobIds: [ids[0]] } }],
    [{ queue: { enqueued: 25, jobIds: ids.slice(1, 20) } }],
  ])
})

it("sets nothing without a request log", async () => {
  const { event, log } = requestEvent()
  await runWithQueueRuntimeEvent(event, async () => {})

  const [error] = await runWithQueueRuntimeEvent({ req: new Request("https://shop.example/orders") }, () => namedQueueHandle("welcome").send({ userId: 1 }))
  const [outsideError] = await namedQueueHandle("welcome").send({ userId: 2 })

  expect(error).toBeUndefined()
  expect(outsideError).toBeUndefined()
  expect(log.set).not.toHaveBeenCalled()
})
