import { defineCapabilities } from "@vite-hub/runtime/capabilities"

import type { WorkflowCapabilities } from "../types.ts"

export const cloudflareCapabilities: WorkflowCapabilities = defineCapabilities("cloudflare", {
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
}, {
  list: "The Workflows binding has no call that lists the instances of a Workflow.",
  retryMaxDelay: "A Cloudflare step retry takes a delay and a backoff, and has no longest wait.",
})
