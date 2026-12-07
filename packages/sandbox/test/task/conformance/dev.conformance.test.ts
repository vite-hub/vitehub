import { localTaskCapabilities as capabilities } from "../../../src/task/capabilities.ts"
import { resolveLocalTaskSandbox } from "../../../src/task/runtime/providers/local.ts"
import { defineSandboxTaskConformance } from "./spec.ts"

defineSandboxTaskConformance({
  name: "local",
  capabilities,
  async setup() {},
  config: () => ({ driver: "vercel", unsafeHostProcess: true }),
  resolve: resolveLocalTaskSandbox,
  async teardown() {},
})
