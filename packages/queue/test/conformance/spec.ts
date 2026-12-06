import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { defineCapabilityConformance } from "../../../internal/test-utils/conformance.ts"
import { inspectCapabilities } from "../../../runtime/src/capabilities.ts"

import type { StandardSchemaV1 } from "@standard-schema/spec"
import type { QueueDefinition, QueueJob, QueueTransaction } from "../../src/types.ts"
import type { QueueConformanceHost } from "./host.ts"

const TEST_TIMEOUT = 20_000

interface Delivery {
  id: string
  payload: unknown
  queue: string
}

const deliveries: Delivery[] = []

const emailSchema: StandardSchemaV1<unknown, { email: string }> = {
  "~standard": {
    validate: (value) => {
      const email = typeof value === "object" && value !== null ? Reflect.get(value, "email") : undefined
      return typeof email === "string" ? { value: { email } } : { issues: [{ message: "Expected a string", path: ["email"] }] }
    },
    vendor: "conformance",
    version: 1,
  },
}

function record(queue: string) {
  return (job: QueueJob) => {
    deliveries.push({ id: job.id, payload: job.payload, queue })
  }
}

function definitions(): Record<string, QueueDefinition> {
  return {
    checked: { run: record("checked"), schema: emailSchema },
    conformance: { run: record("conformance") },
    flags: { run: () => undefined },
    parked: { run: record("parked") },
  }
}

const fakeTransaction: QueueTransaction = {
  $query: async () => [],
  rollback: () => {
    throw new Error("rollback")
  },
}

export function defineQueueConformanceSuite(host: QueueConformanceHost): void {
  async function delivered(queue: string, count: number): Promise<Delivery[]> {
    const deadline = Date.now() + TEST_TIMEOUT / 2
    for (;;) {
      await host.deliver()
      const found = deliveries.filter(delivery => delivery.queue === queue)
      if (found.length >= count) return found
      if (Date.now() > deadline) throw new Error(`${host.name} ran ${found.length} of ${count} jobs of ${queue}.`)
      await new Promise(resolve => setTimeout(resolve, 50))
    }
  }

  async function inTransaction<T>(use: (transaction: QueueTransaction) => Promise<T>): Promise<T> {
    return host.transaction ? await host.transaction(use) : await use(fakeTransaction)
  }

  describe(`queue conformance: ${host.name}`, () => {
    beforeAll(async () => {
      await host.setup(definitions())
    }, TEST_TIMEOUT)
    afterAll(async () => {
      await host.teardown()
    })
    beforeEach(() => {
      deliveries.length = 0
    })

    defineCapabilityConformance({
      capabilities: host.capabilities,
      operations: {
        contentType: async () => await host.queue("flags").send({}, { contentType: "json" }),
        idempotency: async () => await host.queue("flags").send({}, { idempotencyKey: `flag-${Date.now().toString(36)}` }),
        jobs: async () => await host.queue("flags").jobs.list({ limit: 1 }),
        region: async () => await host.queue("flags").send({}, { region: "iad1" }),
        retention: async () => await host.queue("flags").send({}, { retention: "1h" }),
        transaction: async () => await inTransaction(async transaction => await host.queue("flags").send({}, { transaction })),
      },
      primitive: "QUEUE",
    })

    describe("handle", () => {
      it("reports the capabilities and the driver of the host", () => {
        const queue = host.queue("conformance")
        expect(queue.name).toBe("conformance")
        expect(queue.driver).toBe(host.name)
        expect(queue.capabilities).toEqual(host.capabilities)
        expect(inspectCapabilities(queue.capabilities)?.driver).toBe(inspectCapabilities(host.capabilities)?.driver)
      })
    })

    describe("send", () => {
      it("gives run() the payload, and returns a message ID", async () => {
        const [error, sent] = await host.queue("conformance").send({ order: 42 })
        expect(error).toBeUndefined()
        expect(sent).toMatchObject({ status: "queued" })
        const [job] = await delivered("conformance", 1)
        expect(job?.payload).toEqual({ order: 42 })
        if (host.behavior.stableId) expect(job?.id).toBe(sent?.messageId)
      }, TEST_TIMEOUT)

      it("sends every job of a batch", async () => {
        const [error, sent] = await host.queue("conformance").sendBatch([{ body: { order: 1 } }, { body: { order: 2 } }])
        expect(error).toBeUndefined()
        expect(sent).toHaveLength(2)
        const jobs = await delivered("conformance", 2)
        expect(jobs.map(job => job.payload)).toEqual(expect.arrayContaining([{ order: 1 }, { order: 2 }]))
      }, TEST_TIMEOUT)

      it("returns QUEUE_PAYLOAD_INVALID and sends nothing when the schema rejects the payload", async () => {
        const [error, sent] = await host.queue("checked").send({ email: 1 })
        expect(sent).toBeUndefined()
        expect(error).toMatchObject({ code: "QUEUE_PAYLOAD_INVALID" })
        const [batchError] = await host.queue("checked").sendBatch([{ body: { email: "ada@example.com" } }, { body: {} }])
        expect(batchError).toMatchObject({ code: "QUEUE_PAYLOAD_INVALID" })
        await host.deliver()
        expect(deliveries.filter(delivery => delivery.queue === "checked")).toEqual([])
      })

      it("gives run() the schema output", async () => {
        expect((await host.queue("checked").send({ email: "ada@example.com", extra: true }))[0]).toBeUndefined()
        const [job] = await delivered("checked", 1)
        expect(job?.payload).toEqual({ email: "ada@example.com" })
      }, TEST_TIMEOUT)

      it("accepts a delay as a duration or a Date", async () => {
        expect((await host.queue("parked").send({}, { delay: "1h" }))[0]).toBeUndefined()
        expect((await host.queue("parked").send({}, { delay: new Date(Date.now() + 3_600_000) }))[0]).toBeUndefined()
        await host.deliver()
        expect(deliveries.filter(delivery => delivery.queue === "parked")).toEqual([])
        if (host.capabilities.jobs) await host.queue("parked").jobs.clear()
      })

      it("returns RUNTIME_DURATION_INVALID for a delay that is a number", async () => {
        const [error] = await Reflect.apply(host.queue("flags").send, undefined, [{}, { delay: 60 }])
        expect(error).toMatchObject({ code: "RUNTIME_DURATION_INVALID" })
      })
    })

    describe.runIf(host.capabilities.jobs)("jobs", () => {
      it("lists, reads and clears the pending jobs of one Queue", async () => {
        const parked = host.queue("parked")
        const [error, sent] = await parked.send({ order: 7 }, { delay: "1h" })
        expect(error).toBeUndefined()
        const id = sent?.messageId ?? ""
        const [, page] = await parked.jobs.list({ state: "pending" })
        expect(page?.cursor).toBeNull()
        expect(page?.items.map(job => job.id)).toContain(id)
        expect(page?.items.every(job => job.queue === "parked")).toBe(true)
        const [, job] = await parked.jobs.get(id)
        expect(job).toMatchObject({ id, payload: { order: 7 }, queue: "parked", state: "pending" })
        const [, other] = await host.queue("conformance").jobs.get(id)
        expect(other).toBeUndefined()
        expect(await parked.jobs.clear({ state: "pending" })).toEqual([undefined, { cleared: 1 }])
        expect((await parked.jobs.get(id))[0]).toMatchObject({ code: "QUEUE_JOB_NOT_FOUND" })
      })

      it("runs a pending job now on retry()", async () => {
        const parked = host.queue("parked")
        const [, sent] = await parked.send({ order: 8 }, { delay: "1h" })
        const [error, job] = await parked.jobs.retry(sent?.messageId ?? "")
        expect(error).toBeUndefined()
        expect(job).toMatchObject({ id: sent?.messageId, queue: "parked" })
        const [ran] = await delivered("parked", 1)
        expect(ran?.payload).toEqual({ order: 8 })
      }, TEST_TIMEOUT)

      it("returns QUEUE_JOBS_CURSOR_INVALID for a cursor that it did not return", async () => {
        const [error] = await host.queue("parked").jobs.list({ cursor: "nope" })
        expect(error).toMatchObject({ code: "QUEUE_JOBS_CURSOR_INVALID" })
      })
    })
  })
}
