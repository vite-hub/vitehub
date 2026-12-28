import { join } from "node:path"

import {
  createProgram,
  flattenDiagnosticMessageText,
  getPreEmitDiagnostics,
  ModuleKind,
  ModuleResolutionKind,
  ScriptTarget,
} from "typescript"
import { vi } from "vitest"

import { writeFiles } from "./env.ts"

import type { CompilerOptions } from "typescript"
import type { ViteHubCliContext } from "@vite-hub/internal/cli"

export function hookHandler<T>(hook: unknown): T {
  const handler = hook && typeof hook === "object" && "handler" in hook ? hook.handler : hook
  if (typeof handler !== "function") throw new TypeError("Expected a Vite hook.")
  return handler as T
}

export async function runConfigHook(
  plugin: { config?: unknown },
  config: Record<string, unknown>,
  command: "build" | "serve" = "build",
  mode = command === "serve" ? "development" : "production",
): Promise<unknown> {
  const hook = hookHandler<(config: Record<string, unknown>, env: { command: "build" | "serve", mode: string }) => Promise<unknown>>(plugin.config)
  return await hook(config, { command, mode })
}

export async function configureHubEnv(
  plugin: { config?: unknown, configResolved?: unknown },
  root: string,
  options: { command?: "build" | "serve", config?: Record<string, unknown>, mode?: string } = {},
): Promise<unknown> {
  const userConfig = { root, ...options.config }
  const result = await runConfigHook(plugin, userConfig, options.command, options.mode)
  const resolved = hookHandler<(config: unknown) => Promise<void> | void>(plugin.configResolved)
  await resolved({ ...userConfig, ...result as object, logger: { info: vi.fn() } })
  return result
}

export function typecheckFiles(rootNames: string[], options: CompilerOptions = {}): string[] {
  const program = createProgram({
    options: {
      module: ModuleKind.NodeNext,
      moduleResolution: ModuleResolutionKind.NodeNext,
      noEmit: true,
      skipLibCheck: false,
      strict: true,
      target: ScriptTarget.ES2022,
      ...options,
    },
    rootNames,
  })
  return getPreEmitDiagnostics(program).map(diagnostic => flattenDiagnosticMessageText(diagnostic.messageText, "\n"))
}

export function createCliContext(rootDir = "/app", env: NodeJS.ProcessEnv = {}) {
  const output = { stderr: "", stdout: "" }
  const context: ViteHubCliContext = {
    cwd: rootDir,
    env,
    rootDir,
    spawn: async () => ({ exitCode: 0 }),
    stderr: { write: (chunk) => { output.stderr += String(chunk) } },
    stdout: { write: (chunk) => { output.stdout += String(chunk) } },
  }
  return { context, output }
}

export async function writeFakeNuxtKit(root: string, kitSource: string): Promise<void> {
  await writeFiles(root, {
    "node_modules/nuxt/kit.mjs": kitSource,
    "node_modules/nuxt/package.json": JSON.stringify({ exports: { "./kit": "./kit.mjs" }, type: "module" }),
    "nuxt.config.mjs": "export default {}\n",
  })
}

export function envTypePaths(root: string) {
  return {
    ambient: join(root, ".vitehub", "types", "env.d.ts"),
    public: join(root, ".vitehub", "env", "public.d.ts"),
    server: join(root, ".vitehub", "env", "server.d.ts"),
  }
}
