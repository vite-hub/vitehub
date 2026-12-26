/**
 * The Nitro route that runs one Netlify Async Workloads delivery. The generated workload function of each Queue
 * Definition posts `{ queue, id, attempt, data }` here and maps the JSON answer to an Async Workloads result:
 *
 * - `{ outcome: "done" }`: the handler succeeded.
 * - `{ outcome: "retry", delayMs }`: run the job again after `delayMs`, from `job.retry()` or a retryable error.
 * - `{ outcome: "fail", message }`: do not run the job again. Netlify moves the event to its dead letters.
 *
 * The workload forwards the `Authorization` header that Netlify sent it. This route accepts only a bearer token equal
 * to one of the `AWL_API_KEY` variables, as the Async Workloads functions do. It does not handle attempt limits of
 * Netlify itself: `maxRetries` of the workload matches `retries.limit`.
 */
import { createHash, timingSafeEqual } from "node:crypto"

import { isRecord } from "@vite-hub/internal/object"

import { createQueueDeliveryErrorReport, emitQueueFailed, isNonRetryableQueueError, reportQueueDeliveryError } from "../internal/delivery-error.ts"
import { queueRetryPolicy } from "../internal/retries.ts"
import { runQueueJob } from "../internal/run-handler.ts"
import { loadQueueDefinition, missingQueueDefinitionError } from "../internal/runtime/state.ts"

export type NetlifyQueueDeliveryOutcome =
  | { outcome: "done" }
  | { delayMs: number, outcome: "retry" }
  | { message: string, outcome: "fail" }

interface NetlifyQueueDelivery {
  attempt: number
  data: unknown
  id: string
  queue: string
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest()
}

function readApiKeys(env: Record<string, string | undefined>): string[] {
  return Object.entries(env).flatMap(([name, value]) => /^AWL_API_KEY(?:_P\d+)?$/.test(name) && value ? [value] : [])
}

/** Returns `true` when `authorization` is `Bearer <key>` for one of the `AWL_API_KEY` variables. */
export function isNetlifyQueueDeliveryAuthorized(authorization: string | null, env: Record<string, string | undefined> = process.env): boolean {
  const token = /^bearer\s+(\S+)$/i.exec(authorization?.trim() ?? "")?.[1]
  if (!token) return false
  const received = digest(token)
  return readApiKeys(env).some(key => timingSafeEqual(digest(key), received))
}

function parseDelivery(value: unknown): NetlifyQueueDelivery | undefined {
  if (!isRecord(value)) return
  const { attempt, data, id, queue } = value
  if (typeof queue !== "string" || !queue || typeof id !== "string" || !id) return
  if (typeof attempt !== "number" || !Number.isInteger(attempt) || attempt < 0) return
  return { attempt, data, id, queue }
}

async function runDelivery(delivery: NetlifyQueueDelivery): Promise<NetlifyQueueDeliveryOutcome> {
  const definition = await loadQueueDefinition(delivery.queue)
  if (!definition) throw missingQueueDefinitionError(delivery.queue)
  const retries = queueRetryPolicy(definition.retries)
  const attempts = delivery.attempt + 1
  try {
    const retryLater = await runQueueJob(definition, { attempts, id: delivery.id, payload: delivery.data }, delivery.queue)
    return retryLater ? { delayMs: retryLater.delaySeconds * 1000, outcome: "retry" } : { outcome: "done" }
  }
  catch (error) {
    const context = { attempts, id: delivery.id, provider: "netlify", queue: delivery.queue } as const
    reportQueueDeliveryError(error, context)
    if (attempts > retries.limit || isNonRetryableQueueError(error)) {
      await emitQueueFailed(delivery.queue, delivery.id, createQueueDeliveryErrorReport(error, context).error)
      return { message: "[vitehub] Queue Delivery failed.", outcome: "fail" }
    }
    return { delayMs: retries.delayMs(attempts), outcome: "retry" }
  }
}

/** Handles one delivery request from a generated Netlify workload. */
export async function handleHostedNetlifyQueueRequest(request: Request): Promise<Response> {
  if (request.method !== "POST") return new Response(null, { status: 405 })
  if (!isNetlifyQueueDeliveryAuthorized(request.headers.get("authorization"))) return new Response(null, { status: 401 })
  const delivery = parseDelivery(await request.json().catch(() => undefined))
  if (!delivery) return new Response(null, { status: 400 })
  return Response.json(await runDelivery(delivery))
}
