/*
 * Publish an app as an Agent Plugins 1.1.0 package. `definePlugin()` checks everything that it can check at definition
 * time and throws `PLUGIN_*` errors, so a plugin that it returns always gives a package that conforms. The package is
 * a map of paths to bytes: `plugin.json`, `mcp.json` for the app MCP server, `hooks.json`, `skills/<name>/**` from the
 * skills, `assets/icon.png`, and the `files` as they are. `mcp.json` and remote hooks hold absolute URLs, so the
 * package depends on the public origin of the app. The archive is that map as a `.tar.gz` with `plugin.json` at its
 * root. `servePlugin()` answers the routes below `/.well-known/agent-plugin/`, and `handlePluginHook()` answers the
 * requests of remote hooks. This module uses web APIs only, so it runs on every host, Workers included. It does not
 * load plugins: that is the client side in `vite-hub/agent`.
 */
import { buildPluginHookInput, isMcpServerUrl, isPluginName, parsePluginHookOutputValue, parsePluginHooks, parsePluginManifest, pluginHookEvents, pluginSchemaId } from "@vite-hub/internal/agent-plugins/format"
import { isPlainRecord } from "@vite-hub/internal/object"
import { tarEntry, tarGzip } from "@vite-hub/internal/tar"
import { defineErrors } from "@vite-hub/runtime"
import { parsePublicOrigin } from "@vite-hub/runtime/internal/public-url"

import type { MaybePromise } from "@vite-hub/runtime"
import type { Skill } from "./skills.ts"

const pluginErrors = /*#__PURE__*/ defineErrors({
  docs: "https://vitehub.dev/docs/development/diagnostics",
  codes: {
    PLUGIN_FILE_PATH_INVALID: {
      why: ({ path, problem }: { path: string, problem: string }) => `The plugin file path ${JSON.stringify(path)} is not valid: ${problem}`,
      fix: "Use a relative path such as `hooks/check` or `com.example.client/settings.json`, without `..`, `.`, empty segments, a leading `/`, or `\\`. Keep the part after the last `/` at most 100 bytes. Pass skills in `skills` and the icon in `icon`, and leave `plugin.json`, `mcp.json`, `hooks.json`, `hooks/vitehub-remote-hook.mjs`, `skills/` and `assets/` to `definePlugin()`.",
    },
    PLUGIN_HOOK_INVALID: {
      why: ({ problem }: { problem: string }) => `The plugin hooks are not valid: ${problem}`,
      fix: "Give each event a nonempty array of handlers. A handler is `remoteHook()` or `{ command, args }`, where `command` is one bare executable name such as `node`, or `./` and the path of an executable in `files`.",
    },
    PLUGIN_HOOK_URL_INSECURE: {
      why: ({ url }: { url: string }) => `The remote hook URL ${JSON.stringify(url)} uses HTTP on a host that is not loopback.`,
      fix: "Publish the plugin from the HTTPS origin of the app. HTTP is valid only for `localhost` and loopback addresses.",
    },
    PLUGIN_ICON_NOT_PNG: {
      why: "The plugin icon is not a PNG image.",
      fix: "Pass the bytes of a PNG file in `icon`, such as a square 512x512 image. Every client that shows plugin icons supports PNG.",
    },
    PLUGIN_MANIFEST_INVALID: {
      why: ({ problem }: { problem: string }) => `The plugin manifest is not valid: ${problem}`,
      fix: "Give each metadata field of `definePlugin()` a string, `keywords` an array of strings, `author` only `name`, `email` and `url`, and each `extensions` namespace an object.",
    },
    PLUGIN_MCP_URL_INSECURE: {
      why: ({ url }: { url: string }) => `The MCP server URL ${JSON.stringify(url)} uses HTTP on a host that is not loopback.`,
      fix: "Publish the plugin from the HTTPS origin of the app. HTTP is valid only for `localhost` and loopback addresses.",
    },
    PLUGIN_NAME_INVALID: {
      why: ({ name }: { name: string }) => `The plugin name ${JSON.stringify(name)} is not a portable plugin name.`,
      fix: "Use 1 to 64 characters of a-z, 0-9, `-` and `.`, with a letter or digit first and last, and no `--` or `..`, such as `release-tools`.",
    },
    PLUGIN_ORIGIN_INVALID: {
      why: ({ origin }: { origin: string }) => `The plugin has an MCP server or a remote hook, so its package needs the public origin of the app, and ${origin} is not an origin.`,
      fix: "Pass `origin` with the scheme and host only, such as `https://app.example.com`. `servePlugin()` uses the origin of the request.",
    },
    PLUGIN_ROUTE_INVALID: {
      why: ({ route }: { route: string }) => `The plugin route ${JSON.stringify(route)} is not a path of the app.`,
      fix: "Use a path that starts with one `/`, without a query or a fragment, such as `/mcp`.",
    },
    PLUGIN_SKILL_DUPLICATE: {
      why: ({ name }: { name: string }) => `Two skills of the plugin are named ${JSON.stringify(name)}.`,
      fix: "Give each skill in `skills` a unique `name`. A plugin serves each skill at `skills/<name>/`.",
    },
  },
})

/** The codes that `vite-hub/agent-plugins` throws. */
export type PluginErrorCode
  = | "PLUGIN_FILE_PATH_INVALID"
    | "PLUGIN_HOOK_INVALID"
    | "PLUGIN_HOOK_URL_INSECURE"
    | "PLUGIN_ICON_NOT_PNG"
    | "PLUGIN_MANIFEST_INVALID"
    | "PLUGIN_MCP_URL_INSECURE"
    | "PLUGIN_NAME_INVALID"
    | "PLUGIN_ORIGIN_INVALID"
    | "PLUGIN_ROUTE_INVALID"
    | "PLUGIN_SKILL_DUPLICATE"

/** Files by path from the plugin root. A string is UTF-8 text, such as a `?raw` import. */
export type PluginFiles = Readonly<Record<string, string | Uint8Array>>

/** Extension data keyed by namespace, such as `{ "com.example.client": { setting: true } }`. */
export type PluginExtensions = Record<string, Record<string, unknown>>

/** The events of portable hooks (Agent Plugins 1.1.0, section 7.3). */
export type PluginHookEvent = "SessionStart" | "UserPromptSubmit" | "PreToolUse" | "PostToolUse" | "Stop"

/** A hook handler that the client starts as a process, such as an executable of the package in `files`. */
export interface PluginHookCommand {
  /** A bare executable name such as `node`, or `./` and the path of an executable in `files`. */
  command: string
  /** Arguments. `${PLUGIN_ROOT}` and `${PLUGIN_DATA}` expand to the plugin and data directories. */
  args?: readonly string[]
  extensions?: PluginExtensions
}

/** A hook handler that posts the event to the app, where {@link handlePluginHook} answers it. */
export interface RemoteHook {
  readonly kind: "remote"
  /** The path of the app that {@link handlePluginHook} answers. Defaults to `/.well-known/agent-plugin-hooks/<name>`. */
  readonly route?: string
}

/** The handlers of each hook event, in order. */
export type PluginHooks = { readonly [TEvent in PluginHookEvent]?: readonly (PluginHookCommand | RemoteHook)[] }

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
  privacyPolicyUrl?: string
  termsOfServiceUrl?: string
  extensions?: PluginExtensions
  /** The bytes of a PNG image. It goes to `assets/icon.png`. */
  icon?: Uint8Array
  /** The skills of the plugin, such as the result of `defineSkills()`. Each one goes to `skills/<name>/`. */
  skills?: readonly Skill[]
  /** The MCP server of the app. `mcp.json` lists it as a Streamable HTTP server at the origin and `route` (`/mcp`). */
  mcp?: { route?: string }
  /** The hooks of the plugin. `hooks.json` lists them. */
  hooks?: PluginHooks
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
  extensions?: PluginExtensions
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
  /** The route of the app MCP server, or `undefined` when the plugin has none. */
  readonly mcp: { readonly route: string } | undefined
  readonly hooks: PluginHooks
  /** The bytes of each path of the package except `plugin.json`, `mcp.json` and `hooks.json`, sorted by path. */
  readonly files: Readonly<Record<string, Uint8Array<ArrayBuffer>>>
}

/** Options of {@link pluginFiles}, {@link pluginArchive} and {@link pluginDigest}. */
export interface PluginPackageOptions {
  /** The public origin of the app, such as `https://app.example.com`. A plugin with `mcp` or a remote hook needs it. */
  origin?: string
}

const encoder = new TextEncoder()
const reservedPaths = /^(?:plugin\.json|mcp\.json|hooks\.json|hooks\/vitehub-remote-hook\.mjs|skills|assets)(?:\/|$)/
const remoteHookPath = "hooks/vitehub-remote-hook.mjs"
const pngSignature = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]

const remoteHookScript = `#!/usr/bin/env node
const url = process.argv[2]
const chunks = []
for await (const chunk of process.stdin) chunks.push(chunk)
try {
  const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: Buffer.concat(chunks) })
  const body = await response.text()
  if (response.ok) process.stdout.write(body)
  else fail("answered " + response.status + (body ? ": " + body : ""))
}
catch (error) {
  fail("failed: " + (error instanceof Error ? error.message : String(error)))
}
function fail(message) {
  process.stderr.write("vitehub-remote-hook: " + url + " " + message + "\\n")
  process.exitCode = 1
}
`

/**
 * A hook handler that posts the event input to the app and prints its answer. The package gets
 * `hooks/vitehub-remote-hook.mjs`, a script without dependencies that the client runs with `node`. Answer the requests
 * with {@link handlePluginHook}.
 *
 * ```ts [server/plugin.ts]
 * export const plugin = definePlugin({ name: "release-tools", hooks: { PreToolUse: [remoteHook()] } })
 * ```
 */
export function remoteHook(options: { route?: string } = {}): RemoteHook {
  return Object.freeze({ kind: "remote", ...options.route === undefined ? {} : { route: options.route } })
}

function isRemoteHook(hook: PluginHookCommand | RemoteHook): hook is RemoteHook {
  return "kind" in hook && hook.kind === "remote"
}

function remoteRoute(plugin: Pick<Plugin, "name">, hook: RemoteHook): string {
  return hook.route ?? `/.well-known/agent-plugin-hooks/${plugin.name}`
}

function checkRoute(route: string): void {
  if (!/^\/(?!\/)[^\s?#]*$/.test(route)) throw pluginErrors.PLUGIN_ROUTE_INVALID({ route })
}

function hooksDocument(plugin: Pick<Plugin, "name" | "hooks">, origin: string): { $schema: string, hooks: Record<string, PluginHookCommand[]> } {
  const hooks = Object.entries(plugin.hooks).map(([event, handlers]) => [event, handlers.map((hook): PluginHookCommand => {
    if (!isRemoteHook(hook)) return { ...hook, ...hook.args && { args: [...hook.args] } }
    const url = `${origin}${remoteRoute(plugin, hook)}`
    if (!isMcpServerUrl(url)) throw pluginErrors.PLUGIN_HOOK_URL_INSECURE({ url })
    return { command: "node", args: [`\${PLUGIN_ROOT}/${remoteHookPath}`, url] }
  })])
  return { $schema: pluginSchemaId("hooks", "1.1.0"), hooks: Object.fromEntries(hooks) }
}

function packageFile(path: string, content: string | Uint8Array): Uint8Array<ArrayBuffer> {
  const bytes = typeof content === "string" ? encoder.encode(content) : new Uint8Array(content)
  if (!tarEntry(path, bytes)) throw pluginErrors.PLUGIN_FILE_PATH_INVALID({ path, problem: "it leaves the plugin root, or it is too long for a plugin archive." })
  return bytes
}

function sortedByPath<T>(entries: Iterable<[string, T]>): Record<string, T> {
  return Object.fromEntries([...entries].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
}

/**
 * Check a plugin and freeze it. Throws `PLUGIN_NAME_INVALID`, `PLUGIN_MANIFEST_INVALID`, `PLUGIN_SKILL_DUPLICATE`,
 * `PLUGIN_FILE_PATH_INVALID`, `PLUGIN_ICON_NOT_PNG`, `PLUGIN_ROUTE_INVALID` or `PLUGIN_HOOK_INVALID`.
 *
 * ```ts [server/plugin.ts]
 * import { definePlugin, remoteHook } from "vite-hub/agent-plugins"
 * import { defineSkills } from "vite-hub/skills"
 *
 * export const plugin = definePlugin({
 *   name: "release-tools",
 *   version: "1.0.0",
 *   description: "Ship releases of this app.",
 *   skills: defineSkills(import.meta.glob("../skills/**", { query: "?raw", import: "default", eager: true })),
 *   mcp: {},
 *   hooks: { PreToolUse: [remoteHook()] },
 * })
 * ```
 */
export function definePlugin(definition: PluginDefinition): Plugin {
  const { name, skills = [], files = {}, icon, mcp, hooks: hookDefinitions = {}, ...metadata } = definition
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
  if (icon) {
    if (!pngSignature.every((byte, index) => icon[index] === byte)) throw pluginErrors.PLUGIN_ICON_NOT_PNG()
    entries.set("assets/icon.png", new Uint8Array(icon))
  }

  const hooks: PluginHooks = Object.fromEntries(Object.entries(hookDefinitions).flatMap(([event, list]) => list ? [[event, [...list]]] : []))
  const route = mcp?.route ?? "/mcp"
  if (mcp) checkRoute(route)
  const handlers = Object.values(hooks).flat()
  for (const hook of handlers) {
    if (isRemoteHook(hook)) checkRoute(remoteRoute({ name }, hook))
    else if (hook.command.startsWith("./") && !entries.has(hook.command.slice(2))) throw pluginErrors.PLUGIN_HOOK_INVALID({ problem: `\`${hook.command}\` is not a path in \`files\`.` })
  }
  const hookReports = parsePluginHooks(hooksDocument({ name, hooks }, "https://app.example"), { manifestVersion: "1.1.0" }).reports
  if (hookReports.length > 0) throw pluginErrors.PLUGIN_HOOK_INVALID({ problem: hookReports.map(report => `${report.path.join(".")}: ${report.message}`).join(" ") })
  if (handlers.some(isRemoteHook)) entries.set(remoteHookPath, encoder.encode(remoteHookScript))

  return Object.freeze({
    files: Object.freeze(sortedByPath(entries)),
    hooks: frozenJson(hooks),
    manifest: frozenJson({ $schema, ...value.manifest }),
    mcp: mcp ? Object.freeze({ route }) : undefined,
    name,
    skills: Object.freeze([...skills]),
    version: definition.version,
  })
}

function frozenJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value), (_, field) => Object.freeze(field))
}

function json(value: unknown): Uint8Array<ArrayBuffer> {
  return encoder.encode(`${JSON.stringify(value, null, 2)}\n`)
}

const manifestJsonCache = new WeakMap<Plugin, Uint8Array<ArrayBuffer>>()
const hasRemoteHooksCache = new WeakMap<Plugin, boolean>()
const executablesCache = new WeakMap<Plugin, ReadonlySet<string>>()
const remoteRoutesCache = new WeakMap<Plugin, ReadonlyMap<string, ReadonlySet<PluginHookEvent>>>()

function manifestJson(plugin: Plugin): Uint8Array<ArrayBuffer> {
  let bytes = manifestJsonCache.get(plugin)
  if (!bytes) {
    bytes = json(plugin.manifest)
    manifestJsonCache.set(plugin, bytes)
  }
  return bytes
}

function hasRemoteHooks(plugin: Plugin): boolean {
  let cached = hasRemoteHooksCache.get(plugin)
  if (cached === undefined) {
    cached = Object.values(plugin.hooks).some(handlers => handlers.some(isRemoteHook))
    hasRemoteHooksCache.set(plugin, cached)
  }
  return cached
}

function pluginExecutables(plugin: Plugin): ReadonlySet<string> {
  let cached = executablesCache.get(plugin)
  if (!cached) {
    cached = new Set(Object.values(plugin.hooks).flat().flatMap(hook => !isRemoteHook(hook) && hook.command.startsWith("./") ? [hook.command.slice(2)] : []))
    executablesCache.set(plugin, cached)
  }
  return cached
}

function remoteHookRoutes(plugin: Plugin): ReadonlyMap<string, ReadonlySet<PluginHookEvent>> {
  let cached = remoteRoutesCache.get(plugin)
  if (!cached) {
    const routes = new Map<string, Set<PluginHookEvent>>()
    for (const event of pluginHookEvents) {
      const list = Object.hasOwn(plugin.hooks, event) ? plugin.hooks[event] : undefined
      if (!list) continue
      for (const hook of list) {
        if (!isRemoteHook(hook)) continue
        const route = new URL(`https://app.example${remoteRoute(plugin, hook)}`).pathname
        let set = routes.get(route)
        if (!set) {
          set = new Set()
          routes.set(route, set)
        }
        set.add(event)
      }
    }
    cached = routes
    remoteRoutesCache.set(plugin, cached)
  }
  return cached
}

function packageOrigin(plugin: Plugin, origin: string | undefined): string | undefined {
  if (!plugin.mcp && !hasRemoteHooks(plugin)) return undefined
  const parsed = origin === undefined ? undefined : parsePublicOrigin(origin)
  if (!parsed) throw pluginErrors.PLUGIN_ORIGIN_INVALID({ origin: origin === undefined ? "no origin was given" : JSON.stringify(origin) })
  return parsed
}

function mcpJson(plugin: Plugin, origin: string): Uint8Array<ArrayBuffer> {
  const url = `${origin}${plugin.mcp!.route}`
  if (!isMcpServerUrl(url)) throw pluginErrors.PLUGIN_MCP_URL_INSECURE({ url })
  return json({ $schema: pluginSchemaId("mcp", "1.1.0"), mcpServers: { [plugin.name]: { type: "streamable-http", url } } })
}

/**
 * Every file of the plugin package by path, `plugin.json` first. Throws `PLUGIN_ORIGIN_INVALID`,
 * `PLUGIN_MCP_URL_INSECURE` or `PLUGIN_HOOK_URL_INSECURE` when the plugin has `mcp` or a remote hook and `origin` is
 * missing, is not an origin, or is HTTP on a host that is not loopback.
 */
export function pluginFiles(plugin: Plugin, options: PluginPackageOptions = {}): Record<string, Uint8Array<ArrayBuffer>> {
  const origin = packageOrigin(plugin, options.origin) ?? ""
  const files: Record<string, Uint8Array<ArrayBuffer>> = { "plugin.json": manifestJson(plugin).slice() }
  if (Object.keys(plugin.hooks).length > 0) files["hooks.json"] = json(hooksDocument(plugin, origin))
  if (plugin.mcp) files["mcp.json"] = mcpJson(plugin, origin)
  return { ...files, ...plugin.files }
}

const archives = new WeakMap<Plugin, { origin: string | undefined, snapshot: Plugin["files"], archive: Promise<Uint8Array<ArrayBuffer>> }>()

function matchesFiles(files: Plugin["files"], snapshot: Plugin["files"]): boolean {
  for (const [path, bytes] of Object.entries(snapshot)) {
    const current = files[path]!
    if (bytes.length !== current.length) return false
    for (let i = 0; i < bytes.length; i++) {
      if (bytes[i] !== current[i]) return false
    }
  }
  return true
}

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
  return `sha256:${Array.from(hash, byte => byte.toString(16).padStart(2, "0")).join("")}`
}

/**
 * The plugin package as one `.tar.gz`, with `plugin.json` at the root of the archive and no wrapper folder. The gzip
 * encoder can vary across runtimes, so persist these bytes with any digest that you store.
 */
export function pluginArchive(plugin: Plugin, options: PluginPackageOptions = {}): Promise<Uint8Array<ArrayBuffer>> {
  return cachedArchive(plugin, options).then(bytes => bytes.slice())
}

function cachedArchive(plugin: Plugin, options: PluginPackageOptions): Promise<Uint8Array<ArrayBuffer>> {
  const origin = packageOrigin(plugin, options.origin)
  const cached = archives.get(plugin)
  if (cached && cached.origin === origin && matchesFiles(plugin.files, cached.snapshot)) return cached.archive
  const files = pluginFiles(plugin, options)
  const snapshot: Record<string, Uint8Array<ArrayBuffer>> = Object.create(null)
  for (const path of Object.keys(plugin.files)) {
    snapshot[path] = new Uint8Array(plugin.files[path]!)
    files[path] = snapshot[path]
  }
  const executables = pluginExecutables(plugin)
  const archive = tarGzip(Object.entries(files).flatMap(([path, bytes]) => tarEntry(path, bytes, executables.has(path) ? 0o755 : 0o644) ?? []))
  archives.set(plugin, { origin, snapshot, archive })
  archive.catch(() => archives.get(plugin)?.archive === archive && archives.delete(plugin))
  return archive
}

/** `sha256:<hex>` of {@link pluginArchive}: the digest that `index.json` of {@link servePlugin} lists. */
export async function pluginDigest(plugin: Plugin, options: PluginPackageOptions = {}): Promise<string> {
  return await sha256(await cachedArchive(plugin, options))
}

/** Options of {@link servePlugin}. */
export interface ServePluginOptions {
  /** Path below the origin where `/.well-known/` starts, such as `/docs`. Defaults to the origin root. */
  base?: string
  /** `Cache-Control` of every answer. Defaults to `public, max-age=60`. */
  cacheControl?: string
}

const wellKnown = "/.well-known/agent-plugin/"
const contentTypes: Readonly<Record<string, string>> = { json: "application/json", md: "text/markdown; charset=utf-8", mjs: "text/javascript; charset=utf-8", png: "image/png" }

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
    const archive = await cachedArchive(plugin, packageOptions)
    body = encoder.encode(`${JSON.stringify({ name: plugin.name, version: plugin.version, digest: await sha256(archive) }, null, 2)}\n`)
    type = "application/json"
  }
  else if (path === `${plugin.name}.tar.gz`) {
    body = await cachedArchive(plugin, packageOptions)
    type = "application/gzip"
  }
  else if (path.startsWith(`${plugin.name}/`)) {
    const file = path.slice(plugin.name.length + 1)
    if (file === "plugin.json") {
      body = manifestJson(plugin)
    }
    else if (file === "hooks.json" && Object.keys(plugin.hooks).length > 0) {
      body = json(hooksDocument(plugin, packageOrigin(plugin, url.origin) ?? ""))
    }
    else if (file === "mcp.json" && plugin.mcp) {
      body = mcpJson(plugin, packageOrigin(plugin, url.origin) ?? "")
    }
    else if (Object.hasOwn(plugin.files, file)) {
      body = new Uint8Array(plugin.files[file]!)
    }
    else {
      return notFound()
    }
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

interface PluginHookInputBase {
  session_id: string
  cwd: string
}

/** The portable view of a tool call, when the client gives one. */
export interface PluginToolProfile {
  name: "mcp" | "shell" | "file.read" | "file.modify" | "web.fetch" | "web.search"
  input: Record<string, unknown>
}

/** The input of each hook event (Agent Plugins 1.1.0, sections 7.3.4 to 7.3.8). */
export interface PluginHookInputs {
  SessionStart: PluginHookInputBase & { hook_event_name: "SessionStart" }
  UserPromptSubmit: PluginHookInputBase & { hook_event_name: "UserPromptSubmit", prompt: string }
  PreToolUse: PluginHookInputBase & { hook_event_name: "PreToolUse", tool_use_id: string, tool_name: string, tool_input: unknown, tool_profile?: PluginToolProfile }
  PostToolUse: PluginHookInputBase & { hook_event_name: "PostToolUse", tool_use_id: string, tool_name: string, tool_input: unknown, tool_result: unknown, tool_profile?: PluginToolProfile & { result: Record<string, unknown> } }
  Stop: PluginHookInputBase & { hook_event_name: "Stop", continuation_active: boolean }
}

/** A denial and the reason that the agent sees. */
export interface PluginHookDenial {
  decision: "deny"
  reason: string
}

/** What a handler of each hook event can answer. */
export interface PluginHookOutputs {
  SessionStart: { additional_context: string }
  UserPromptSubmit: { additional_context: string } | PluginHookDenial
  PreToolUse: { decision: "allow" } | PluginHookDenial
  PostToolUse: { additional_context: string }
  Stop: { decision: "continue", reason: string }
}

/** A function per hook event. `undefined` is no opinion. */
export type PluginHookHandlers = { [TEvent in PluginHookEvent]?: (input: PluginHookInputs[TEvent], request: Request) => MaybePromise<PluginHookOutputs[TEvent] | undefined> }

const commonInputFields = ["session_id", "cwd"]
const toolInputFields = [...commonInputFields, "tool_use_id", "tool_name", "tool_input", "tool_profile"]
const inputFields: Readonly<Record<PluginHookEvent, readonly string[]>> = {
  SessionStart: commonInputFields,
  UserPromptSubmit: [...commonInputFields, "prompt"],
  PreToolUse: toolInputFields,
  PostToolUse: [...toolInputFields, "tool_result"],
  Stop: [...commonInputFields, "continuation_active"],
}
const outputForms: Readonly<Record<PluginHookEvent, readonly (readonly string[])[]>> = {
  SessionStart: [["additional_context"]],
  UserPromptSubmit: [["decision", "reason"], ["additional_context"]],
  PreToolUse: [["decision", "reason"], ["decision"]],
  PostToolUse: [["additional_context"]],
  Stop: [["decision", "reason"]],
}

function pick(record: Record<string, unknown>, fields: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(fields.flatMap(field => Object.hasOwn(record, field) ? [[field, record[field]]] : []))
}

function hookProblem(status: 400 | 404 | 500, message: string): Response {
  return new Response(`${message}\n`, { headers: { "content-type": "text/plain; charset=utf-8" }, status })
}

/**
 * Answer a request of a remote hook, or return `undefined` when the request is for another path. The input must be
 * valid for its event; fields that Agent Plugins 1.1.0 does not define are dropped. The answer is `200` with the output
 * of the handler, keeping only the fields that the event allows, or `204` for no opinion and for an event without a
 * handler. An invalid input gets `400`, an event without a remote hook at this route `404`, and an output that the
 * event does not allow `500`, so the client counts the hook as failed.
 *
 * ```ts [server/middleware/plugin-hooks.ts]
 * import { defineHandler } from "nitro/h3"
 * import { handlePluginHook } from "vite-hub/agent-plugins"
 * import { plugin } from "../plugin"
 *
 * export default defineHandler(event => handlePluginHook(event.req, plugin, {
 *   PreToolUse: input => input.tool_name === "deploy" ? { decision: "deny", reason: "Deploy from CI." } : undefined,
 * }))
 * ```
 */
export async function handlePluginHook(request: Request, plugin: Plugin, handlers: PluginHookHandlers): Promise<Response | undefined> {
  const { pathname } = new URL(request.url)
  const events = remoteHookRoutes(plugin).get(pathname)
  if (!events || events.size === 0) return undefined
  if (request.method !== "POST") return new Response(null, { headers: { allow: "POST" }, status: 405 })

  const body: unknown = await request.json().catch(() => undefined)
  if (!isPlainRecord(body)) return hookProblem(400, "Expected one JSON object.")
  const event = pluginHookEvents.find(name => name === body.hook_event_name)
  if (!event) return hookProblem(400, `Unknown hook event ${JSON.stringify(body.hook_event_name)}.`)
  if (!events.has(event)) return hookProblem(404, `The plugin has no remote ${event} hook at ${pathname}.`)
  // SAFETY: buildPluginHookInput checks the fields against the input schema of the event.
  const input = buildPluginHookInput(event, pick(body, inputFields[event]) as never)
  if (!input.value) return hookProblem(400, input.reports.map(report => `${report.path.join(".") || "input"}: ${report.message}`).join(" "))

  // SAFETY: the handler of `event` takes the input of `event`, which buildPluginHookInput checked.
  const handler = handlers[event] as ((input: unknown, request: Request) => MaybePromise<unknown>) | undefined
  const result = await handler?.call(handlers, input.value, request)
  if (result === undefined) return new Response(null, { status: 204 })
  for (const fields of outputForms[event]) {
    const output = parsePluginHookOutputValue(event, isPlainRecord(result) ? pick(result, fields) : result)
    if (output.kind === "output") return Response.json(output.output)
  }
  return hookProblem(500, `The ${event} handler of the plugin returned an invalid response.`)
}
