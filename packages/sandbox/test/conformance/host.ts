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
  extended?: () => readonly number[]
  networkPolicies?: () => readonly unknown[]
  snapshotExpirations?: () => readonly (number | undefined)[]
  credentialRequest?: (host: string, headers: Record<string, string>) => Promise<Record<string, string>>
}
