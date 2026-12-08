import { defineDriverCapabilities } from "@vite-hub/runtime/capabilities"

import type { SandboxTaskCapabilities } from "./capabilities.ts"

const pending = "The Sandbox Task driver is not known. Set `sandbox.tasks.driver`, or run on a host that has a Sandbox."

export const unresolvedSandboxTaskCapabilities: SandboxTaskCapabilities = defineDriverCapabilities("custom", {
  execStdin: false,
  spawn: false,
  ports: false,
  rename: false,
  hostCwd: false,
  homeState: false,
  resources: false,
  networkPolicy: false,
  credentials: false,
  fetch: false,
  status: false,
  extend: false,
  networkPolicyUpdate: false,
  pty: false,
  resume: false,
  snapshot: false,
  reuse: false,
  warmStart: false,
}, {
  execStdin: pending,
  spawn: pending,
  ports: pending,
  rename: pending,
  hostCwd: pending,
  homeState: pending,
  resources: pending,
  networkPolicy: pending,
  credentials: pending,
  fetch: pending,
  status: pending,
  extend: pending,
  networkPolicyUpdate: pending,
  pty: pending,
  resume: pending,
  snapshot: pending,
  reuse: pending,
  warmStart: pending,
})
