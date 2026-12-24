import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"

import { onTestFinished } from "vitest"

import type { ConfigEnv, Plugin, PluginOption } from "vite"

const repoNodeModules = resolve(import.meta.dirname, "../../../../node_modules")

export async function writeFiles(root: string, files: Record<string, string>): Promise<void> {
  for (const [file, contents] of Object.entries(files)) {
    const target = join(root, file)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, contents)
  }
}

export async function tempDir(
  prefix: string,
  files?: Record<string, string>,
  options: { maxRetries?: number, nodeModules?: boolean, parent?: string } = {},
): Promise<string> {
  const parent = options.parent ?? tmpdir()
  if (options.parent) await mkdir(parent, { recursive: true })
  const dir = await mkdtemp(join(parent, prefix))
  onTestFinished(() => rm(dir, { force: true, recursive: true, ...(options.maxRetries ? { maxRetries: options.maxRetries } : {}) }))
  if (options.nodeModules) await symlink(repoNodeModules, join(dir, "node_modules"), "dir")
  if (files) await writeFiles(dir, files)
  return dir
}

export function maybePlugin(plugins: PluginOption[], name: string): Plugin | undefined {
  const plugin = plugins.flat().find(candidate => candidate !== null && typeof candidate === "object" && "name" in candidate && candidate.name === name)
  return plugin && typeof plugin === "object" && "name" in plugin ? plugin : undefined
}

export function findPlugin(plugins: PluginOption[], name: string): Plugin {
  const plugin = maybePlugin(plugins, name)
  if (!plugin) throw new TypeError(`Missing plugin ${name}.`)
  return plugin
}

export function runPluginHook(
  plugin: Plugin,
  name: "config" | "configResolved" | "configureServer",
  args: unknown[],
): unknown {
  const hook = plugin[name]
  const handler = typeof hook === "function" ? hook : hook && typeof hook === "object" && "handler" in hook ? hook.handler : undefined
  if (typeof handler !== "function") throw new TypeError(`Expected a callable ${name} hook.`)
  return Reflect.apply(handler, {}, args)
}

export function runConfigHook(
  plugin: Plugin,
  config: object = {},
  env: ConfigEnv = { command: "build", mode: "production" },
): unknown {
  return runPluginHook(plugin, "config", [config, env])
}
