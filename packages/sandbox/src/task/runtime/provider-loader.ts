import type { Sandbox } from '../../index.ts'
import type { SandboxTaskCapabilities } from '../capabilities.ts'
import type { ResolvedSandboxTaskOptions, SandboxTaskDefinitionDriverOptions } from '../module-types'
import type { SandboxTaskDriver } from '../module-types'
import type { SandboxTaskExecutionProvider } from './task-sandbox'
import { sandboxTaskErrorDiagnostics } from "../error-diagnostics.ts"

export interface ResolvedTaskSandbox {
  /** The capabilities of the driver that runs the Task. */
  capabilities: SandboxTaskCapabilities
  check?: (signal?: AbortSignal) => Promise<void>
  provider: SandboxTaskExecutionProvider
  /** The Sandbox of the Task. With `snapshot`, it starts from that snapshot. Only drivers with `capabilities.warmStart` take it. */
  resolveSandbox: (requirements: readonly string[], snapshot?: string) => Promise<Sandbox>
  sandboxId?: string
}

export interface SandboxTaskRuntimeProvider {
  resolveTaskSandbox: (
    options: {
      local: ResolvedSandboxTaskOptions
      provider: SandboxTaskDefinitionDriverOptions & { driver: SandboxTaskDriver }
    } | any,
  ) => Promise<ResolvedTaskSandbox>
}

const dynamicImport = new Function('specifier', 'return import(specifier)') as <T>(specifier: string) => Promise<T>

export async function loadSandboxTaskRuntimeProvider(provider: SandboxTaskDriver): Promise<SandboxTaskRuntimeProvider> {
  if (provider === 'cloudflare') {
    const { resolveCloudflareTaskSandbox } = await dynamicImport<typeof import('./providers/cloudflare')>('./providers/cloudflare.js')
    return { resolveTaskSandbox: resolveCloudflareTaskSandbox }
  }

  if (provider === 'container') {
    const { resolveContainerTaskSandbox } = await dynamicImport<typeof import('./providers/container')>('./providers/container.js')
    return { resolveTaskSandbox: resolveContainerTaskSandbox }
  }

  if (provider === 'vercel') {
    const { resolveVercelTaskSandbox } = await dynamicImport<typeof import('./providers/vercel')>('./providers/vercel.js')
    return { resolveTaskSandbox: resolveVercelTaskSandbox }
  }

  throw sandboxTaskErrorDiagnostics.SANDBOX_TASK_R0068({ message: `[vitehub] Unsupported sandbox provider: ${provider}` })
}
