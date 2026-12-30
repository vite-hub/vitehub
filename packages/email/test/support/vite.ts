import { EventEmitter } from "node:events"
import { lstat, readFile, symlink } from "node:fs/promises"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

import { build as esbuild } from "esbuild"
import { createServer } from "vite"
import { onTestFinished, vi } from "vitest"

import { EMAIL_DEFINITION_ID, hubEmail } from "../../src/vite.ts"

import type { InlineConfig, ViteDevServer } from "vite"
import type { EmailClient, EmailSendMessage } from "../../src/types.ts"

export function functionHook(hook: unknown, name: string): Function {
  const handler: unknown = hook instanceof Function ? hook : Reflect.get(Object(hook), "handler")
  if (!(handler instanceof Function)) throw new TypeError(`Expected ${name} to be a Vite hook`)
  return handler
}

export function buildConfigHook(plugin: { config?: unknown }): (config: Record<string, unknown>, command?: "build" | "serve") => Promise<unknown> {
  const hook = functionHook(plugin.config, "config")
  return async (config, command = "build") => hook(config, { command, mode: command === "serve" ? "development" : "production" })
}

export async function resolvePlugin(plugin: ReturnType<typeof hubEmail>, root: string, overrides: Record<string, unknown> = {}): Promise<void> {
  await functionHook(plugin.configResolved, "configResolved")({ root, ...overrides })
}

export function resolveDefinition(plugin: ReturnType<typeof hubEmail>): string | undefined {
  return functionHook(plugin.resolveId, "resolveId")(EMAIL_DEFINITION_ID)
}

export function loadDefinition(plugin: ReturnType<typeof hubEmail>): string | undefined {
  return functionHook(plugin.load, "load")(`\0${EMAIL_DEFINITION_ID}`)
}

export async function loadConfiguredDefinition(plugin: ReturnType<typeof hubEmail>): Promise<string> {
  const definition = plugin.api.getDefinition()
  if (!definition) throw new Error("Expected a configured Email definition")
  return await readFile(definition.handler, "utf8")
}

export async function configureEmailPlugin(
  plugin: ReturnType<typeof hubEmail>,
  root: string,
  command: "build" | "serve" = "build",
  options: { config?: Record<string, unknown>, resolved?: Record<string, unknown> } = {},
): Promise<{ config: Record<string, unknown>, definition: string }> {
  const config: Record<string, unknown> = { root, ...options.config }
  await buildConfigHook(plugin)(config, command)
  await resolvePlugin(plugin, root, options.resolved)
  const definition = plugin.api.getDefinition()?.handler
  if (!definition) throw new Error("Expected a configured Email definition")
  return { config, definition }
}

export async function openViteServer(config: InlineConfig): Promise<ViteDevServer> {
  const server = await createServer(config)
  onTestFinished(() => server.close())
  return server
}

export function attachFakeDevServer(
  plugin: ReturnType<typeof hubEmail>,
  modules: ReadonlyArray<{ id: string }> = [],
) {
  const watcher = Object.assign(new EventEmitter(), { add: vi.fn() })
  const send = vi.fn()
  const logError = vi.fn()
  const invalidateModule = vi.fn()
  functionHook(plugin.configureServer, "configureServer")({
    config: { logger: { error: logError } },
    middlewares: { use: vi.fn() },
    moduleGraph: {
      idToModuleMap: new Map(modules.map(module => [module.id, module])),
      invalidateModule,
    },
    watcher,
    ws: { send },
  })
  return { invalidateModule, logError, send, watcher }
}

export async function bundleDevEmailServer(
  root: string,
  definition: string,
  filename = "email-server.mjs",
): Promise<{ email: EmailClient<EmailSendMessage>, emailOutboxRuntimeId: string }> {
  const nodeModules = join(root, "node_modules")
  const hasNodeModules = await lstat(nodeModules).then(() => true, () => false)
  if (!hasNodeModules) await symlink(resolve("node_modules"), nodeModules, "dir")
  const file = join(root, filename)
  await esbuild({
    bundle: true,
    format: "esm",
    outfile: file,
    packages: "external",
    platform: "node",
    plugins: [{
      name: "generated-email-definition",
      setup(pluginBuild) {
        pluginBuild.onResolve({ filter: /^#vitehub\/email\/definition$/ }, () => ({ path: definition }))
      },
    }],
    stdin: {
      contents: `export { email } from ${JSON.stringify(resolve("src/index.ts"))}\nexport { emailOutboxRuntimeId } from ${JSON.stringify(resolve("src/runtime/console.ts"))}`,
      loader: "ts",
      resolveDir: process.cwd(),
    },
  })
  return await import(pathToFileURL(file).href)
}
