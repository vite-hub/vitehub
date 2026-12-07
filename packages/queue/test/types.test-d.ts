import { expectTypeOf, it } from "vitest"
import type { Plugin } from "vite"

import { deferQueue, dynamicQueue, sendQueue, useQueue } from "../src/runtime/client.ts"
import { defineQueue } from "../src/definition.ts"
import type { Result } from "@vite-hub/runtime"
import type { CloudflareQueueClient, CloudflareQueueErrorCode, LocalQueueDriverOptions, NetlifyQueueErrorCode, QueueErrorCode, QueueJob, QueueJobRetryOptions, QueueSendResult, ResolvedLocalQueueOptions, VercelQueueClient, VercelQueueErrorCode } from "../src/index.ts"
import { hubQueue } from "../src/vite.ts"
import { startPostgresQueue } from "../src/internal/runtime/postgres-client.ts"

it("accepts the Database registry as a Postgres Queue loader", () => {
  startPostgresQueue(false, () => import("@vite-hub/database/runtime/registry").then(module => module.databases))
})

it("keeps development disclosure out of public local provider options", () => {
  expectTypeOf<LocalQueueDriverOptions>().not.toHaveProperty("development")
  expectTypeOf<ResolvedLocalQueueOptions>().not.toHaveProperty("development")
})

it("returns a vite plugin", () => {
  expectTypeOf(hubQueue()).toMatchTypeOf<Plugin>()
  expectTypeOf(hubQueue({ driver: "cloudflare" })).toMatchTypeOf<Plugin>()
  expectTypeOf(hubQueue({ driver: "vercel" }, { importBase: "vite-hub/queue" })).toMatchTypeOf<Plugin>()
  // @ts-expect-error The import base is an internal option, not a public Queue option.
  hubQueue({ importBase: "vite-hub/queue" })
})

it("infers queue payload types", () => {
  const queue = defineQueue<{ email: string }>({ handler: async ({ payload }) => payload.email })
  expectTypeOf(queue.handler).parameters.toEqualTypeOf<[{
    attempts: number
    id: string
    metadata?: unknown
    payload: { email: string }
    retry: (options: QueueJobRetryOptions) => void
    signal: AbortSignal
  }]>()
})

it("infers the payload from an annotated handler", () => {
  const queue = defineQueue({ handler: async ({ payload }: QueueJob<{ email: string }>) => payload.email })
  expectTypeOf(queue.handler).parameter(0).toEqualTypeOf<QueueJob<{ email: string }>>()
})

it("rejects the removed handler argument", () => {
  // @ts-expect-error Pass one object with `handler`.
  defineQueue(async () => {})
})

it("rejects an extra options argument", () => {
  // @ts-expect-error Options belong in the definition object.
  defineQueue({ handler: async () => {} }, { concurrency: 2 })
})

it("types Queue error codes", () => {
  expectTypeOf<QueueErrorCode>().toEqualTypeOf<
    | "QUEUE_IDEMPOTENCY_NEEDS_DATABASE"
    | "QUEUE_NETLIFY_SEND_REFUSED"
    | "QUEUE_PROVIDER_FAILED"
    | "QUEUE_PROVIDER_INVALID_RESPONSE"
    | "QUEUE_TRANSACTION_DATABASE_MISMATCH"
    | "QUEUE_UNSUPPORTED_OPTION"
    | "RUNTIME_DURATION_INVALID"
  >()
  expectTypeOf<CloudflareQueueErrorCode>().toEqualTypeOf<"QUEUE_IDEMPOTENCY_NEEDS_DATABASE" | "QUEUE_PROVIDER_FAILED" | "QUEUE_UNSUPPORTED_OPTION" | "RUNTIME_DURATION_INVALID">()
  expectTypeOf<VercelQueueErrorCode>().toEqualTypeOf<Exclude<QueueErrorCode, "QUEUE_IDEMPOTENCY_NEEDS_DATABASE" | "QUEUE_NETLIFY_SEND_REFUSED" | "QUEUE_TRANSACTION_DATABASE_MISMATCH">>()
  expectTypeOf<NetlifyQueueErrorCode>().toEqualTypeOf<"QUEUE_NETLIFY_SEND_REFUSED" | "QUEUE_PROVIDER_FAILED" | "QUEUE_UNSUPPORTED_OPTION" | "RUNTIME_DURATION_INVALID">()
})

it("types the codes of each method", () => {
  expectTypeOf(sendQueue<"welcome">).returns.toEqualTypeOf<Promise<Result<QueueSendResult, QueueErrorCode>>>()
  expectTypeOf(dynamicQueue.send).returns.toEqualTypeOf<Promise<Result<QueueSendResult, QueueErrorCode>>>()
  expectTypeOf<CloudflareQueueClient["send"]>().returns.toEqualTypeOf<Promise<Result<QueueSendResult, CloudflareQueueErrorCode>>>()
  expectTypeOf<CloudflareQueueClient["sendBatch"]>().returns.toEqualTypeOf<Promise<Result<QueueSendResult[], "QUEUE_PROVIDER_FAILED" | "QUEUE_UNSUPPORTED_OPTION" | "RUNTIME_DURATION_INVALID">>>()
  expectTypeOf<{ idempotencyKey: string }>().not.toMatchTypeOf<NonNullable<Parameters<CloudflareQueueClient["sendBatch"]>[1]>>()
  expectTypeOf<VercelQueueClient["send"]>().returns.toEqualTypeOf<Promise<Result<QueueSendResult, "QUEUE_PROVIDER_FAILED" | "QUEUE_PROVIDER_INVALID_RESPONSE" | "QUEUE_UNSUPPORTED_OPTION" | "RUNTIME_DURATION_INVALID">>>()
  expectTypeOf(deferQueue<"welcome">).returns.toEqualTypeOf<void>()
})

it("narrows Queue results by the error element", async () => {
  const [error, result] = await sendQueue("welcome", { email: "ada@example.test" })
  if (error) {
    expectTypeOf(error.code).toEqualTypeOf<QueueErrorCode>()
    expectTypeOf(error.why).toEqualTypeOf<string>()
    expectTypeOf(result).toEqualTypeOf<undefined>()
    return
  }
  expectTypeOf(result).toEqualTypeOf<QueueSendResult>()

  const client = useQueue("welcome")
  expectTypeOf(client).not.toMatchTypeOf<PromiseLike<unknown>>()
  if (client.provider === "cloudflare") {
    const [sendError] = await client.send({ email: "ada@example.test" })
    if (sendError) {
      expectTypeOf(sendError.code).toEqualTypeOf<CloudflareQueueErrorCode>()
      // @ts-expect-error A Cloudflare send never returns an invalid provider response.
      void (sendError.code === "QUEUE_PROVIDER_INVALID_RESPONSE")
    }
  }
})

const welcome = defineQueue<{ email: string }>({ handler: ({ payload }) => payload.email })
const audit = defineQueue<{ payload: string, region: string, id: string }>({ handler: ({ payload }) => payload.id })

declare module "../src/types.ts" {
  interface QueueRegistry {
    welcome: typeof welcome
    audit: typeof audit
  }
}

it("checks dispatch against the selected Queue Definition", async () => {
  await sendQueue("welcome", { email: "ada@example.test" }, { delay: "1s" })
  await sendQueue("welcome", { email: "ada@example.test" }, { retention: 3600 })
  await sendQueue("welcome", { email: "ada@example.test" }, { retention: "1 hour" })
  // @ts-expect-error `delay` is a duration string such as "1m". A number of seconds is only for a lifetime.
  await sendQueue("welcome", { email: "ada@example.test" }, { delay: 60 })
  // @ts-expect-error `delaySeconds` is now `delay`.
  await sendQueue("welcome", { email: "ada@example.test" }, { delaySeconds: 60 })
  deferQueue("audit", { payload: "event", region: "business", id: "row-1" })
  const tx = { $query: async () => [], rollback: (): never => { throw new Error("rollback") } }
  await sendQueue("welcome", { email: "ada@example.test" }, { transaction: tx })
  // @ts-expect-error `deferQueue()` sends after the response, when the transaction has ended.
  deferQueue("welcome", { email: "ada@example.test" }, { transaction: tx })
  const client = useQueue("welcome")
  const batchOptions = { delay: "1m" as const, transaction: tx }
  const batchItem = { body: { email: "ada@example.test" }, transaction: tx }
  // @ts-expect-error Batch options cannot carry a transaction.
  await client.sendBatch([{ body: batchItem.body }], batchOptions)
  // @ts-expect-error Batch items cannot carry a transaction.
  await client.sendBatch([batchItem])
  // @ts-expect-error ViteHub generates the message ID. Use `idempotencyKey` to deduplicate.
  await client.send({ email: "ada@example.test" }, { id: "job-1" })
  // @ts-expect-error Payload belongs to welcome, not audit.
  await sendQueue("welcome", { payload: "event", region: "business", id: "row-1" })
  // @ts-expect-error No envelope form remains.
  await sendQueue("welcome", { payload: { email: "ada@example.test" }, delay: "1s" })
  // @ts-expect-error Named clients retain their definition's payload.
  await client.send({ count: 1 })
  if (client.provider === "cloudflare") {
    await client.sendBatch([{ body: { email: "ada@example.test" } }])
    // @ts-expect-error A batch does not accept a message ID.
    await client.sendBatch([{ body: { email: "ada@example.test" } }], { id: "job-1" })
    // @ts-expect-error Batch payloads also belong to the named definition.
    await client.sendBatch([{ body: { count: 1 } }])
  }
  const selected: "welcome" | "audit" = Math.random() > 0.5 ? "welcome" : "audit"
  // @ts-expect-error A union name cannot accept input valid for only one possible target.
  await sendQueue(selected, { email: "ada@example.test" })
  // @ts-expect-error Missing definition name.
  useQueue("missing")
  const name: string = "external-name"
  // @ts-expect-error Operational names require explicit dynamic dispatch.
  deferQueue(name, { email: "ada@example.test" })
  await dynamicQueue.send(name, { arbitrary: true })
})
