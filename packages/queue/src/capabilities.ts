import { defineDriverCapabilities } from "@vite-hub/runtime/capabilities"

import type { Duration } from "@vite-hub/runtime"
import type { QueueDriver, QueueEnqueueOptions } from "./types.ts"

/**
 * What the driver of a Queue can do. `useQueue(name).capabilities` returns it. A send with an option whose flag is
 * `false` returns `QUEUE_OPERATION_UNSUPPORTED` with the reason.
 */
export type QueueCapabilities = {
  /** `send({ contentType })` sets how Cloudflare encodes the payload. */
  readonly contentType: boolean
  /**
   * `send({ delay })` waits before delivery. `max` is the longest delay that the host keeps, such as `"24h"`, or `false`
   * when the driver has no limit. For a longer wait, start a Workflow and call `step.sleep()`.
   */
  readonly delay: { readonly max: Duration | false }
  /** `send({ idempotencyKey })` sends one job for each key. */
  readonly idempotency: boolean
  /** `send({ region })` picks the Vercel region of the job. */
  readonly region: boolean
  /** `send({ retention })` sets how long the host keeps the job. */
  readonly retention: boolean
  /** `send({ transaction })` saves the job in a Postgres transaction. */
  readonly transaction: boolean
}

const transactionReason = "cannot join a Database transaction, because it keeps jobs outside Postgres."

const cloudflare = defineDriverCapabilities("cloudflare", { contentType: true, delay: { max: "24h" }, idempotency: false, region: false, retention: false, transaction: false }, {
  idempotency: "Cloudflare Queues has no idempotency key, so each send makes a new job.",
  region: "Cloudflare Queues picks the location of the queue. `region` is a Vercel option.",
  retention: "Cloudflare Queues sets retention on the queue, not on one job.",
  transaction: `Cloudflare Queues ${transactionReason}`,
})

const local = defineDriverCapabilities("local", { contentType: false, delay: { max: false }, idempotency: true, region: false, retention: false, transaction: false }, {
  contentType: "The local driver keeps payloads as JSON. `contentType` is a Cloudflare option.",
  region: "The local driver runs jobs in this process. `region` is a Vercel option.",
  retention: "The local driver keeps a job until it runs or dies. `retention` is a Vercel option.",
  transaction: `The local driver ${transactionReason}`,
})

const postgresReasons = {
  contentType: "The postgres driver keeps payloads as JSON. `contentType` is a Cloudflare option.",
  region: "The postgres driver keeps jobs in one database. `region` is a Vercel option.",
  retention: "The postgres driver keeps a job until it runs or dies. `retention` is a Vercel option.",
}

const postgres = defineDriverCapabilities("postgres", { contentType: false, delay: { max: false }, idempotency: true, region: false, retention: false, transaction: true }, postgresReasons)

const vercel = defineDriverCapabilities("vercel", { contentType: false, delay: { max: "7d" }, idempotency: true, region: true, retention: true, transaction: false }, {
  contentType: "Vercel Queues sends payloads as JSON. `contentType` is a Cloudflare option.",
  transaction: `Vercel Queues ${transactionReason}`,
})

const localPostgres = defineDriverCapabilities("local", { contentType: false, delay: { max: false }, idempotency: true, region: false, retention: false, transaction: false }, {
  ...postgresReasons,
  transaction: `The local driver of \`vite dev\` and tests ${transactionReason}`,
})

const capabilities: Readonly<Record<QueueDriver, QueueCapabilities>> = { cloudflare, local, postgres, vercel }

/**
 * The capabilities of the jobs that follow the rules of `rules`. `local` is `true` when the local driver or test mode
 * stores the jobs: it follows the limits of `rules`, but it has no Postgres transaction.
 */
export function queueCapabilities(rules: QueueDriver, local = false): QueueCapabilities {
  return local && rules === "postgres" ? localPostgres : capabilities[rules]
}

export type QueueCapabilityOption = Extract<keyof QueueEnqueueOptions, "contentType" | "idempotencyKey" | "region" | "retention" | "transaction">

/** The capability flag that each enqueue option needs. */
export const queueOptionCapabilities: Readonly<Record<QueueCapabilityOption, keyof QueueCapabilities>> = {
  contentType: "contentType",
  idempotencyKey: "idempotency",
  region: "region",
  retention: "retention",
  transaction: "transaction",
}

const optionNames: readonly QueueCapabilityOption[] = ["contentType", "idempotencyKey", "region", "retention", "transaction"]

/** The enqueue options that fail with `QUEUE_OPERATION_UNSUPPORTED` under these capabilities. */
export function queueUnsupportedEnqueueOptions(flags: QueueCapabilities): QueueCapabilityOption[] {
  return optionNames.filter(name => !flags[queueOptionCapabilities[name]])
}
