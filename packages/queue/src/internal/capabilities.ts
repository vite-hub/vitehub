import { defineDriverCapabilities } from "@vite-hub/runtime/capabilities"

import type { Duration } from "@vite-hub/runtime"
import type { QueueDriver, QueueEnqueueOptions } from "../types.ts"

/**
 * What the driver of a Queue can do. `useQueue(name).capabilities` returns it. A send with an option whose flag is
 * `false` returns `QUEUE_OPERATION_UNSUPPORTED` with the reason.
 */
export type QueueCapabilities = {
  /** `defineQueue({ maxBatchSize, maxBatchTimeout })` sets how the host groups jobs into one delivery. */
  readonly batch: boolean
  /** `defineQueue({ deadLetter })` sends a job to another Queue after its last retry. */
  readonly deadLetter: boolean
  /** `send({ contentType })` sets how Cloudflare encodes the payload. */
  readonly contentType: boolean
  /**
   * `send({ delay })` waits before delivery. `max` is the longest delay that the host keeps, such as `"24h"`, or `false`
   * when the driver has no limit. For a longer wait, start a Workflow and call `step.sleep()`.
   */
  readonly delay: { readonly max: Duration | false }
  /** `send({ idempotencyKey })` sends one job for each key. */
  readonly idempotency: boolean
  /** `jobs` reports active claim metadata (`claim: { claimedAt, expiresAt, holder }`) on running jobs. */
  readonly jobClaims: boolean
  /** `jobs` lists, reads, retries and clears the stored jobs of the Queue. */
  readonly jobs: boolean
  /** `send({ region })` picks the Vercel region of the job. */
  readonly region: boolean
  /** `send({ retention })` sets how long the host keeps the job. */
  readonly retention: boolean
  /** `stats()` counts the pending, running and dead jobs of the Queue. */
  readonly stats: boolean
  /** `send({ transaction })` sends the job only when the Database transaction commits: in the postgres jobs table, or through the outbox of the Default Database. */
  readonly transaction: boolean
}

const transactionReason = "keeps jobs outside the Database, so `send({ transaction })` needs a Default Database, whose outbox keeps the job until the commit."

const cloudflareFlags = { batch: true, contentType: true, deadLetter: true, delay: { max: "24h" }, idempotency: true, region: false, retention: false, stats: false, transaction: false } as const
const cloudflareReasons = {
  stats: "The Cloudflare Queue binding has no call that counts the jobs of a queue. Read the backlog in the Cloudflare dashboard or its API.",
  region: "Cloudflare Queues picks the location of the queue. `region` is a Vercel option.",
  retention: "Cloudflare Queues sets retention on the queue, not on one job.",
  transaction: `Cloudflare Queues ${transactionReason}`,
}

/** Cloudflare Queues. */
export const cloudflareQueueCapabilities: QueueCapabilities = defineDriverCapabilities("cloudflare", { ...cloudflareFlags, jobClaims: false, jobs: false }, {
  ...cloudflareReasons,
  jobClaims: "Cloudflare Queues does not expose active worker claim metadata for running jobs.",
  jobs: "Cloudflare Queues has no call that lists or reads the jobs of a queue. Read them in the Cloudflare dashboard.",
})

/** The local driver: jobs in files under `base`, run in this process. */
export const localQueueCapabilities: QueueCapabilities = defineDriverCapabilities("local", { batch: false, contentType: false, deadLetter: false, delay: { max: false }, idempotency: true, jobClaims: true, jobs: true, region: false, retention: false, stats: true, transaction: false }, {
  batch: "The local driver runs one job at a time. `maxBatchSize` and `maxBatchTimeout` are Cloudflare options.",
  contentType: "The local driver keeps payloads as JSON. `contentType` is a Cloudflare option.",
  deadLetter: "The local driver keeps dead jobs. Read them with `jobs.list()`. `deadLetter` is a Cloudflare option.",
  region: "The local driver runs jobs in this process. `region` is a Vercel option.",
  retention: "The local driver keeps a job until it runs or dies. `retention` is a Vercel option.",
  transaction: `The local driver ${transactionReason}`,
})

const postgresReasons = {
  batch: "The postgres driver runs one job at a time. `maxBatchSize` and `maxBatchTimeout` are Cloudflare options.",
  deadLetter: "The postgres driver keeps dead jobs. Read them with `jobs.list()`. `deadLetter` is a Cloudflare option.",
  contentType: "The postgres driver keeps payloads as JSON. `contentType` is a Cloudflare option.",
  region: "The postgres driver keeps jobs in one database. `region` is a Vercel option.",
  retention: "The postgres driver keeps a job until it runs or dies. `retention` is a Vercel option.",
}

/** The postgres driver: jobs in a table of the Database. */
export const postgresQueueCapabilities: QueueCapabilities = defineDriverCapabilities("postgres", { batch: false, contentType: false, deadLetter: false, delay: { max: false }, idempotency: true, jobClaims: true, jobs: true, region: false, retention: false, stats: true, transaction: true }, postgresReasons)

const netlifyFlags = { batch: false, contentType: false, deadLetter: false, delay: { max: "365d" }, idempotency: false, region: false, retention: false, stats: false, transaction: false } as const
const netlifyReasons = {
  batch: "Netlify Async Workloads runs each event alone. `maxBatchSize` and `maxBatchTimeout` are Cloudflare options.",
  deadLetter: "Netlify Async Workloads has no dead letter queue. `deadLetter` is a Cloudflare option.",
  stats: "Netlify Async Workloads has no call that counts the events of a workload. Read them in the Netlify UI.",
  contentType: "Netlify Async Workloads sends payloads as JSON. `contentType` is a Cloudflare option.",
  idempotency: "Netlify Async Workloads has no idempotency key, so each send makes a new event.",
  region: "Netlify Async Workloads runs in the region of the site. `region` is a Vercel option.",
  retention: "Netlify Async Workloads keeps an event until it runs or dies. `retention` is a Vercel option.",
  transaction: `Netlify Async Workloads ${transactionReason}`,
}

/** Netlify Async Workloads. */
export const netlifyQueueCapabilities: QueueCapabilities = defineDriverCapabilities("netlify", { ...netlifyFlags, jobClaims: false, jobs: false }, {
  ...netlifyReasons,
  jobClaims: "Netlify Async Workloads does not expose active worker claim metadata for running events.",
  jobs: "Netlify Async Workloads has no call that lists or reads the events of a workload. Read them in the Netlify UI.",
})

const vercelFlags = { batch: false, contentType: false, deadLetter: false, delay: { max: "7d" }, idempotency: true, region: true, retention: true, stats: false, transaction: false } as const
const vercelReasons = {
  batch: "Vercel Queues delivers one job at a time. `maxBatchSize` and `maxBatchTimeout` are Cloudflare options.",
  deadLetter: "Vercel Queues stops a job after `maxDeliveries`, which the build sets from `retries.limit`, and has no dead letter queue. `deadLetter` is a Cloudflare option.",
  stats: "Vercel Queues has no call that counts the jobs of a topic. Read them in the Vercel dashboard.",
  contentType: "Vercel Queues sends payloads as JSON. `contentType` is a Cloudflare option.",
  transaction: `Vercel Queues ${transactionReason}`,
}

/** Vercel Queues. */
export const vercelQueueCapabilities: QueueCapabilities = defineDriverCapabilities("vercel", { ...vercelFlags, jobClaims: false, jobs: false }, {
  ...vercelReasons,
  jobClaims: "Vercel Queues does not expose active worker claim metadata for running jobs.",
  jobs: "Vercel Queues has no call that lists or reads the jobs of a topic. Read them in the Vercel dashboard.",
})

const localPostgres = defineDriverCapabilities("local", { batch: false, contentType: false, deadLetter: false, delay: { max: false }, idempotency: true, jobClaims: true, jobs: true, region: false, retention: false, stats: true, transaction: false }, {
  ...postgresReasons,
  transaction: `The local driver of \`vite dev\` and tests ${transactionReason}`,
})

const localNetlify = defineDriverCapabilities("netlify", { ...netlifyFlags, jobClaims: true, jobs: true, stats: true }, netlifyReasons)
const localCloudflare = defineDriverCapabilities("cloudflare", { ...cloudflareFlags, deadLetter: false, jobClaims: true, jobs: true, stats: true }, { ...cloudflareReasons, deadLetter: "The local driver keeps dead jobs. Read them with `jobs.list()`." })
const localVercel = defineDriverCapabilities("vercel", { ...vercelFlags, jobClaims: true, jobs: true, stats: true }, vercelReasons)

const capabilities: Readonly<Record<QueueDriver, QueueCapabilities>> = { cloudflare: cloudflareQueueCapabilities, local: localQueueCapabilities, netlify: netlifyQueueCapabilities, postgres: postgresQueueCapabilities, vercel: vercelQueueCapabilities }
const localCapabilities: Readonly<Record<QueueDriver, QueueCapabilities>> = { cloudflare: localCloudflare, local: localQueueCapabilities, netlify: localNetlify, postgres: localPostgres, vercel: localVercel }

/**
 * The capabilities of the jobs that follow the rules of `rules`. `local` is `true` when the local driver or test mode
 * stores the jobs: it follows the limits of `rules`, keeps its jobs where `jobs` reads them, and has no Postgres transaction.
 */
export function queueCapabilities(rules: QueueDriver, local = false): QueueCapabilities {
  return (local ? localCapabilities : capabilities)[rules]
}

export type QueueCapabilityOption = Extract<keyof QueueEnqueueOptions, "contentType" | "dedupeFor" | "idempotencyKey" | "region" | "retention" | "transaction">

/** The capability flag that each enqueue option needs. */
export const queueOptionCapabilities: Readonly<Record<QueueCapabilityOption, keyof QueueCapabilities>> = {
  contentType: "contentType",
  dedupeFor: "idempotency",
  idempotencyKey: "idempotency",
  region: "region",
  retention: "retention",
  transaction: "transaction",
}

const optionNames: readonly QueueCapabilityOption[] = ["contentType", "dedupeFor", "idempotencyKey", "region", "retention", "transaction"]

/** The enqueue options that fail with `QUEUE_OPERATION_UNSUPPORTED` under these capabilities. */
export function queueUnsupportedEnqueueOptions(flags: QueueCapabilities): QueueCapabilityOption[] {
  return optionNames.filter(name => !flags[queueOptionCapabilities[name]])
}
