import type { SandboxCapabilities, SandboxDriver, SandboxDriverName, UseSandboxOptions } from "../../src/index.ts"

export interface SandboxConformanceHost {
  name: SandboxDriverName
  column: string
  capabilities: SandboxCapabilities
  port: number
  setup: () => Promise<void>
  driver: () => SandboxDriver
  options?: () => Omit<UseSandboxOptions, "driver">
  teardown: () => Promise<void>
}
