/*
 * Publish an app as an Agent Plugins 1.1.0 package. `definePlugin()` checks everything that it can check at definition
 * time and throws `PLUGIN_*` errors, so a plugin that it returns always gives a package that conforms. The package is
 * a map of paths to bytes: `plugin.json`, `skills/<name>/**` from the skills, and the `files` as they are. The archive
 * is that map as a `.tar.gz` with `plugin.json` at its root. `servePlugin()` answers the routes below
 * `/.well-known/agent-plugin/`. This module uses web APIs only, so it runs on every host, Workers included. It does not
 * load plugins: that is the client side in `vite-hub/agent`.
 */
import { isPluginName, parsePluginManifest, pluginSchemaId } from "@vite-hub/internal/agent-plugins/format"
import { tarEntry, tarGzip } from "@vite-hub/internal/tar"
import { defineErrors } from "@vite-hub/runtime"

import type { Skill } from "./skills.ts"

const pluginErrors = /*#__PURE__*/ defineErrors({
  docs: "https://vitehub.dev/docs/development/diagnostics",
  codes: {
    PLUGIN_FILE_PATH_INVALID: {
      why: ({ path, problem }: { path: string, problem: string }) => `The plugin file path ${JSON.stringify(path)} is not valid: ${problem}`,
      fix: "Use a relative path such as `hooks/check` or `com.example.client/settings.json`, without `..`, `.`, empty segments, a leading `/`, or `\\`. Keep the part after the last `/` at most 100 bytes. Pass skills in `skills`, and leave `plugin.json`, `mcp.json`, `hooks.json`, `skills/` and `assets/` to `definePlugin()`.",
    },
    PLUGIN_MANIFEST_INVALID: {
      why: ({ problem }: { problem: string }) => `The plugin manifest is not valid: ${problem}`,
      fix: "Give each metadata field of `definePlugin()` a string, `keywords` an array of strings, `author` only `name`, `email` and `url`, and each `extensions` namespace an object.",
    },
    PLUGIN_NAME_INVALID: {
      why: ({ name }: { name: string }) => `The plugin name ${JSON.stringify(name)} is not a portable plugin name.`,
      fix: "Use 1 to 64 characters of a-z, 0-9, `-` and `.`, with a letter or digit first and last, and no `--` or `..`, such as `release-tools`.",
    },
    PLUGIN_SKILL_DUPLICATE: {
      why: ({ name }: { name: string }) => `Two skills of the plugin are named ${JSON.stringify(name)}.`,
      fix: "Give each skill in `skills` a unique `name`. A plugin serves each skill at `skills/<name>/`.",
    },
  },
})

/** The codes that `vite-hub/agent-plugins` throws. */
export type PluginErrorCode = "PLUGIN_FILE_PATH_INVALID" | "PLUGIN_MANIFEST_INVALID" | "PLUGIN_NAME_INVALID" | "PLUGIN_SKILL_DUPLICATE"

/** Files by path from the plugin root. A string is UTF-8 text, such as a `?raw` import. */
export type PluginFiles = Readonly<Record<string, string | Uint8Array>>

/** What {@link definePlugin} takes. Each metadata field goes to `plugin.json` as it is. */
export interface PluginDefinition {
  /** The portable plugin name, such as `release-tools`. */
  name: string
  displayName?: string
  version?: string
  description?: string
  author?: { name?: string, email?: string, url?: string }
  homepage?: string
  repository?: string
  license?: string
  keywords?: readonly string[]
  /** The skills of the plugin, such as the result of `defineSkills()`. Each one goes to `skills/<name>/`. */
  skills?: readonly Skill[]
  /** Other files of the package, such as `hooks/check`, `LICENSE` or an extension directory. */
  files?: PluginFiles
}

/** The contents of `plugin.json` (Agent Plugins 1.1.0, section 5). */
export interface PluginManifest {
  $schema: string
  name: string
  displayName?: string
  version?: string
  description?: string
  author?: { name?: string, email?: string, url?: string }
  homepage?: string
  repository?: string
  license?: string
  keywords?: string[]
  extensions?: Record<string, Record<string, unknown>>
  privacyPolicyUrl?: string
  termsOfServiceUrl?: string
}

/** A plugin that {@link definePlugin} checked. */
export interface Plugin {
  readonly name: string
  readonly version: string | undefined
  /** The contents of `plugin.json`, with `$schema` first. */
  readonly manifest: Readonly<PluginManifest>
  readonly skills: readonly Skill[]
  /** The bytes of each path of the package except `plugin.json`, sorted by path. */
  readonly files: Readonly<Record<string, Uint8Array<ArrayBuffer>>>
}

/** Options of {@link pluginFiles}, {@link pluginArchive} and {@link pluginDigest}. */
export interface PluginPackageOptions {
  /** The public origin of the app, such as `https://app.example.com`. */
  origin?: string
}

const encoder = new TextEncoder()
const reservedPaths = /^(?:plugin\.json|mcp\.json|hooks\.json|skills|assets)(?:\/|$)/

function packageFile(path: string, content: string | Uint8Array): Uint8Array<ArrayBuffer> {
  const bytes = typeof content === "string" ? encoder.encode(content) : new Uint8Array(content)
  if (!tarEntry(path, bytes)) throw pluginErrors.PLUGIN_FILE_PATH_INVALID({ path, problem: "it leaves the plugin root, or it is too long for a plugin archive." })
  return bytes
}

function sortedByPath<T>(entries: Iterable<[string, T]>): Record<string, T> {
  return Object.fromEntries([...entries].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
}

/**
 * Check a plugin and freeze it. Throws `PLUGIN_NAME_INVALID`, `PLUGIN_MANIFEST_INVALID`, `PLUGIN_SKILL_DUPLICATE` or
 * `PLUGIN_FILE_PATH_INVALID`.
 *
 * ```ts [server/plugin.ts]
 * import { definePlugin } from "vite-hub/agent-plugins"
 * import { defineSkills } from "vite-hub/skills"
 *
 * export const plugin = definePlugin({
 *   name: "release-tools",
 *   version: "1.0.0",
 *   description: "Ship releases of this app.",
 *   skills: defineSkills(import.meta.glob("../skills/**", { query: "?raw", import: "default", eager: true })),
 * })
 * ```
 */
export function definePlugin(definition: PluginDefinition): Plugin {
  const { name, skills = [], files = {}, ...metadata } = definition
  if (!isPluginName(name)) throw pluginErrors.PLUGIN_NAME_INVALID({ name })
  const $schema = pluginSchemaId("plugin", "1.1.0")
  const { value, reports } = parsePluginManifest({ $schema, name, ...Object.fromEntries(Object.entries(metadata).filter(([, field]) => field !== undefined)) })
  if (!value || reports.length > 0) throw pluginErrors.PLUGIN_MANIFEST_INVALID({ problem: reports.map(report => `${report.path.join(".") || "plugin.json"}: ${report.message}`).join(" ") })

  const entries = new Map<string, Uint8Array<ArrayBuffer>>()
  const skillNames = new Set<string>()
  for (const skill of skills) {
    if (skillNames.has(skill.name)) throw pluginErrors.PLUGIN_SKILL_DUPLICATE({ name: skill.name })
    skillNames.add(skill.name)
    for (const file of skill.files) {
      const path = `skills/${skill.name}/${file.path}`
      entries.set(path, packageFile(path, file.bytes))
    }
  }
  for (const [path, content] of Object.entries(files)) {
    if (reservedPaths.test(path)) throw pluginErrors.PLUGIN_FILE_PATH_INVALID({ path, problem: "`definePlugin()` writes this path." })
    entries.set(path, packageFile(path, content))
  }
  return Object.freeze({
    files: Object.freeze(sortedByPath(entries)),
    manifest: Object.freeze({ $schema, ...value.manifest }),
    name,
    skills: Object.freeze([...skills]),
    version: definition.version,
  })
}

/** Every file of the plugin package by path, `plugin.json` first. */
export function pluginFiles(plugin: Plugin, _options: PluginPackageOptions = {}): Record<string, Uint8Array<ArrayBuffer>> {
  return { "plugin.json": encoder.encode(`${JSON.stringify(plugin.manifest, null, 2)}\n`), ...plugin.files }
}

const archives = new WeakMap<Plugin, Map<string, Promise<Uint8Array<ArrayBuffer>>>>()
const digests = new WeakMap<Uint8Array, Promise<string>>()

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
  return `sha256:${Array.from(hash, byte => byte.toString(16).padStart(2, "0")).join("")}`
}

/**
 * The plugin package as one `.tar.gz`, with `plugin.json` at the root of the archive and no wrapper folder. The gzip
 * encoder can vary across runtimes, so persist these bytes with any digest that you store.
 */
export function pluginArchive(plugin: Plugin, options: PluginPackageOptions = {}): Promise<Uint8Array<ArrayBuffer>> {
  let byOrigin = archives.get(plugin)
  if (!byOrigin) archives.set(plugin, byOrigin = new Map())
  const key = options.origin ?? ""
  let archive = byOrigin.get(key)
  if (!archive) {
    archive = tarGzip(Object.entries(pluginFiles(plugin, options)).flatMap(([path, bytes]) => tarEntry(path, bytes) ?? []))
    byOrigin.set(key, archive)
  }
  return archive
}

/** `sha256:<hex>` of {@link pluginArchive}: the digest that `index.json` of {@link servePlugin} lists. */
export async function pluginDigest(plugin: Plugin, options: PluginPackageOptions = {}): Promise<string> {
  const archive = await pluginArchive(plugin, options)
  let digest = digests.get(archive)
  if (!digest) digests.set(archive, digest = sha256(archive))
  return digest
}

/** Options of {@link servePlugin}. */
export interface ServePluginOptions {
  /** Path below the origin where `/.well-known/` starts, such as `/docs`. Defaults to the origin root. */
  base?: string
  /** `Cache-Control` of every answer. Defaults to `public, max-age=60`. */
  cacheControl?: string
}

const wellKnown = "/.well-known/agent-plugin/"
const contentTypes: Readonly<Record<string, string>> = { json: "application/json", md: "text/markdown; charset=utf-8", png: "image/png" }

function contentType(path: string): string {
  const extension = /\.([^./]+)$/.exec(path)?.[1]?.toLowerCase() ?? ""
  return Object.hasOwn(contentTypes, extension) ? contentTypes[extension]! : "application/octet-stream"
}

/**
 * Answer a request for the plugin package, or return `undefined` when the request is for another path. Serves
 * `/.well-known/agent-plugin/index.json` (`name`, `version` and `digest`), the archive at
 * `/.well-known/agent-plugin/<name>.tar.gz`, and each file at `/.well-known/agent-plugin/<name>/<path>`. The origin of
 * the request is the origin of the package. Another path below the prefix gets `404`, and a method other than `GET` or
 * `HEAD` gets `405`.
 *
 * ```ts [server/middleware/plugin.ts]
 * import { defineHandler } from "nitro/h3"
 * import { servePlugin } from "vite-hub/agent-plugins"
 * import { plugin } from "../plugin"
 *
 * export default defineHandler(event => servePlugin(event.req, plugin))
 * ```
 */
export async function servePlugin(request: Request, plugin: Plugin, options: ServePluginOptions = {}): Promise<Response | undefined> {
  const base = (options.base ?? "").replace(/\/+$/, "")
  const url = new URL(request.url)
  const prefix = `${base}${wellKnown}`
  if (!url.pathname.startsWith(prefix)) return undefined

  const headers = { "cache-control": options.cacheControl ?? "public, max-age=60", "content-security-policy": "default-src 'none'; sandbox", "x-content-type-options": "nosniff" }
  if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { headers: { ...headers, allow: "GET, HEAD" }, status: 405 })
  const notFound = () => new Response(null, { headers, status: 404 })
  let path: string
  try {
    path = decodeURIComponent(url.pathname.slice(prefix.length))
  }
  catch {
    return notFound()
  }

  const packageOptions = { origin: url.origin }
  let body: Uint8Array<ArrayBuffer>
  let type: string
  if (path === "index.json") {
    body = encoder.encode(`${JSON.stringify({ name: plugin.name, version: plugin.version, digest: await pluginDigest(plugin, packageOptions) }, null, 2)}\n`)
    type = "application/json"
  }
  else if (path === `${plugin.name}.tar.gz`) {
    body = await pluginArchive(plugin, packageOptions)
    type = "application/gzip"
  }
  else if (path.startsWith(`${plugin.name}/`)) {
    const file = pluginFiles(plugin, packageOptions)[path.slice(plugin.name.length + 1)]
    if (!file) return notFound()
    body = file
    type = contentType(path)
  }
  else {
    return notFound()
  }

  const etag = `"${await sha256(body)}"`
  const condition = request.headers.get("if-none-match")
  const matches = condition === "*" || condition?.split(",").some(tag => tag.trim().replace(/^W\//, "") === etag)
  return new Response(matches || request.method === "HEAD" ? null : body, { headers: { ...headers, "content-type": type, etag }, status: matches ? 304 : 200 })
}
