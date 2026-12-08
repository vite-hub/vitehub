import type { ShellCapabilities, ShellDriver } from "../../src/index.ts"

export interface ShellConformanceHost {
  name: string
  column: string
  capabilities: ShellCapabilities
  setup: (files: Record<string, string>) => Promise<void>
  driver: () => ShellDriver
  cwd: () => string
  teardown: () => Promise<void>
}
