import * as v from "valibot"

import { queueErrorDiagnostics } from "../error-diagnostics.ts"
import { queueJobsMaxLimit } from "./jobs-limit.ts"

const cursorSchema = v.strictObject({
  at: v.pipe(v.string(), v.minLength(1), v.maxLength(64)),
  id: v.pipe(v.string(), v.minLength(1), v.maxLength(512)),
})

/** The position after the last job of a page: its `created_at` and its unique `id`, which orders jobs created at the same time. */
export type QueueJobsCursor = v.InferOutput<typeof cursorSchema>

export function encodeQueueJobsCursor(position: QueueJobsCursor): string {
  return Buffer.from(JSON.stringify(position)).toString("base64url")
}

export function decodeQueueJobsCursor(cursor: string): QueueJobsCursor {
  try {
    return v.parse(cursorSchema, JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")))
  }
  catch {
    throw queueErrorDiagnostics.QUEUE_JOBS_CURSOR_INVALID()
  }
}

/** Reads `limit`: at most `queueJobsMaxLimit`, and `queueJobsMaxLimit` when it is not set. */
export function queueJobsLimit(limit: number | undefined): number {
  return Math.min(Math.max(Math.trunc(limit ?? queueJobsMaxLimit), 1), queueJobsMaxLimit)
}
