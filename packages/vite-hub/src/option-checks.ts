import { isPlainObject, isRecord } from "@vite-hub/internal/object"
import type { QueueOptions } from "@vite-hub/queue"
import type { ViteHubHost } from "./deployment.ts"
import { type ViteHubOptionValueForm, viteHubErrorDiagnostics } from "./error-diagnostics.ts"
import type { ViteHubOptions } from "./plugins.ts"

type ViteHubOptionForm = ViteHubOptionValueForm | "checked-by-owner"

export function queueConfigObject(queue: ViteHubOptions["queue"]): Exclude<QueueOptions, false> | undefined {
  if (queue === true || queue === false || queue === undefined) return undefined
  return isPlainObject(queue) ? queue : undefined
}

export function assertQueueDriverHost(driver: string | undefined, host: ViteHubHost): void {
  if ((driver === "local" || driver === "postgres") && host !== "node") {
    throw viteHubErrorDiagnostics.VITE_HUB_R0141({ message: `[vitehub] queue.driver "${driver}" works with the "node" host only. The "${host}" host uses its own Queue. Remove queue.driver, or use the "node" host.` })
  }
  if ((driver === "netlify" && host !== "netlify") || ((driver === "cloudflare" || driver === "vercel") && host !== "node" && host !== driver)) {
    throw viteHubErrorDiagnostics.VITE_HUB_QUEUE_DRIVER_HOST_UNSUPPORTED({ driver, host })
  }
}

const viteHubOptionForms: Readonly<Record<keyof ViteHubOptions, ViteHubOptionForm>> = {
  agent: "feature",
  analytics: "feature",
  auth: "checked-by-owner",
  blob: "feature",
  browser: "feature",
  bundle: "boolean",
  cache: "feature",
  channels: "feature",
  cloudflare: "object",
  comments: "feature",
  compress: "feature",
  connections: "checked-by-owner",
  console: "checked-by-owner",
  daemon: "boolean",
  dataDir: "checked-by-owner",
  database: "feature",
  deploy: "object",
  device: "off-or-object",
  docker: "boolean",
  email: "feature",
  env: "off-or-object",
  errorReport: "boolean",
  health: "feature",
  host: "checked-by-owner",
  i18n: "object",
  kv: "checked-by-owner",
  logs: "feature",
  mcp: "feature",
  name: "string",
  node: "object",
  observability: "feature",
  poweredBy: "boolean",
  publicUrl: "string-or-function",
  push: "feature",
  queue: "checked-by-owner",
  rateLimit: "feature",
  realtime: "feature",
  redirects: "object",
  sameOriginWrites: "feature",
  sandbox: "object",
  schedule: "feature",
  security: "object",
  seo: "object",
  systemd: "feature",
  trustProxy: "boolean",
  webContainer: "object",
  webhooks: "object",
  workflow: "feature",
  workspace: "feature",
}

const acceptsForm: Readonly<Record<ViteHubOptionValueForm, (value: unknown) => boolean>> = {
  "boolean": value => typeof value === "boolean",
  "feature": value => typeof value === "boolean" || isRecord(value),
  "object": isRecord,
  "off-or-object": value => value === false || isRecord(value),
  "string": value => typeof value === "string",
  "string-or-function": value => typeof value === "string" || typeof value === "function",
}

const movedOptions: Readonly<Record<string, string>> = {
  sandboxTask: "sandbox.tasks",
}

const movedNestedOptions: Readonly<Record<string, string>> = {
  "observability.logs": "logs",
  "logs.evlog": "observability.evlog",
}

const nestedOptionKeys: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["analytics", new Set(["driver", "retention", "pageviews", "remote"])],
  ["cloudflare", new Set(["vars"])],
  ["compress", new Set(["mode", "etag", "encodings", "threshold", "exclude", "static"])],
  ["logs", new Set(["source", "maxEntries", "maxEntryBytes"])],
  ["sandbox", new Set(["driver", "tasks"])],
  ["observability", new Set(["service", "environment", "posthog", "evlog", "papercuts", "maxPending", "browserErrors", "otlp"])],
])

/** The allowed keys for option objects that ViteHub checks, or undefined if their keys are not checked here. */
export function viteHubNestedOptionKeys(parent: string): ReadonlySet<string> | undefined {
  return nestedOptionKeys.get(parent)
}

export function supportsViteHubOptionTrueWithObject(key: string): boolean {
  return viteHubOptionForms[key as keyof ViteHubOptions] === "feature"
    || key === "connections" || key === "console" || key === "kv" || key === "queue"
}

/** Whether `key` is a top-level `vitehub()` option. */
export function isViteHubOptionKey(key: string): boolean {
  return Object.hasOwn(viteHubOptionForms, key)
}

function editDistance(left: string, right: string): number {
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index)
  for (let row = 1; row <= left.length; row++) {
    const current = [row]
    for (let column = 1; column <= right.length; column++) {
      const cost = left[row - 1] === right[column - 1] ? 0 : 1
      current.push(Math.min(previous[column]! + 1, current[column - 1]! + 1, previous[column - 1]! + cost))
    }
    previous = current
  }
  return previous[right.length]!
}

/** The `vitehub()` option that `key` most likely means, such as `rateLimit` for `rate-limit`, or undefined. */
export function closestViteHubOptionKey(key: string): string | undefined {
  if (Object.hasOwn(movedOptions, key)) return movedOptions[key]
  const normalize = (value: string) => value.toLowerCase().replace(/[-_\s]/g, "")
  const keys = Object.keys(viteHubOptionForms)
  const same = keys.find(candidate => normalize(candidate) === normalize(key))
  if (same) return same
  let best: { key: string, distance: number } | undefined
  for (const candidate of keys) {
    const distance = editDistance(normalize(key), normalize(candidate))
    if (distance <= Math.min(2, Math.floor(candidate.length / 2)) && (!best || distance < best.distance)) best = { key: candidate, distance }
  }
  return best?.key
}

/**
 * Fails with `VITE_HUB_UNKNOWN_OPTION` for unknown top-level keys and unknown keys in Logs, Observability, and
 * Cloudflare options, and with `VITE_HUB_INVALID_OPTION`
 * when an option has a value of the wrong type, such as `blob: 1`. ViteHub would otherwise ignore them, or fail later
 * with an error that does not name the option.
 */
export function assertViteHubOptions(options: object, where: string): void {
  const unknown = Object.keys(options).find(key => !isViteHubOptionKey(key) && Reflect.get(options, key) !== undefined)
  if (unknown !== undefined) throw viteHubErrorDiagnostics.VITE_HUB_UNKNOWN_OPTION({ key: unknown, suggestion: closestViteHubOptionKey(unknown) ?? "", where })
  for (const [key, form] of Object.entries(viteHubOptionForms)) {
    const value: unknown = Reflect.get(options, key)
    if (value === undefined || form === "checked-by-owner") continue
    if (!acceptsForm[form](value)) throw viteHubErrorDiagnostics.VITE_HUB_INVALID_OPTION({ form, key, value: describeValue(value), where })
    const keys = viteHubNestedOptionKeys(key)
    if (!keys || !isRecord(value)) continue
    const unknown = Object.keys(value).find(nested => !keys.has(nested) && value[nested] !== undefined)
    if (unknown !== undefined) throw viteHubErrorDiagnostics.VITE_HUB_UNKNOWN_OPTION({ key: `${key}.${unknown}`, suggestion: movedNestedOptions[`${key}.${unknown}`] ?? "", where })
  }
}

function describeValue(value: unknown): string {
  if (Array.isArray(value)) return "an array"
  if (value === null) return "`null`"
  if (typeof value === "function") return "a function"
  if (isRecord(value)) return "an object"
  if (typeof value === "string") return `\`${JSON.stringify(value)}\``
  if (typeof value === "bigint") return `\`${value}n\``
  return `\`${String(value)}\``
}
