import type { SandboxCapabilities } from "../../../src/index.ts"
import type { AgentSandboxTaskConfig } from "../../../src/task/module-types.ts"
import type { ResolvedTaskSandbox } from "../../../src/task/runtime/provider-loader.ts"
import type { SandboxTaskExecutionProvider } from "../../../src/task/runtime/task-sandbox.ts"

export interface SandboxTaskConformanceHost {
  name: SandboxTaskExecutionProvider
  capabilities: SandboxCapabilities
  setup: () => Promise<void>
  config: () => AgentSandboxTaskConfig
  teardown: () => Promise<void>
  resolve: (config: false | AgentSandboxTaskConfig | undefined) => Promise<ResolvedTaskSandbox>
  within?: <T>(run: () => Promise<T>) => Promise<T>
}
