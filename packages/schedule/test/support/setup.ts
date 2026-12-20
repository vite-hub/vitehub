import { mkdir, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { onTestFinished } from "vitest"

import { installProcessScheduleRuntime } from "../../src/runtime/process.ts"
import { createMemoryScheduleRunStore } from "../../src/runtime/store.ts"
import { tempRoot } from "./temp-root.ts"

import type { ScheduleKVStorage } from "../../src/runtime/kv-storage.ts"
import type { ProcessScheduleRuntimeOptions, ScheduleRuntimeController } from "../../src/runtime/process.ts"
import type { ScheduleRunAttemptRecord, ScheduleRunRecord, ScheduleRunStore } from "../../src/types.ts"
import type { ScheduleVitePlugin } from "../../src/vite.ts"

export { tempRoot }

export function createTestKVStore(options: { clone?: boolean } = {}): ScheduleKVStorage & { entries: () => [string, unknown][] } {
  const data = new Map<string, unknown>()
  const copy = <T>(value: T): T => options.clone ? structuredClone(value) : value
  return {
    entries: () => [...data.entries()],
    async delete(key) { data.delete(key) },
    async get(key) { return (data.has(key) ? copy(data.get(key)) : null) as never },
    async has(key) { return data.has(key) },
    async keys(base = "") { return [...data.keys()].filter(key => key.startsWith(base)).sort() },
    async set(key, value) { data.set(key, copy(value)) },
  }
}

export function makeRun(overrides: Partial<ScheduleRunRecord> & { id: string }): ScheduleRunRecord {
  const scheduledAt = overrides.scheduledAt ?? new Date("2026-05-23T09:00:00.000Z")
  return {
    attemptCount: 0,
    createdAt: scheduledAt,
    scheduleId: "daily",
    scheduledAt,
    status: "queued",
    target: "report",
    updatedAt: scheduledAt,
    ...overrides,
  }
}

export function makeAttempt(overrides: Partial<ScheduleRunAttemptRecord> & { id: string, runId: string }): ScheduleRunAttemptRecord {
  const createdAt = overrides.createdAt ?? new Date("2026-05-23T09:00:00.000Z")
  return {
    createdAt,
    startedAt: createdAt,
    status: "running",
    updatedAt: createdAt,
    ...overrides,
  }
}

export function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, reject, resolve }
}

export async function writeFiles(root: string, files: Record<string, string>): Promise<void> {
  await Promise.all(Object.entries(files).map(async ([relativePath, content]) => {
    const file = join(root, relativePath)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, content, "utf8")
  }))
}

export async function scheduleProject(prefix: string, files: Record<string, string> = {}, dirs: readonly string[] = []): Promise<string> {
  const root = await tempRoot(prefix, tmpdir())
  await Promise.all([
    ...dirs.map(dir => mkdir(join(root, dir), { recursive: true })),
    writeFiles(root, files),
  ])
  return root
}

export function scheduleSource(body: string, from = "@vite-hub/schedule"): string {
  return `import { defineSchedule } from ${JSON.stringify(from)}\nexport default defineSchedule(${body})\n`
}

export function hookHandler<T>(hook: unknown): T {
  const handler: unknown = typeof hook === "function" ? hook : Reflect.get(Object(hook), "handler")
  if (typeof handler !== "function") throw new TypeError("Expected a Vite hook.")
  return handler as T
}

export async function runPluginConfig(
  plugin: ScheduleVitePlugin,
  config: Record<PropertyKey, unknown>,
  command: "build" | "serve" = "build",
) {
  return await hookHandler<(config: Record<PropertyKey, unknown>, env: { command: "build" | "serve", mode: string }) => unknown>(plugin.config)(
    config,
    { command, mode: command === "build" ? "production" : "development" },
  )
}

export async function resolvePluginConfig(plugin: ScheduleVitePlugin, config: string | Record<string, unknown>): Promise<Record<string, unknown>> {
  const resolved: Record<string, unknown> = typeof config === "string"
    ? { root: config }
    : Object.assign(config, {
        build: config.build ?? { outDir: "dist/client" },
        command: config.command ?? "build",
        resolve: config.resolve ?? { alias: [] },
      })
  await hookHandler<(config: Record<string, unknown>) => Promise<void>>(plugin.configResolved)(resolved)
  return resolved
}

export async function runProviderOutputHooks(plugin: ScheduleVitePlugin): Promise<void> {
  await hookHandler<(this: never) => Promise<void>>(plugin.buildEnd).call({} as never)
  await hookHandler<(this: never) => Promise<void>>(plugin.closeBundle).call({} as never)
}

export function resolveScheduleRegistry(plugin: ScheduleVitePlugin) {
  return hookHandler<(id: string) => unknown>(plugin.resolveId)("#vitehub/schedule/registry")
}

export async function loadScheduleRegistry(plugin: ScheduleVitePlugin) {
  return await hookHandler<(id: string) => string | Promise<string>>(plugin.load)("\0#vitehub/schedule/registry")
}

export async function installManagedProcessRuntime(
  options: Omit<ProcessScheduleRuntimeOptions, "scheduleRunStore"> & { scheduleRunStore?: ScheduleRunStore },
): Promise<ScheduleRuntimeController> {
  const controller = await installProcessScheduleRuntime({
    scheduleRunStore: createMemoryScheduleRunStore(),
    ...options,
  })
  onTestFinished(() => controller.close())
  return controller
}
