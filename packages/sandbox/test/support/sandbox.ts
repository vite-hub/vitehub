import { onTestFinished } from "vitest"

import type {
  SandboxDefinition,
  SandboxOpenOptions,
  SandboxRuntime,
  SandboxSession,
} from "../../src/index.ts"
import { resolveSandbox } from "../../src/internal/resolve.ts"
import { createTrustedHostRuntime } from "../../src/internal/trusted-host.ts"
import { sandboxProvider, type TestSession } from "../helpers.ts"

export async function openSession(
  definition: SandboxDefinition,
  options?: SandboxOpenOptions,
): Promise<SandboxSession> {
  const sandbox = await resolveSandbox(definition, {})
  const session = await sandbox.open(options)
  onTestFinished(() => session.close())
  return session
}

export async function openTrustedHost(
  definition: Omit<SandboxDefinition, "runtime"> & { stateRoot?: string } = {},
  options?: SandboxOpenOptions,
): Promise<SandboxSession> {
  const { stateRoot, ...rest } = definition
  return await openSession(
    { ...rest, runtime: createTrustedHostRuntime(stateRoot ? { stateRoot } : undefined) },
    options,
  )
}

export async function openTestSession(
  definition: Omit<SandboxDefinition, "runtime"> & { stateRoot?: string } = {},
  options?: Parameters<ReturnType<typeof sandboxProvider>["createSession"]>[0],
): Promise<TestSession> {
  const { stateRoot, ...rest } = definition
  const sandbox = await resolveSandbox(
    { ...rest, runtime: createTrustedHostRuntime(stateRoot ? { stateRoot } : undefined) },
    {},
  )
  const session = await sandboxProvider(sandbox).createSession(options)
  onTestFinished(() => session.destroy())
  return session
}

export function probeRuntime(overrides: Partial<SandboxRuntime> = {}): SandboxRuntime {
  const name = overrides.name ?? "probe"
  return {
    name,
    async prepare(input) {
      return {
        cache: { state: "disposable" },
        environment: { env: {} },
        executionAuthority: {
          credentials: "none",
          environment: "selected",
          filesystem: { access: "none", scope: "sandbox" },
          isolation: "container",
          network: "none",
          processes: "none",
        },
        identity: input.identity,
        requirements: input.requirements,
        runtime: name,
        workspace: { state: "disposable" },
      }
    },
    async open() {
      throw new Error("unused")
    },
    ...overrides,
  }
}

export function codeRange(prefix: string, from: number, to: number): string[] {
  return Array.from({ length: to - from + 1 }, (_, index) => `${prefix}${String(from + index).padStart(4, "0")}`)
}

export function createMessageDiagnostic(
  diagnostics: Record<string, unknown>,
  code: string,
): Error & { docs?: string; fix?: string } {
  const create = diagnostics[code] as (input: { message: string }) => Error & { docs?: string; fix?: string }
  return create({ message: "m" })
}
