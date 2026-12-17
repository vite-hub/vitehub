import { defineOperation, table } from "@vite-hub/internal/operations"
import * as v from "valibot"

import { queueJobsMaxLimit } from "./internal/jobs-limit.ts"

import type { AnyOperation, OperationDefinition, OperationInit } from "@vite-hub/internal/operations"
import type { QueueOutboxEntry, QueueOutboxSweepResult } from "./types.ts"
import type { LocalQueueJob, LocalQueueJobDetail, QueueJobsClearInput, QueueJobsListInput, QueueJobsListResult, QueueJobsRetryInput, QueueListResult, QueueRetryDeadResult, QueueSendOperationInput, QueueSendOperationResult } from "./runtime/operations.ts"

const runtime = () => import("./runtime/operations.ts")

function defineQueueOperation<Input, Output>(definition: Omit<OperationInit<Input, Output> & { name: string }, "section" | "user">): OperationDefinition<Input, Output> {
  return defineOperation({ ...definition, section: "queues", user: false })
}

const list = defineQueueOperation<Record<string, never>, QueueListResult>({
  description: "List the Queue Definitions of the app, the provider that sends their jobs, and each queue's concurrency limit with its scope: `deployment` on Cloudflare and Vercel, `process` on local and postgres. The local and postgres providers also report where they store jobs and the job counts.",
  input: v.strictObject({}),
  kind: "read",
  mcp: { catalog: true },
  name: "queue.list",
  run: async () => (await runtime()).listQueues(),
})

const send = defineQueueOperation<QueueSendOperationInput, QueueSendOperationResult>({
  cli: { positional: ["queue", "payload"] },
  description: "Send one job to a Queue Definition. The payload is a JSON value.",
  input: v.strictObject({
    delay: v.optional(v.pipe(v.string(), v.minLength(1), v.description("Time before delivery, such as 1m or 30s."))),
    idempotencyKey: v.optional(v.pipe(v.string(), v.minLength(1))),
    payload: v.unknown(),
    queue: v.pipe(v.string(), v.minLength(1)),
  }),
  invoke: true,
  kind: "write",
  mcp: { catalog: true },
  name: "queue.send",
  run: async input => (await runtime()).sendToQueue(input),
  report: () => "Sent the job to the Queue.",
})

const queueName = v.pipe(v.string(), v.minLength(1))
const jobId = v.pipe(v.string(), v.minLength(1))

const isoTime = (time: Date) => new Date(time).toISOString()

function nextTime(job: LocalQueueJob): string {
  if (job.state === "dead") return job.failedAt ? isoTime(job.failedAt) : "-"
  return job.state === "running" ? "now" : isoTime(job.availableAt)
}

function formatJobs(result: QueueJobsListResult): string {
  const header = `Jobs in ${result.base} (${result.rules} rules)\n  driver: ${result.driver}\n`
  if (result.jobs.length === 0) return `${header}No jobs.\n`
  return `${header}${table([
    ["JOB", "QUEUE", "STATE", "ATTEMPTS", "NEXT OR FAILED AT", "ERROR"],
    ...result.jobs.map(job => [job.id, job.queue, job.state, String(job.attempts), nextTime(job), job.error?.message ?? "-"]),
  ])}\n${result.cursor ? `Keep any --queue and --state filters unchanged.\nNext page: --cursor ${result.cursor}\n` : ""}`
}

function formatJob({ job }: { job: LocalQueueJobDetail }): string {
  return [
    `Job: ${job.id}`,
    `Queue: ${job.queue}`,
    `State: ${job.state}`,
    `Attempts: ${job.attempts}`,
    `Enqueued at: ${isoTime(job.enqueuedAt)}`,
    `${job.state === "dead" ? "Failed at" : "Next delivery"}: ${nextTime(job)}`,
    ...(job.expiresAt ? [`Expires at: ${isoTime(job.expiresAt)}`] : []),
    ...(job.claim?.claimedAt ? [`Claimed at: ${isoTime(job.claim.claimedAt)}`] : []),
    ...(job.claim?.expiresAt ? [`Claim expires at: ${isoTime(job.claim.expiresAt)}`] : []),
    ...(job.claim?.holder ? [`Claim holder: ${job.claim.holder}`] : []),
    ...(job.idempotencyKey ? [`Idempotency key: ${job.idempotencyKey}`] : []),
    ...(job.error ? [`Error: ${job.error.code ? `${job.error.code} ` : ""}${job.error.message}`] : []),
    ...(job.error?.stack ? ["Stack:", job.error.stack] : []),
    ...(job.file ? [`File: ${job.file}`] : []),
    "Payload:",
    JSON.stringify(job.payload ?? null, null, 2),
    "",
  ].join("\n")
}

const jobsList = defineQueueOperation<QueueJobsListInput, QueueJobsListResult>({
  cli: { command: ["queue", "jobs", "list"], format: formatJobs },
  description: "List the stored Queue jobs, newest first: pending, running, and dead jobs, from the local or postgres provider. A page has at most 1,000 jobs. When more jobs exist, pass the result's `cursor` and keep any `queue` and `state` filters unchanged to read the next page. In `vite dev` every job runs in the dev server, so this lists them for any provider.",
  input: v.strictObject({
    cursor: v.optional(v.pipe(v.string(), v.description("The `cursor` of the previous page."))),
    limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(queueJobsMaxLimit), v.description("Page size, from 1 to 1000. Default: 1000."))),
    queue: v.optional(queueName),
    state: v.optional(v.picklist(["dead", "pending", "running"])),
  }),
  kind: "read",
  mcp: { catalog: true },
  name: "queue.jobs-list",
  run: async input => (await runtime()).listQueueJobs(input),
})

const jobsShow = defineQueueOperation<{ id: string }, { job: LocalQueueJobDetail }>({
  cli: { command: ["queue", "jobs", "get"], format: formatJob, positional: ["id"] },
  description: "Show one stored Queue job by message ID, with its payload, attempts, and last error.",
  input: v.strictObject({ id: jobId }),
  kind: "read",
  mcp: { catalog: true },
  name: "queue.jobs-show",
  run: async input => (await runtime()).showQueueJob(input.id),
})

function formatRetry(result: { job: LocalQueueJob } | QueueRetryDeadResult): string {
  if ("job" in result) return `${JSON.stringify(result, null, 2)}\n`
  const retried = `Retried ${result.retried} dead job${result.retried === 1 ? "" : "s"}.\n`
  if (!result.skipped.length) return retried
  return `${retried}Skipped ${result.skipped.length} dead job${result.skipped.length === 1 ? "" : "s"} whose idempotency key a newer job holds:\n${result.skipped.join("\n")}\n`
}

const jobsRetry = defineQueueOperation<QueueJobsRetryInput, { job: LocalQueueJob } | QueueRetryDeadResult>({
  cli: { command: ["queue", "jobs", "retry"], format: formatRetry, positional: ["id"] },
  description: "Run a stored Queue job now, by message ID. A dead job gets a new set of attempts. With `queue` and `state: dead` instead of an ID, every dead job of that queue runs again, in batches of 500, and a dead job whose idempotency key a newer job holds is skipped. The call returns before the handlers end.",
  input: v.pipe(
    v.strictObject({
      id: v.optional(jobId),
      queue: v.optional(queueName),
      state: v.optional(v.pipe(v.literal("dead"), v.description("With `queue`: retry every dead job of that queue."))),
    }),
    v.check(input => input.id === undefined ? input.queue !== undefined && input.state === "dead" : input.queue === undefined && input.state === undefined, "Pass a job `id`, or `queue` with `state: \"dead\"`."),
  ),
  invoke: true,
  kind: "write",
  mcp: { catalog: true },
  name: "queue.jobs-retry",
  run: async input => input.id === undefined
    ? (await runtime()).retryDeadQueueJobs(input.queue!)
    : (await runtime()).retryQueueJob(input.id),
  report: () => "Ran the stored job again.",
})

const jobsClear = defineQueueOperation<QueueJobsClearInput, { cleared: number }>({
  cli: { command: ["queue", "jobs", "clear"], format: ({ cleared }) => `Removed ${cleared} job${cleared === 1 ? "" : "s"}.\n` },
  description: "Remove the stored Queue jobs that match, pending and dead. Running jobs stay.",
  input: v.strictObject({
    queue: v.optional(queueName),
    state: v.optional(v.picklist(["dead", "pending"])),
  }),
  kind: "destructive",
  mcp: { catalog: true },
  name: "queue.jobs-clear",
  run: async input => (await runtime()).clearQueueJobs(input),
  report: output => `Removed ${output.cleared} stored ${output.cleared === 1 ? "job" : "jobs"}.`,
})

function formatOutbox({ entries }: { entries: QueueOutboxEntry[] }): string {
  if (entries.length === 0) return "No outbox jobs.\n"
  return `${table([
    ["ID", "QUEUE", "STATE", "ATTEMPTS", "NEXT ATTEMPT OR SENT AT", "ERROR"],
    ...entries.map(entry => [entry.id, entry.topic, entry.state, String(entry.attempts), new Date(entry.sentAt ?? entry.nextAttemptAt).toISOString(), entry.lastError ?? "-"]),
  ])}\n`
}

const outboxList = defineQueueOperation<{ limit?: number, queue?: string, state?: QueueOutboxEntry["state"] }, { entries: QueueOutboxEntry[] }>({
  cli: { command: ["queue", "outbox", "list"], format: formatOutbox },
  description: "List the jobs in the outbox of the Default Database, newest first. `send()` with `transaction` and `stage()` keep a job there until it is sent: `pending` jobs wait for a send, `failed` jobs used all 10 attempts, and `sent` jobs stay for 7 days.",
  input: v.strictObject({
    limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(1000), v.description("Jobs to list, from 1 to 1000. Default: 100."))),
    queue: v.optional(queueName),
    state: v.optional(v.picklist(["failed", "pending", "sent"])),
  }),
  kind: "read",
  mcp: { catalog: true },
  name: "queue.outbox-list",
  run: async input => (await runtime()).listQueueOutbox(input),
})

const outboxSweep = defineQueueOperation<{ limit?: number }, QueueOutboxSweepResult>({
  cli: { command: ["queue", "outbox", "sweep"], format: result => `Sent ${result.sent}, pending ${result.pending}, failed ${result.failed}, pruned ${result.pruned}.\n` },
  description: "Send the due pending jobs of the outbox, 50 at most by default, and delete sent jobs older than 7 days. A job whose send fails waits 30 seconds, then twice as long each time, at most one hour.",
  input: v.strictObject({
    limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(1000), v.description("Jobs to send, from 1 to 1000. Default: 50."))),
  }),
  invoke: true,
  kind: "write",
  mcp: { catalog: true },
  name: "queue.outbox-sweep",
  run: async input => (await runtime()).sweepQueueOutboxNow(input),
  report: output => `Sent ${output.sent} outbox ${output.sent === 1 ? "job" : "jobs"}.`,
})

const outboxRetry = defineQueueOperation<{ id: string }, { retried: boolean }>({
  cli: { command: ["queue", "outbox", "retry"], format: ({ retried }) => retried ? "The job is pending again. The next sweep sends it.\n" : "No failed outbox job has this ID.\n", positional: ["id"] },
  description: "Make a failed outbox job pending again, with 10 new attempts. The next sweep sends it.",
  input: v.strictObject({ id: jobId }),
  invoke: true,
  kind: "write",
  mcp: { catalog: true },
  name: "queue.outbox-retry",
  run: async input => (await runtime()).retryQueueOutbox(input.id),
  report: output => output.retried ? "The failed outbox job is pending again." : "No failed outbox job has this ID.",
})

/**
 * The `queue.*` operations: list and send, and the stored jobs of the local and postgres providers. `vite dev` runs
 * every job with the local provider. Cloudflare and Vercel do not let a producer read their queue, so the job
 * operations fail there. The outbox operations work on every provider when the app has a Default Database.
 */
export const queueOperations: readonly AnyOperation[] = [list, send, jobsList, jobsShow, jobsRetry, jobsClear, outboxList, outboxSweep, outboxRetry]

export type { LocalQueueJob, LocalQueueJobDetail, QueueJobsClearInput, QueueJobsListInput, QueueJobsListResult, QueueJobsRetryInput, QueueListResult, QueueRetryDeadResult, QueueSendOperationInput, QueueSendOperationResult }
