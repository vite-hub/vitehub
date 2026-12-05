import { describe, expect, it } from "vitest"

import { defineQueue } from "../src/definition.ts"

describe("defineQueue", () => {
  it("returns the handler and options as one object", () => {
    const handler = async ({ payload }: { payload: { email: string } }) => payload.email
    expect(defineQueue({ handler, concurrency: 2 })).toEqual({ handler, concurrency: 2 })
  })

  it.each([
    ["the removed handler argument", [async () => {}], "`defineQueue(handler, options)` was removed."],
    ["the removed options argument", [{ handler: async () => {} }, { concurrency: 2 }], "`defineQueue(handler, options)` was removed."],
    ["no object", [undefined], "`defineQueue()` expects one object with `handler`."],
    ["no handler", [{ concurrency: 2 }], "`defineQueue()` needs a `handler` function."],
    ["an unknown option", [{ handler: async () => {}, priority: 3 }], "`defineQueue()` does not support the \"priority\" option."],
    ["a number of retries", [{ handler: async () => {}, retries: 3 }], "`retries` must be an object"],
    ["an unknown retries option", [{ handler: async () => {}, retries: { attempts: 3 } }], "`retries` does not support the \"attempts\" option."],
    ["a retries limit above 100", [{ handler: async () => {}, retries: { limit: 101 } }], "`retries.limit` must be a whole number from 0 to 100."],
    ["a negative retries limit", [{ handler: async () => {}, retries: { limit: -1 } }], "`retries.limit` must be a whole number from 0 to 100."],
    ["an unknown backoff", [{ handler: async () => {}, retries: { backoff: "linear" } }], "`retries.backoff` must be \"constant\" or \"exponential\"."],
  ])("rejects %s with QUEUE_INVALID_DEFINITION", (_, args, message) => {
    // @ts-expect-error The test passes the removed and invalid forms.
    expect(() => defineQueue(...args)).toThrow(expect.objectContaining({ code: "QUEUE_INVALID_DEFINITION", message: expect.stringContaining(message) }))
  })

  it.each([0, 101, 2.5, Number.NaN])("rejects maxBatchSize %s with QUEUE_MAX_BATCH_SIZE_INVALID", (maxBatchSize) => {
    expect(() => defineQueue({ handler: async () => {}, maxBatchSize })).toThrow(expect.objectContaining({ code: "QUEUE_MAX_BATCH_SIZE_INVALID" }))
  })

  it.each([0, -1, 1.5, Number.NaN])("rejects concurrency %s with QUEUE_CONCURRENCY_INVALID", (concurrency) => {
    expect(() => defineQueue({ handler: async () => {}, concurrency })).toThrow(expect.objectContaining({ code: "QUEUE_CONCURRENCY_INVALID" }))
  })

  it("accepts a timeout and rejects a zero or invalid one", () => {
    expect(defineQueue({ handler: async () => {}, timeout: "5 minutes" }).timeout).toBe("5 minutes")
    expect(() => defineQueue({ handler: async () => {}, timeout: "0s" })).toThrow(expect.objectContaining({ code: "QUEUE_INVALID_DEFINITION" }))
    // @ts-expect-error A number is not a Duration.
    expect(() => defineQueue({ handler: async () => {}, timeout: 60 })).toThrow(expect.objectContaining({ code: "RUNTIME_DURATION_INVALID" }))
  })

  it("accepts retries and rejects a retry delay that is not a Duration", () => {
    const retries = { backoff: "constant", delay: "30s", limit: 0 } as const
    expect(defineQueue({ handler: async () => {}, retries }).retries).toBe(retries)
    // @ts-expect-error A number is not a Duration.
    expect(() => defineQueue({ handler: async () => {}, retries: { delay: 30 } })).toThrow(expect.objectContaining({ code: "RUNTIME_DURATION_INVALID" }))
    expect(defineQueue({ handler: async () => {}, retries: { maxDelay: "5m" } }).retries).toEqual({ maxDelay: "5m" })
    // @ts-expect-error A number is not a Duration.
    expect(() => defineQueue({ handler: async () => {}, retries: { maxDelay: 300 } })).toThrow(expect.objectContaining({ code: "RUNTIME_DURATION_INVALID", message: expect.stringContaining("retries.maxDelay") }))
  })
})
