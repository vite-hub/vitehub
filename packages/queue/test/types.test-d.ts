import * as v from "valibot"
import { expectTypeOf, it } from "vitest"
import type { Plugin } from "vite"

import { useQueue } from "../src/runtime/client.ts"
import { defineQueue } from "../src/definition.ts"
import type { Result } from "@vite-hub/runtime"
import type { BatchItem } from "drizzle-orm/batch"
import type { QueueCapabilities, QueueErrorCode, QueueHandle, QueueJob, QueueJobRetryOptions, QueuePayload, QueueSendBatchResult, QueueSendResult, QueueStagedJob } from "../src/index.ts"
import type { CloudflareQueueClient, CloudflareQueueErrorCode } from "../src/cloudflare.ts"
import type { VercelQueueClient, VercelQueueErrorCode } from "../src/vercel.ts"
import type { LocalQueueDriverOptions, ResolvedLocalQueueOptions } from "../src/types.ts"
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
  const queue = defineQueue<{ email: string }>({ run: async ({ payload }) => payload.email })
  expectTypeOf(queue.run).parameters.toEqualTypeOf<[{
    attempts: number
    enqueuedAt?: string
    id: string
    metadata?: unknown
    payload: { email: string }
    retry: (options: QueueJobRetryOptions) => void
    signal: AbortSignal
  }]>()
})

it("infers the payload from an annotated run", () => {
  const queue = defineQueue({ run: async ({ payload }: QueueJob<{ email: string }>) => payload.email })
  expectTypeOf(queue.run).parameter(0).toEqualTypeOf<QueueJob<{ email: string }>>()
})

it("rejects the removed handler argument and key", () => {
  // @ts-expect-error Pass one object with `run`.
  defineQueue(async () => {})
  // @ts-expect-error `handler` is now `run`.
  defineQueue({ handler: async () => {} })
})

it("types the payload from a Standard Schema", () => {
  const queue = defineQueue({ schema: v.object({ email: v.string() }), run: async ({ payload }) => payload.email })
  expectTypeOf(queue.run).parameter(0).toEqualTypeOf<QueueJob<{ email: string }>>()
})

it("rejects an extra options argument", () => {
  // @ts-expect-error Options belong in the definition object.
  defineQueue({ run: async () => {} }, { concurrency: 2 })
})

it("types Queue error codes", () => {
  expectTypeOf<QueueErrorCode>().toEqualTypeOf<
    | "QUEUE_DEDUPE_NEEDS_KEY"
    | "QUEUE_DEDUPE_WINDOW_TOO_LONG"
    | "QUEUE_DELAY_TOO_LONG"
    | "QUEUE_IDEMPOTENCY_NEEDS_DATABASE"
    | "QUEUE_NETLIFY_SEND_REFUSED"
    | "QUEUE_OUTBOX_PAYLOAD_UNSUPPORTED"
    | "QUEUE_OPERATION_UNSUPPORTED"
    | "QUEUE_PAYLOAD_INVALID"
    | "QUEUE_PROVIDER_FAILED"
    | "QUEUE_PROVIDER_INVALID_RESPONSE"
    | "QUEUE_TRANSACTION_DATABASE_MISMATCH"
   
    | "RUNTIME_DELAY_INVALID"
    | "RUNTIME_DURATION_INVALID"
  >()
  expectTypeOf<CloudflareQueueErrorCode>().toEqualTypeOf<"QUEUE_DEDUPE_NEEDS_KEY" | "QUEUE_IDEMPOTENCY_NEEDS_DATABASE" | "QUEUE_OPERATION_UNSUPPORTED" | "QUEUE_PROVIDER_FAILED" | "RUNTIME_DELAY_INVALID" | "RUNTIME_DURATION_INVALID">()
  expectTypeOf<VercelQueueErrorCode>().toEqualTypeOf<Exclude<QueueErrorCode, "QUEUE_DELAY_TOO_LONG" | "QUEUE_IDEMPOTENCY_NEEDS_DATABASE" | "QUEUE_NETLIFY_SEND_REFUSED" | "QUEUE_OUTBOX_PAYLOAD_UNSUPPORTED" | "QUEUE_PAYLOAD_INVALID" | "QUEUE_TRANSACTION_DATABASE_MISMATCH">>()
})

it("types the codes of each method", () => {
  expectTypeOf<QueueHandle["send"]>().returns.toEqualTypeOf<Promise<Result<QueueSendResult, QueueErrorCode>>>()
  expectTypeOf<QueueHandle["sendBatch"]>().returns.toEqualTypeOf<Promise<Result<QueueSendBatchResult, QueueErrorCode>>>()
  expectTypeOf<QueueHandle["capabilities"]>().toEqualTypeOf<QueueCapabilities>()
  expectTypeOf<CloudflareQueueClient["send"]>().returns.toEqualTypeOf<Promise<Result<QueueSendResult, "QUEUE_DEDUPE_NEEDS_KEY" | "QUEUE_IDEMPOTENCY_NEEDS_DATABASE" | "QUEUE_OPERATION_UNSUPPORTED" | "QUEUE_PROVIDER_FAILED" | "RUNTIME_DELAY_INVALID" | "RUNTIME_DURATION_INVALID">>>()
  expectTypeOf<CloudflareQueueClient["sendBatch"]>().returns.toEqualTypeOf<Promise<Result<QueueSendResult[], "QUEUE_OPERATION_UNSUPPORTED" | "QUEUE_PROVIDER_FAILED" | "RUNTIME_DELAY_INVALID" | "RUNTIME_DURATION_INVALID">>>()
  expectTypeOf<Parameters<CloudflareQueueClient["sendBatch"]>[0][number]["dedupeFor"]>().toEqualTypeOf<undefined>()
  expectTypeOf<NonNullable<Parameters<CloudflareQueueClient["sendBatch"]>[1]>["dedupeFor"]>().toEqualTypeOf<undefined>()
  expectTypeOf<VercelQueueClient["send"]>().returns.toEqualTypeOf<Promise<Result<QueueSendResult, "QUEUE_DEDUPE_NEEDS_KEY" | "QUEUE_DEDUPE_WINDOW_TOO_LONG" | "QUEUE_OPERATION_UNSUPPORTED" | "QUEUE_PROVIDER_FAILED" | "QUEUE_PROVIDER_INVALID_RESPONSE" | "RUNTIME_DELAY_INVALID" | "RUNTIME_DURATION_INVALID">>>()
  expectTypeOf<QueueHandle["defer"]>().returns.toEqualTypeOf<void>()
})

it("narrows Queue results by the error element", async () => {
  const [error, result] = await useQueue("welcome").send({ email: "ada@example.test" })
  if (error) {
    expectTypeOf(error.code).toEqualTypeOf<QueueErrorCode>()
    expectTypeOf(error.why).toEqualTypeOf<string>()
    expectTypeOf(result).toEqualTypeOf<undefined>()
    return
  }
  expectTypeOf(result).toEqualTypeOf<QueueSendResult>()

  const client = useQueue("welcome")
  expectTypeOf(client).not.toMatchTypeOf<PromiseLike<unknown>>()
  expectTypeOf(client.driver).toEqualTypeOf<"cloudflare" | "local" | "netlify" | "postgres" | "vercel">()
})

const welcome = defineQueue<{ email: string }>({ run: ({ payload }) => payload.email })
const audit = defineQueue<{ payload: string, region: string, id: string }>({ run: ({ payload }) => payload.id })

declare module "../src/types.ts" {
  interface QueueRegistry {
    welcome: typeof welcome
    audit: typeof audit
  }
}

interface TopicMessages {
  welcome: { email: string }
  audit: { payload: string, region: string, id: string }
}

it("looks up generic and union payloads without widening dispatch", () => {
  function getPayload<TTopic extends keyof TopicMessages>(topic: TTopic, messages: TopicMessages): QueuePayload<TTopic> {
    return messages[topic]
  }
  expectTypeOf(getPayload<"welcome">).returns.toEqualTypeOf<TopicMessages["welcome"]>()
  expectTypeOf<QueuePayload<keyof TopicMessages>>().toEqualTypeOf<TopicMessages[keyof TopicMessages]>()

  function publish<TTopic extends keyof TopicMessages>(topic: TTopic, payload: QueuePayload<TTopic>) {
    // @ts-expect-error A generic topic could be a union and the payload could fit only one member.
    return useQueue(topic).send(payload)
  }
  expectTypeOf(publish<"welcome">).parameter(1).toEqualTypeOf<TopicMessages["welcome"]>()
})

it("checks dispatch against the selected Queue Definition", async () => {
  const client = useQueue("welcome")
  await client.send({ email: "ada@example.test" }, { delay: "1s" })
  // @ts-expect-error `retention` is a duration string such as "1h".
  await client.send({ email: "ada@example.test" }, { retention: 3600 })
  await client.send({ email: "ada@example.test" }, { delay: new Date(Date.now() + 60_000) })
  await client.send({ email: "ada@example.test" }, { retention: "1 hour" })
  // @ts-expect-error `delay` is a duration string such as "1m", or a Date.
  await client.send({ email: "ada@example.test" }, { delay: 60 })
  // @ts-expect-error `delaySeconds` is now `delay`.
  await client.send({ email: "ada@example.test" }, { delaySeconds: 60 })
  useQueue("audit").defer({ payload: "event", region: "business", id: "row-1" })
  const tx = { $query: async () => [], rollback: (): never => { throw new Error("rollback") } }
  await client.send({ email: "ada@example.test" }, { transaction: tx })
  // @ts-expect-error `defer()` sends after the response, when the transaction has ended.
  client.defer({ email: "ada@example.test" }, { transaction: tx })
  const batchOptions = { delay: "1m" as const, transaction: tx }
  const batchItem = { body: { email: "ada@example.test" }, transaction: tx }
  // @ts-expect-error Batch options cannot carry a transaction.
  await client.sendBatch([{ body: batchItem.body }], batchOptions)
  // @ts-expect-error Batch items cannot carry a transaction.
  await client.sendBatch([batchItem])
  // @ts-expect-error ViteHub generates the message ID. Use `idempotencyKey` to deduplicate.
  await client.send({ email: "ada@example.test" }, { id: "job-1" })
  // @ts-expect-error Payload belongs to welcome, not audit.
  await client.send({ payload: "event", region: "business", id: "row-1" })
  // @ts-expect-error No envelope form remains.
  await client.send({ payload: { email: "ada@example.test" }, delay: "1s" })
  // @ts-expect-error Named clients retain their definition's payload.
  await client.send({ count: 1 })
  if (client.capabilities.contentType) {
    await client.sendBatch([{ payload: { email: "ada@example.test" } }])
    // @ts-expect-error A batch does not accept a message ID.
    await client.sendBatch([{ body: { email: "ada@example.test" } }], { id: "job-1" })
    // @ts-expect-error Batch payloads also belong to the named definition.
    await client.sendBatch([{ body: { count: 1 } }])
  }
  // @ts-expect-error Missing definition name.
  useQueue("missing")
  const name: string = "external-name"
  // @ts-expect-error A name from outside input must be checked against the registry first.
  useQueue(name)
})

it("checks dispatch against all possible queues until the handle name is narrowed", async () => {
  const selected: "welcome" | "audit" = Math.random() > 0.5 ? "welcome" : "audit"
  const queue = useQueue(selected)
  const welcomePayload = { email: "ada@example.test" }
  const auditPayload = { payload: "event", region: "business", id: "row-1" }
  // @ts-expect-error A union name cannot accept input for only one queue.
  await queue.send(welcomePayload)
  // @ts-expect-error Deferred sends must fit every possible queue too.
  queue.defer(auditPayload)
  // @ts-expect-error A batch goes to one queue, not both.
  await queue.sendBatch([{ payload: welcomePayload }, { payload: auditPayload }])
  // @ts-expect-error The selected Queue could be welcome.
  await queue.sendBatch([{ payload: auditPayload }])
  // @ts-expect-error Staged jobs must also fit every possible queue.
  await queue.stage(welcomePayload)

  const commonPayload = { ...welcomePayload, ...auditPayload }
  await queue.send(commonPayload)
  queue.defer(commonPayload)
  await queue.sendBatch([{ payload: commonPayload }])
  await queue.stage(commonPayload)

  if (queue.name === "welcome") {
    await queue.send(welcomePayload)
    queue.defer(welcomePayload)
    await queue.sendBatch([{ payload: welcomePayload }])
    await queue.stage(welcomePayload)
    // @ts-expect-error A narrowed handle still rejects the other queue's payload.
    await queue.send(auditPayload)
  } else {
    await queue.send(auditPayload)
    queue.defer(auditPayload)
    await queue.sendBatch([{ payload: auditPayload }])
  }

  if (selected === "welcome") await useQueue(selected).send(welcomePayload)
  else await useQueue(selected).send(auditPayload)
})

it("types a staged job as a Drizzle batch item", () => {
  expectTypeOf<QueueStagedJob["statement"]>().toExtend<BatchItem<"sqlite">>()
  expectTypeOf<QueueStagedJob["statement"]>().toExtend<BatchItem<"pg">>()
})
