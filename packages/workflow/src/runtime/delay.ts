import { parseDelay } from "@vite-hub/runtime/duration"

import type { WorkflowStartDelay } from "../types.ts"

/**
 * The time in milliseconds when a delayed run starts, or `undefined` when the run starts now. A `Date` in the past
 * starts now. A duration that is not valid, such as `"soon"` or `60`, throws `RUNTIME_DURATION_INVALID`. An invalid
 * `Date`, or a time that a `Date` cannot hold, throws `RUNTIME_DELAY_INVALID`.
 */
export function resolveWorkflowStartAt(delay: WorkflowStartDelay | undefined, now = Date.now()): number | undefined {
  if (delay === undefined) return undefined
  const milliseconds = parseDelay(delay, { now, option: "delay" })
  return milliseconds > 0 ? now + milliseconds : undefined
}

/** Holds the start time of a delayed run in the Cloudflare params, next to the payload. The handler never sees it. */
export const workflowStartAtKey = "~vitehubStartAt"

/** The registry symbol of the Vercel build: a map from each Workflow name to the DevKit ID of its generated entry. */
export const vercelNativeRegistryKey = "vitehub.vercel.nativeWorkflowRegistry"

function hasDelayedRunShape(params: unknown): params is { [workflowStartAtKey]: number, payload?: unknown } {
  if (typeof params !== "object" || params === null || !(workflowStartAtKey in params) || typeof params[workflowStartAtKey] !== "number") return false
  return Object.keys(params).every(key => key === workflowStartAtKey || key === "payload")
}

/**
 * Cloudflare `create()` has no delay, so a delayed run sends its start time next to the payload.
 * Wrap a matching user payload with time `0` so the runner can unwrap it once and start immediately.
 */
export function toCloudflareStartParams(payload: unknown, startAt: number | undefined): unknown {
  if (startAt === undefined && !hasDelayedRunShape(payload)) return payload
  return { [workflowStartAtKey]: startAt ?? 0, payload }
}

/** Reads the params of a Cloudflare run. The handler gets only the payload. Start time `0` means that the run starts now. */
export function fromCloudflareStartParams(params: unknown): { payload: unknown, startAt?: number } {
  if (!hasDelayedRunShape(params)) return { payload: params }
  const { [workflowStartAtKey]: startAt, payload } = params
  return startAt === 0 ? { payload } : { payload, startAt }
}
