import { build } from "esbuild"
import { Miniflare, type MiniflareOptions } from "miniflare"
import { onTestFinished } from "vitest"

import { createCloudflareRuntime, type CloudflareSandboxStub } from "../../src/cloudflare.ts"
import type { SandboxOpenOptions } from "../../src/index.ts"
import {
  createCloudflareSandboxDurableObject,
  type CloudflareContainer,
  type CloudflareSandboxFiles,
} from "../../src/internal/cloudflare-durable-object.ts"
import {
  createVercelRuntime,
  type VercelSandboxCommand,
  type VercelSandboxInstance,
} from "../../src/vercel.ts"
import { openSession } from "./sandbox.ts"

export function cloudflareNamespace<T>(stub: T) {
  return { get: () => stub, idFromName: (name: string) => name }
}

export function cloudflareStub(
  exec: CloudflareSandboxStub["exec"] = async () => ({ exitCode: 0, stderr: "", stdout: "", success: true }),
  overrides: Partial<CloudflareSandboxStub> = {},
): CloudflareSandboxStub {
  return {
    async cancelExec() {},
    async destroy() {},
    async exec(command, options) {
      if (command.startsWith("rm -rf -- "))
        return { exitCode: 0, stderr: "", stdout: "", success: true }
      if (command.startsWith("test -e "))
        return { exitCode: 1, stderr: "", stdout: "", success: false }
      return await exec(command, options)
    },
    async mkdir() { return { success: true } },
    async readFile() { return { content: "", success: false } },
    async writeFile() { return { success: true } },
    ...overrides,
  }
}

export async function openCloudflareSession(
  stub: CloudflareSandboxStub,
  options?: SandboxOpenOptions,
) {
  return await openSession(
    { runtime: createCloudflareRuntime({ getSandbox: () => stub, namespace: cloudflareNamespace(stub) }) },
    options,
  )
}

export function vercelCommand(
  stdout = "",
  overrides: Partial<VercelSandboxCommand> = {},
): VercelSandboxCommand {
  return {
    async closeStdin() {},
    async kill() {},
    async *logs() {
      if (stdout) yield { data: stdout, stream: "stdout" as const }
    },
    async stderr() { return "" },
    async stdout() { return stdout },
    async wait() { return { exitCode: 0 } },
    async writeStdin() {},
    ...overrides,
  }
}

export function vercelInstance(
  overrides: Partial<VercelSandboxInstance> = {},
): VercelSandboxInstance {
  return {
    domain: port => `https://sandbox-${port}.example.com`,
    async mkDir() {},
    async readFileToBuffer() { return null },
    async runCommand() {
      return vercelCommand("")
    },
    async stop() {},
    async writeFiles() {},
    ...overrides,
  }
}

export async function openVercelSession(
  instance: VercelSandboxInstance = vercelInstance(),
  options?: SandboxOpenOptions,
) {
  return await openSession(
    { runtime: createVercelRuntime({ create: async () => instance }) },
    options,
  )
}

export class FakeDurableObject {
  constructor(readonly ctx: unknown, readonly env: unknown) {}
}

export function createDurableObjectSandbox(options: {
  container: CloudflareContainer | undefined
  exports?: Record<string, unknown>
  Files?: new (container: Pick<CloudflareContainer, "exec">) => CloudflareSandboxFiles
  id?: string
  outboundEntrypoint?: string
  SandboxFileError?: { is(cause: unknown): cause is Error & { code: string } }
  storage?: {
    get<T>(key: string): Promise<T | undefined>
    put(key: string, value: unknown): Promise<void>
  }
}) {
  const Implementation = createCloudflareSandboxDurableObject({
    DurableObject: FakeDurableObject,
    Files: options.Files ?? (class {} as never),
    outboundEntrypoint: options.outboundEntrypoint ?? "SandboxOutbound",
    SandboxFileError: options.SandboxFileError ?? {
      is: (_cause: unknown): _cause is Error & { code: string } => false,
    },
  })
  const name = options.id ?? "id"
  return new Implementation({
    container: options.container,
    ...(options.exports === undefined ? {} : { exports: options.exports }),
    id: { name, toString: () => name },
    storage: options.storage ?? { get: async () => undefined, put: async () => {} },
  }, {})
}

export async function startMiniflareWorker(options: {
  conditions?: string[]
  contents: string
  external?: string[]
  miniflare: Omit<MiniflareOptions, "script" | "modules"> & {
    modules?: MiniflareOptions["modules"]
    wrapModules?: (bundled: string) => NonNullable<MiniflareOptions["modules"]>
  }
  resolveDir: string
}) {
  const bundle = await build({
    bundle: true,
    ...(options.conditions ? { conditions: options.conditions } : {}),
    external: options.external ?? ["cloudflare:*"],
    format: "esm",
    platform: "neutral",
    stdin: { contents: options.contents, resolveDir: options.resolveDir },
    write: false,
  })
  const bundled = bundle.outputFiles![0]!.text
  const { wrapModules, ...rest } = options.miniflare
  const worker = new Miniflare(
    wrapModules
      ? { compatibilityDate: "2026-07-30", ...rest, modules: wrapModules(bundled) }
      : { compatibilityDate: "2026-07-30", modules: true, ...rest, script: bundled },
  )
  onTestFinished(() => worker.dispose())
  return worker
}
