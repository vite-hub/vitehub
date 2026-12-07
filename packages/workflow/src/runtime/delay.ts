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

/** Cloudflare `create()` has no delay, so a delayed run sends its start time next to the payload. */
export function toCloudflareStartParams(payload: unknown, startAt: number | undefined): unknown {
  return startAt === undefined ? payload : { [workflowStartAtKey]: startAt, payload }
}

/** Reads the params of a Cloudflare run. The handler gets only the payload. */
export function fromCloudflareStartParams(params: unknown): { payload: unknown, startAt?: number } {
  if (typeof params !== "object" || params === null || !(workflowStartAtKey in params)) return { payload: params }
  const startAt = params[workflowStartAtKey]
  const keys = Object.keys(params)
  if (typeof startAt !== "number" || !keys.every(key => key === workflowStartAtKey || key === "payload")) return { payload: params }
  return { payload: "payload" in params ? params.payload : undefined, startAt }
}
