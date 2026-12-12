import { defineDriverCapabilities } from "@vite-hub/runtime/capabilities"

import type { WorkflowCapabilities } from "./types.ts"

export const cloudflareCapabilities: WorkflowCapabilities = defineDriverCapabilities("cloudflare", {
  backoffs: ["constant", "linear", "exponential"],
  cancel: true,
  concurrency: true,
  customId: true,
  delay: true,
  durable: true,
  list: false,
  pause: true,
  restart: true,
  resume: true,
  retryMaxDelay: false,
  sendEvent: true,
  startBatch: true,
  stepInspection: false,
}, {
  list: "The Workflows binding has no call that lists the instances of a Workflow.",
  retryMaxDelay: "A Cloudflare step retry takes a delay and a backoff, and has no longest wait.",
  stepInspection: "The Cloudflare Workflows binding does not expose individual step state on run reads.",
})

/** Inline runs live in the memory of this process. A restart of the server loses them. */
export const inlineWorkflowCapabilities: WorkflowCapabilities = defineDriverCapabilities("inline", {
  backoffs: ["constant", "linear", "exponential"],
  cancel: true,
  concurrency: true,
  customId: true,
  delay: true,
  durable: false,
  list: true,
  pause: true,
  restart: true,
  resume: true,
  retryMaxDelay: true,
  sendEvent: true,
  startBatch: true,
  stepInspection: false,
}, {
  durable: "Inline runs live in the memory of this process, so a restart of the server loses them.",
  stepInspection: "Inline runs execute in process memory and do not populate individual steps on run reads.",
})

/** DevKit has no pause, resume, restart or concurrency limit. */
export const vercelCapabilities: WorkflowCapabilities = defineDriverCapabilities("vercel", {
  backoffs: ["constant", "linear", "exponential"],
  cancel: true,
  concurrency: false,
  customId: true,
  delay: true,
  durable: true,
  list: true,
  pause: false,
  restart: false,
  resume: false,
  retryMaxDelay: true,
  sendEvent: true,
  startBatch: true,
  stepInspection: true,
}, {
  concurrency: "Workflow DevKit has no shared counter that a concurrency limit needs, so the build fails.",
  pause: "Workflow DevKit has no call that pauses a run.",
  restart: "Workflow DevKit has no call that runs a finished run again.",
  resume: "Workflow DevKit has no paused run to resume.",
})

export const openWorkflowCapabilities: WorkflowCapabilities = defineDriverCapabilities("openworkflow", {
  backoffs: ["constant", "linear", "exponential"],
  cancel: true,
  concurrency: true,
  customId: true,
  delay: true,
  durable: true,
  list: true,
  pause: false,
  restart: true,
  resume: false,
  retryMaxDelay: true,
  sendEvent: true,
  startBatch: true,
  stepInspection: true,
}, {
  pause: "OpenWorkflow has no call that pauses a run.",
  resume: "OpenWorkflow has no paused run to resume.",
})
