import * as v from "valibot"
import { describe, expect, it } from "vitest"

import { defineQueue } from "../src/definition.ts"

describe("defineQueue", () => {
  it("returns run and the options as one object", () => {
    const run = async ({ payload }: { payload: { email: string } }) => payload.email
    expect(defineQueue({ run, concurrency: 2 })).toEqual({ run, concurrency: 2 })
  })

  it("keeps a Standard Schema", () => {
    const schema = v.object({ email: v.string() })
    expect(defineQueue({ schema, run: async ({ payload }) => payload.email }).schema).toBe(schema)
  })

  it.each([
    ["the removed handler argument", [async () => {}], "`defineQueue(handler, options)` was removed."],
    ["the removed options argument", [{ run: async () => {} }, { concurrency: 2 }], "`defineQueue(handler, options)` was removed."],
    ["the removed handler key", [{ handler: async () => {} }], "`handler` was renamed to `run`."],
    ["no object", [undefined], "`defineQueue()` expects one object with `run`."],
    ["no run", [{ concurrency: 2 }], "`defineQueue()` needs a `run` function."],
    ["a schema that is not a Standard Schema", [{ run: async () => {}, schema: { parse: () => {} } }], "`schema` must be a Standard Schema"],
    ["an unknown option", [{ run: async () => {}, priority: 3 }], "`defineQueue()` does not support the \"priority\" option."],
    ["a retries limit above 100", [{ run: async () => {}, retries: { limit: 101 } }], "`retries.limit` must be a whole number from 0 to 100."],
  ])("rejects %s with QUEUE_INVALID_DEFINITION", (_, args, message) => {
    // @ts-expect-error The test passes the removed and invalid forms.
    expect(() => defineQueue(...args)).toThrow(expect.objectContaining({ code: "QUEUE_INVALID_DEFINITION", message: expect.stringContaining(message) }))
  })

  it.each([
    ["a number of retries", 3, "`retries`"],
    ["an unknown retries option", { attempts: 3 }, "`retries.attempts`"],
    ["a negative retries limit", { limit: -1 }, "`retries.limit`"],
    ["an unknown backoff", { backoff: "random" }, "`retries.backoff`"],
  ])("rejects %s with RUNTIME_RETRIES_INVALID", (_, retries, message) => {
    // @ts-expect-error The test passes invalid retries.
    expect(() => defineQueue({ run: async () => {}, retries })).toThrow(expect.objectContaining({ code: "RUNTIME_RETRIES_INVALID", message: expect.stringContaining(message) }))
  })

  it.each([0, 101, 2.5, Number.NaN])("rejects maxBatchSize %s with QUEUE_MAX_BATCH_SIZE_INVALID", (maxBatchSize) => {
    expect(() => defineQueue({ run: async () => {}, maxBatchSize })).toThrow(expect.objectContaining({ code: "QUEUE_MAX_BATCH_SIZE_INVALID" }))
  })

  it.each(["61s", "2m", "soon"])("rejects maxBatchTimeout %s with QUEUE_BATCH_TIMEOUT_INVALID", (maxBatchTimeout) => {
    // @ts-expect-error The test passes an invalid duration.
    expect(() => defineQueue({ run: async () => {}, maxBatchTimeout })).toThrow(expect.objectContaining({ code: "QUEUE_BATCH_TIMEOUT_INVALID" }))
  })

  it("accepts maxBatchTimeout and deadLetter, and rejects a dead letter queue that is not a name", () => {
    expect(defineQueue({ deadLetter: "failed", maxBatchTimeout: "60s", run: async () => {} })).toMatchObject({ deadLetter: "failed", maxBatchTimeout: "60s" })
    expect(() => defineQueue({ deadLetter: "not a name", run: async () => {} })).toThrow(expect.objectContaining({ code: "QUEUE_DEAD_LETTER_INVALID" }))
  })

  it.each([0, -1, 1.5, Number.NaN])("rejects concurrency %s with QUEUE_CONCURRENCY_INVALID", (concurrency) => {
    expect(() => defineQueue({ run: async () => {}, concurrency })).toThrow(expect.objectContaining({ code: "QUEUE_CONCURRENCY_INVALID" }))
  })

  it("accepts a timeout and rejects a zero or invalid one", () => {
    expect(defineQueue({ run: async () => {}, timeout: "5 minutes" }).timeout).toBe("5 minutes")
    expect(() => defineQueue({ run: async () => {}, timeout: "0s" })).toThrow(expect.objectContaining({ code: "QUEUE_INVALID_DEFINITION" }))
    // @ts-expect-error A number is not a Duration.
    expect(() => defineQueue({ run: async () => {}, timeout: 60 })).toThrow(expect.objectContaining({ code: "RUNTIME_DURATION_INVALID" }))
  })

  it("accepts retries with every backoff and rejects a retry delay that is not a Duration", () => {
    const retries = { backoff: "constant", delay: "30s", limit: 0 } as const
    expect(defineQueue({ run: async () => {}, retries }).retries).toBe(retries)
    expect(defineQueue({ run: async () => {}, retries: { backoff: "linear" } }).retries).toEqual({ backoff: "linear" })
    // @ts-expect-error A number is not a Duration.
    expect(() => defineQueue({ run: async () => {}, retries: { delay: 30 } })).toThrow(expect.objectContaining({ code: "RUNTIME_DURATION_INVALID" }))
    expect(defineQueue({ run: async () => {}, retries: { maxDelay: "5m" } }).retries).toEqual({ maxDelay: "5m" })
    // @ts-expect-error A number is not a Duration.
    expect(() => defineQueue({ run: async () => {}, retries: { maxDelay: 300 } })).toThrow(expect.objectContaining({ code: "RUNTIME_DURATION_INVALID", message: expect.stringContaining("retries.maxDelay") }))
  })
})
