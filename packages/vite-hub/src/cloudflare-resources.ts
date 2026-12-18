import { existsSync } from "node:fs"
import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { collectViteHubResourceSummaries } from "@vite-hub/internal/inspect"
import { isPlainObject } from "@vite-hub/internal/object"

import { viteHubErrorDiagnostics } from "./error-diagnostics.ts"

import type { ViteHubResourceSummary } from "@vite-hub/internal/inspect"

type WranglerEntries = Record<string, unknown>[]

function entries(value: unknown): WranglerEntries {
  return Array.isArray(value) ? value.filter((entry): entry is Record<string, unknown> => typeof entry === "object" && entry !== null) : []
}

function section(config: Record<string, unknown>, key: string): Record<string, unknown> {
  const value = Object.hasOwn(config, key) ? config[key] : undefined
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

const wranglerFields: Record<string, { entries: (config: Record<string, unknown>) => WranglerEntries, binding: string, name?: string }> = {
  "cloudflare-d1": { binding: "binding", entries: config => entries(config.d1_databases) },
  "cloudflare-durable-object": { binding: "name", entries: config => entries(section(config, "durable_objects").bindings), name: "class_name" },
  "cloudflare-kv-namespace": { binding: "binding", entries: config => entries(config.kv_namespaces) },
  "cloudflare-queue": { binding: "binding", entries: config => entries(section(config, "queues").producers), name: "queue" },
  "cloudflare-r2-bucket": { binding: "binding", entries: config => entries(config.r2_buckets) },
  "cloudflare-workflow": { binding: "binding", entries: config => entries(config.workflows), name: "name" },
}

function describe(resource: ViteHubResourceSummary): string {
  const owner = `for ${resource.owner} "${resource.definition}"`
  if (resource.kind === "cloudflare-cron") return `the cron trigger "${resource.name}" ${owner}`
  return `the ${resource.kind} binding ${resource.binding}${resource.name ? ` (${resource.name})` : ""} ${owner}`
}

/**
 * Lists the resources that the Wrangler config lacks. A resource without a binding or cron is not checked, and neither is
 * one in a standalone Worker's own Wrangler config.
 */
export function findMissingCloudflareResources(config: Record<string, unknown>, resources: readonly ViteHubResourceSummary[]): ViteHubResourceSummary[] {
  const triggers = section(config, "triggers")
  const crons = new Set(Array.isArray(triggers.crons) ? triggers.crons.filter(cron => typeof cron === "string") : [])
  return resources.filter((resource) => {
    if (resource.host !== "cloudflare" || resource.standalone) return false
    if (resource.kind === "cloudflare-cron") return resource.name !== undefined && !crons.has(resource.name)
    const fields = wranglerFields[resource.kind]
    if (!fields || !resource.binding) return false
    return !fields.entries(config).some(entry =>
      entry[fields.binding] === resource.binding
      && (!fields.name || resource.name === undefined || entry[fields.name] === resource.name))
  })
}

function writeEachCronOnce(target: Record<string, unknown>): void {
  const triggers = section(target, "triggers")
  if (!Array.isArray(triggers.crons)) return
  const crons = [...new Set(triggers.crons)]
  if (crons.length !== triggers.crons.length) target.triggers = { ...triggers, crons }
}

const realtimeDurableObject: ViteHubResourceSummary = { binding: "$DurableObject", definition: "rooms", host: "cloudflare", kind: "cloudflare-durable-object", name: "$DurableObject", owner: "realtime" }

function tagOf(entry: unknown): string | undefined {
  return typeof entry === "object" && entry !== null && "tag" in entry && typeof entry.tag === "string" ? entry.tag : undefined
}

/**
 * Wrangler applies only the migrations after the last tag that a Worker already applied, so a new tag must come last.
 * It moves the migration of each resource that names one to the end, unless the project Wrangler config lists that tag.
 * It does not move any other migration.
 */
export function orderCloudflareMigrations(migrations: readonly unknown[], resources: readonly ViteHubResourceSummary[], projectMigrations: readonly unknown[]): unknown[] {
  const project = new Set(projectMigrations.map(tagOf))
  const last = new Set(resources.flatMap(resource => resource.migration && !project.has(resource.migration) ? [resource.migration] : []))
  const moved = (entry: unknown) => last.has(tagOf(entry) ?? "")
  return [...migrations.filter(entry => !moved(entry)), ...migrations.filter(moved)]
}

function findKeyValueClass(migrations: readonly unknown[], resources: readonly ViteHubResourceSummary[]): { name: string, tag: string } | undefined {
  for (const resource of resources) {
    if (!resource.migration || !resource.name) continue
    const entry = migrations.find(entry => typeof entry === "object" && entry !== null && "new_classes" in entry && Array.isArray(entry.new_classes) && entry.new_classes.includes(resource.name))
    if (entry) return { name: resource.name, tag: tagOf(entry) ?? "" }
  }
  return undefined
}

function finalizeRateLimitTarget(target: Record<string, unknown>, root: Record<string, unknown>, resource: ViteHubResourceSummary, project: readonly unknown[], file: string): void {
  const { binding, migration, name } = resource
  if (!binding || !migration || !name) return
  const durableObjects = section(target, "durable_objects")
  const bindings = entries(durableObjects.bindings)
  if (target !== root && !bindings.some(entry => entry.name === binding)) {
    target.durable_objects = { ...durableObjects, bindings: [...bindings, { class_name: name, name: binding }] }
  }
  const current = target.migrations
  const exports = { ...section(Object.hasOwn(target, "exports") ? target : root, "exports") }
  const migrations = Array.isArray(current) ? entries(current) : []
  const declared = migrations.some(entry => entry.tag !== migration && Array.isArray(entry.new_sqlite_classes) && entry.new_sqlite_classes.includes(name))
  const keyValue = findKeyValueClass(migrations, [resource])
  if (keyValue) throw viteHubErrorDiagnostics.VITE_HUB_CLOUDFLARE_DURABLE_OBJECT_NOT_SQLITE({ ...keyValue, file })
  if (Object.values(exports).some(entry => typeof entry === "object" && entry !== null && "type" in entry && entry.type === "durable-object")) {
    const managedClasses = new Set(["$DurableObject", "ViteHubWorkflowConcurrency", "ViteHubDaemon", name])
    const generatedTags = new Set(["vitehub-realtime-v1", "vitehub-workflow-concurrency-v1", "vitehub-daemon-v1", migration])
    const remaining = migrations.filter(entry => {
      if (project.some(item => tagOf(item) === entry.tag) || typeof entry.tag !== "string" || !generatedTags.has(entry.tag)) return true
      const classes = entry.new_sqlite_classes
      if (!Array.isArray(classes) || !classes.length || !classes.every(className => managedClasses.has(className)) || Object.keys(entry).length !== 2) return true
      for (const className of classes) {
        if (typeof className === "string" && !Object.hasOwn(exports, className)) exports[className] = { storage: "sqlite", type: "durable-object" }
      }
      return false
    })
    if (!Object.hasOwn(exports, name)) exports[name] = { storage: "sqlite", type: "durable-object" }
    if (target === root || Object.hasOwn(target, "exports") || Array.isArray(current)) target.exports = exports
    if (Array.isArray(current)) {
      if (remaining.length) target.migrations = remaining
      else if (target !== root && Array.isArray(root.migrations)) target.migrations = []
      else delete target.migrations
    }
    return
  }
  if (target !== root && !Array.isArray(current) && !Object.hasOwn(target, "exports")) return
  const appMigrations = declared ? migrations.filter(entry => entry.tag !== migration || project.some(item => tagOf(item) === migration)) : migrations
  if (!appMigrations.some(entry => Array.isArray(entry.new_sqlite_classes) && entry.new_sqlite_classes.includes(name))) {
    appMigrations.push({ new_sqlite_classes: [name], tag: migration })
  }
  target.migrations = orderCloudflareMigrations(appMigrations, [resource], project)
}

/** The file in the project root that keeps the order of the Wrangler migration tags across builds. Commit it. */
export const cloudflareMigrationsLockFile = "vitehub.lock.json"

function lockedTags(value: unknown): string[] | undefined {
  if (value === undefined) return []
  if (!Array.isArray(value) || !value.every(tag => typeof tag === "string" && tag.length > 0) || new Set(value).size !== value.length) return undefined
  return value
}

function lockMigrations(target: Record<string, unknown>, locked: readonly string[]): string[] {
  const position = new Map(locked.map((tag, index) => [tag, index]))
  const rank = (entry: unknown) => position.get(tagOf(entry) ?? "") ?? Number.POSITIVE_INFINITY
  const migrations = Array.isArray(target.migrations) ? target.migrations : []
  target.migrations = migrations.map((entry: unknown, index) => ({ entry, index }))
    .sort((a, b) => rank(a.entry) - rank(b.entry) || a.index - b.index)
    .map(({ entry }) => entry)
  const added = migrations.flatMap((entry) => {
    const tag = tagOf(entry)
    return tag && !position.has(tag) ? [tag] : []
  })
  return [...locked, ...new Set(added)]
}

async function applyCloudflareMigrationsLock(config: Record<string, unknown>, rootDir: string): Promise<void> {
  const file = join(rootDir, cloudflareMigrationsLockFile)
  let lock: unknown = {}
  try {
    lock = JSON.parse(await readFile(file, "utf8"))
  }
  catch (error) {
    if (error instanceof SyntaxError) lock = undefined
    else if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error
  }
  const invalid = () => viteHubErrorDiagnostics.VITE_HUB_CLOUDFLARE_MIGRATIONS_LOCK_INVALID({ file })
  if (!isPlainObject(lock)) throw invalid()
  const locked = lock.cloudflare === undefined ? {} : lock.cloudflare
  if (!isPlainObject(locked)) throw invalid()
  const tags = lockedTags(locked.migrations)
  const lockedEnvs = locked.env === undefined ? {} : locked.env
  if (!tags || !isPlainObject(lockedEnvs)) throw invalid()
  for (const env of Object.values(lockedEnvs)) {
    if (!isPlainObject(env) || !lockedTags(env.migrations)) throw invalid()
  }
  const next: Record<string, unknown> = { ...locked }
  let changed = false
  if (Array.isArray(config.migrations)) {
    const updated = lockMigrations(config, tags)
    if (updated.length > tags.length) {
      next.migrations = updated
      changed = true
    }
  }
  const envs = new Map(Object.entries(lockedEnvs))
  const configEnvs = section(config, "env")
  for (const name of Object.keys(configEnvs)) {
    const target = section(configEnvs, name)
    if (!Array.isArray(target.migrations)) continue
    const env = section(lockedEnvs, name)
    const envTags = lockedTags(env.migrations)
    if (!envTags) throw invalid()
    const updated = lockMigrations(target, envTags)
    if (updated.length > envTags.length) {
      envs.set(name, { ...env, migrations: updated })
      changed = true
    }
  }
  if (!changed) return
  const ci = process.env.CI
  if (ci && ci !== "false" && ci !== "0" && !process.env.VITEST) {
    throw viteHubErrorDiagnostics.VITE_HUB_CLOUDFLARE_MIGRATIONS_LOCK_OUTDATED({ file })
  }
  if (envs.size) next.env = Object.fromEntries(envs)
  await writeFile(file, `${JSON.stringify({ ...lock, cloudflare: next }, null, 2)}\n`)
}

/**
 * Checks the final `wrangler.json` against the resources that the ViteHub plugins list for this build, and throws when one
 * is missing or when it creates a SQLite Durable Object class with key-value storage. It puts the migration of each new
 * ViteHub class last. With `rootDir`, it keeps the migration order of earlier builds in `vitehub.lock.json`: Wrangler applies
 * only the migrations after the last tag that the Worker applied, and the build cannot ask Cloudflare which tag that is.
 * It keeps one copy of each cron trigger, in the default and the named environments, because Nitro appends the crons of
 * the project Wrangler config to the crons that the build adds.
 * A Worker deployed without a binding fails only when code first reads it. A missing or invalid file lacks every resource.
 */
export async function assertCloudflareResources(serverDir: string, plugins: readonly unknown[], options: { project?: Record<string, unknown>, realtime?: boolean, rootDir?: string } = {}): Promise<void> {
  const file = join(serverDir, "wrangler.json")
  let config: Record<string, unknown> = {}
  if (existsSync(file)) {
    const contents = await readFile(file, "utf8")
    try {
      const parsed: unknown = JSON.parse(contents)
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) config = { ...parsed }
    }
    catch (error) {
      if (!(error instanceof SyntaxError)) throw error
    }
  }
  const resources = [...await collectViteHubResourceSummaries(plugins), ...options.realtime ? [realtimeDurableObject] : []]
  const missing = findMissingCloudflareResources(config, resources)
  if (missing.length) throw viteHubErrorDiagnostics.VITE_HUB_CLOUDFLARE_RESOURCE_MISSING({ file, resources: missing.map(describe).join("; ") })
  const before = JSON.stringify(config)
  writeEachCronOnce(config)
  for (const name of Object.keys(section(config, "env"))) writeEachCronOnce(section(section(config, "env"), name))
  const rateLimit = resources.find(resource => resource.owner === "rate-limit" && resource.migration)
  if (rateLimit) {
    finalizeRateLimitTarget(config, config, rateLimit, entries(options.project?.migrations), file)
    const projectEnvs = section(options.project ?? {}, "env")
    for (const [name, value] of Object.entries(section(config, "env"))) {
      if (typeof value !== "object" || value === null || Array.isArray(value)) continue
      const target = section(section(config, "env"), name)
      finalizeRateLimitTarget(target, config, rateLimit, entries(section(projectEnvs, name).migrations), file)
    }
  }
  if (options.rootDir) await applyCloudflareMigrationsLock(config, options.rootDir)
  if (JSON.stringify(config) !== before) await writeFile(file, `${JSON.stringify(config, null, 2)}\n`)
}
