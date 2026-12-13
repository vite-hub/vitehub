import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { inspectCapabilities } from "@vite-hub/runtime/capabilities"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  cloudflareQueueCapabilities,
  localQueueCapabilities,
  netlifyQueueCapabilities,
  postgresQueueCapabilities,
  vercelQueueCapabilities,
} from "../src/capabilities.ts"
import { createLocalQueueEngine } from "../src/drivers/local.ts"
import { createPostgresQueueEngine } from "../src/drivers/postgres.ts"
import { queueCapabilities } from "../src/internal/capabilities.ts"
import { missingQueueDefinitionError } from "../src/internal/runtime/state.ts"

function gate() {
  let release!: () => void
  const promise = new Promise<void>((resolve) => { release = resolve })
  return { promise, release }
}

describe("queue capabilities.jobClaims", () => {
  it("is true on local and postgres drivers and false on hosted drivers without claim inspection", () => {
    expect(localQueueCapabilities.jobClaims).toBe(true)
    expect(postgresQueueCapabilities.jobClaims).toBe(true)
    expect(cloudflareQueueCapabilities.jobClaims).toBe(false)
    expect(netlifyQueueCapabilities.jobClaims).toBe(false)
    expect(vercelQueueCapabilities.jobClaims).toBe(false)

    expect(inspectCapabilities(cloudflareQueueCapabilities)?.reasons.jobClaims).toContain("claim")
    expect(inspectCapabilities(netlifyQueueCapabilities)?.reasons.jobClaims).toContain("claim")
    expect(inspectCapabilities(vercelQueueCapabilities)?.reasons.jobClaims).toContain("claim")

    expect(queueCapabilities("cloudflare", true).jobClaims).toBe(true)
    expect(queueCapabilities("vercel", true).jobClaims).toBe(true)
    expect(queueCapabilities("netlify", true).jobClaims).toBe(true)
    expect(queueCapabilities("postgres", true).jobClaims).toBe(true)
  })
})

describe("local driver running job claim metadata", () => {
  let base: string

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "vitehub-queue-claims-"))
  })

  afterEach(async () => {
    await rm(base, { force: true, recursive: true })
  })

  it("reports claimedAt and holder on running jobs and omits claim on pending and dead jobs", async () => {
    const started = gate()
    const finish = gate()
    const engine = createLocalQueueEngine({
      base,
      load: async (name) => {
        if (name === "active") {
          return {
            async run() {
              started.release()
              await finish.promise
            },
          }
        }
        return {
          retries: { limit: 0 },
          run() {
            throw new Error("boom")
          },
        }
      },
      missing: missingQueueDefinitionError,
      retryDelayMs: () => 0,
    })

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      await engine.start()
      const [runningId] = await engine.enqueue("active", [{ delaySeconds: 60, id: "running-1", payload: { ok: true } }])
      const [pendingId] = await engine.enqueue("active", [{ delaySeconds: 60, id: "pending-1", payload: { ok: true } }])
      const [deadId] = await engine.enqueue("failing", [{ id: "dead-1", payload: { ok: false } }])

      const retried = await engine.retry(runningId!)
      await started.promise
      await vi.waitFor(async () => expect((await engine.job(deadId!))?.state).toBe("dead"))

      const runningList = await engine.jobs({ queue: "active", state: "running" })
      expect(runningList).toHaveLength(1)
      expect(runningList[0]).toMatchObject({
        id: runningId,
        queue: "active",
        state: "running",
        claim: {
          claimedAt: expect.any(Date),
          holder: expect.stringContaining(`:${process.pid}`),
        },
      })
      expect(runningList[0]?.claim?.expiresAt).toBeUndefined()

      const detail = await engine.job(runningId!)
      expect(detail?.claim).toEqual(runningList[0]?.claim)
      expect(retried).toMatchObject({ state: "running", claim: detail?.claim })

      const originalTime = detail?.claim?.claimedAt?.getTime()
      detail?.claim?.claimedAt?.setUTCFullYear(2000)
      runningList[0]?.claim?.claimedAt?.setUTCFullYear(2001)
      expect((await engine.job(runningId!))?.claim?.claimedAt?.getTime()).toBe(originalTime)

      const pendingJob = await engine.job(pendingId!)
      expect(pendingJob?.state).toBe("pending")
      expect(pendingJob?.claim).toBeUndefined()

      const deadJob = await engine.job(deadId!)
      expect(deadJob?.state).toBe("dead")
      expect(deadJob?.claim).toBeUndefined()

      finish.release()
      await vi.waitFor(async () => expect(await engine.job(runningId!)).toBeUndefined())
    }
    finally {
      finish.release()
      errorSpy.mockRestore()
      engine.close()
    }
  })
})

describe("postgres driver running job claim metadata", () => {
  it("exposes claimedAt, expiresAt, and holder on locked running jobs and omits claim when expired or non-running", async () => {
    const claimedAt = "2026-12-11T05:00:00.000Z"
    const expiresAt = "2026-12-11T05:00:30.000Z"
    const createdAt = "2026-12-11T04:59:50.000Z"
    const rows = [
      {
        attempts: 1,
        created_at: createdAt,
        failed_at: null,
        id: "00000000-0000-4000-8000-000000000001",
        idempotency_key: null,
        last_error: null,
        locked: true,
        locked_by: "worker-a:42:abcd1234",
        locked_until: expiresAt,
        message_id: "msg-running",
        no_payload: false,
        payload: { hello: "world" },
        queue: "emails",
        run_at: createdAt,
        status: "running",
        updated_at: claimedAt,
      },
      {
        attempts: 1,
        created_at: createdAt,
        failed_at: null,
        id: "00000000-0000-4000-8000-000000000002",
        idempotency_key: null,
        last_error: null,
        locked: false,
        locked_by: "worker-dead:99:efgh5678",
        locked_until: "2026-12-11T04:59:55.000Z",
        message_id: "msg-expired-lock",
        no_payload: false,
        payload: { hello: "stale" },
        queue: "emails",
        run_at: createdAt,
        status: "running",
        updated_at: createdAt,
      },
    ]

    const queries: string[] = []
    const query = async (text: string, params?: unknown[]) => {
      queries.push(text)
      if (text.includes("to_regclass")) return { rowCount: 1, rows: [{ dedupe: true, jobs: true }] }
      if (text.includes("where message_id =")) {
        const matched = rows.filter(row => row.message_id === params?.[0])
        return { rowCount: matched.length, rows: matched }
      }
      return { rowCount: rows.length, rows }
    }

    class FakePool {
      Client = class {
        database = "app"
        host = "localhost"
        port = 5432
        async connect() {}
        async end() {}
        on() {}
        query = query
      }
      options = { database: "app", host: "localhost", port: 5432 }
      query = query
      async connect() {
        return { query, release() {} }
      }
      async end() {}
      on() {}
    }

    const engine = createPostgresQueueEngine({
      connection: { client: new FakePool() },
      load: async () => ({ run() {} }),
      missing: missingQueueDefinitionError,
      queues: () => [],
    })

    const listed = await engine.jobs()
    expect(listed).toEqual([
      {
        attempts: 1,
        availableAt: new Date(createdAt),
        claim: {
          claimedAt: new Date(claimedAt),
          expiresAt: new Date(expiresAt),
          holder: "worker-a:42:abcd1234",
        },
        enqueuedAt: new Date(createdAt),
        id: "msg-running",
        queue: "emails",
        state: "running",
      },
      {
        attempts: 1,
        availableAt: new Date(createdAt),
        enqueuedAt: new Date(createdAt),
        id: "msg-expired-lock",
        queue: "emails",
        state: "pending",
      },
    ])

    const detail = await engine.job("msg-running")
    expect(detail?.claim).toEqual({
      claimedAt: new Date(claimedAt),
      expiresAt: new Date(expiresAt),
      holder: "worker-a:42:abcd1234",
    })
    expect(queries.some(text => text.includes("locked_by") && text.includes("locked_until"))).toBe(true)
  })
})
