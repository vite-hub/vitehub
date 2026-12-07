import type { SandboxTaskCapabilities } from "../../../src/task/capabilities.ts"
import type { SandboxTaskConfig } from "../../../src/task/module-types.ts"
import type { ResolvedTaskSandbox } from "../../../src/task/runtime/provider-loader.ts"
import type { SandboxTaskExecutionProvider } from "../../../src/task/runtime/task-sandbox.ts"

export interface SandboxTaskConformanceHost {
  name: SandboxTaskExecutionProvider
  capabilities: SandboxTaskCapabilities
  setup: () => Promise<void>
  config: () => SandboxTaskConfig
  teardown: () => Promise<void>
  resolve: (config: false | SandboxTaskConfig | undefined) => Promise<ResolvedTaskSandbox>
  within?: <T>(run: () => Promise<T>) => Promise<T>
}
