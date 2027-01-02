import { existsSync, readFileSync } from "node:fs"

import { viteHubNitroBase } from "@vite-hub/internal/build/page-tools"
import { createNoExternalAddition, isServerEnvironment, resolveViteHubProjectRoot, viteHubGeneratedCodeRoot, viteHubGeneratedOwner, VITEHUB_APP_BASE_URL, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { normalizeNitroPreset } from "@vite-hub/internal/deployment"
import { createDirectoryDefinitionSource, createSuffixDefinitionSource, discoverDefinitions, writeFileIfChanged, writeFileIfChangedSync } from "@vite-hub/internal/definition-catalog"
import { mcpPublicRouteNeedsSignedAuth } from "@vite-hub/internal/feature-inputs"
import { relativeDefinitionFile } from "@vite-hub/internal/inspect"
import { createNitroServerKit, ownAccessRouteMeta } from "@vite-hub/internal/nitro-kit"
import { viteHubBasePath } from "@vite-hub/internal/runtime/page-tools-shared"
import { dirname, relative, resolve } from "pathe"
import { parse as parseYaml } from "yaml"

import { mcpErrorDiagnostics } from "./error-diagnostics.ts"

import type { ViteHubDefinitionSummary, ViteHubInspectionPluginMetadata } from "@vite-hub/internal/inspect"
import type { McpInspectorContext } from "is-mcp-ok/vite"
import type { Plugin, UserConfig } from "vite"
import type { McpOptions } from "./index.ts"

export type { McpOptions } from "./index.ts"

/** One tool file in `server/mcp/tools/`. */
export interface DiscoveredMcpTool {
  /** The absolute path of the file. */
  handler: string
  /** The tool name, which is the file path below `mcp/tools/` without the extension. */
  name: string
  source?: string
}

/** Options of {@link hubMcp}. `vite-hub` passes them from `vitehub({ mcp })`. */
export interface McpVitePluginOptions extends McpOptions {
  /** The name that MCP clients show. Defaults to the `name` of the app's `package.json`. */
  name?: string
  /** Import paths of the generated server entry. `vite-hub` passes its own subpaths. */
  imports?: {
    /** Defaults to `@vite-hub/auth/mcp`. */
    authMcp?: string
    /** Defaults to `@vite-hub/mcp/runtime`. */
    runtime?: string
  }
}

export type McpVitePlugin = Plugin & {
  devtools: { capabilities: { build: false }, setup(context: McpInspectorContext): Promise<void> }
  nitro: { name: string, setup(nitro: { options: { baseURL: string, dev: boolean, preset: string } }): void }
  vitehub: ViteHubInspectionPluginMetadata
}

export const MCP_VITE_PLUGIN_NAME = "@vite-hub/mcp/vite"

const generatedDir = "nitro/mcp"
const handlerModuleId = "#vitehub/mcp/handler"
const mergeNoExternal = createNoExternalAddition("@vite-hub/mcp")
const toolName = /^[\w.-]{1,128}$/

/** Lists the tool files in `mcp/tools/` of each server directory. */
export function discoverMcpTools(options: { rootDir: string, serverDirs?: readonly string[] }): DiscoveredMcpTool[] {
  const serverDirs = options.serverDirs ? [...options.serverDirs] : [resolve(options.rootDir, "server")]
  const tools = discoverDefinitions<DiscoveredMcpTool>("MCP tool", [createDirectoryDefinitionSource("server-mcp-tools", serverDirs, "mcp/tools")])
  for (const tool of tools) {
    if (!toolName.test(tool.name)) {
      throw mcpErrorDiagnostics.MCP_B0002({ message: `[vitehub] ${relativeDefinitionFile(options.rootDir, tool.handler)} would be the MCP tool "${tool.name}". A tool name has 1 to 128 letters, digits, "_", "-", or ".". Rename the file, for example to "${tool.name.replace(/[^\w.-]+/g, "_").slice(0, 128)}.ts".` })
    }
  }
  return tools
}

const markdownFile = /\.md$/i

function discoverMcpFiles(kind: "prompts" | "resources", options: { rootDir: string, serverDirs?: readonly string[] }): DiscoveredMcpTool[] {
  const serverDirs = options.serverDirs ? [...options.serverDirs] : [resolve(options.rootDir, "server")]
  const modules = createDirectoryDefinitionSource<DiscoveredMcpTool>(`server-mcp-${kind}`, serverDirs, `mcp/${kind}`)
  if (kind === "resources") return discoverDefinitions("MCP resource", [modules])
  const markdown = createSuffixDefinitionSource<DiscoveredMcpTool>("server-mcp-prompts-markdown", serverDirs.map(directory => resolve(directory, "mcp/prompts")), markdownFile, (root, file) => relative(root, file).replace(markdownFile, ""))
  return discoverDefinitions("MCP prompt", [modules, markdown])
}

function renderMarkdownPrompt(rootDir: string, file: string): string {
  const invalid = (problem: string) => mcpErrorDiagnostics.MCP_PROMPT_MARKDOWN_INVALID({ message: `[vitehub] ${relativeDefinitionFile(rootDir, file)} is not a valid MCP prompt: ${problem}` })
  const source = readFileSync(file, "utf8")
  const frontmatter = /^---\r?\n(?:([\s\S]*?)\r?\n)?---(?:\r?\n|$)/.exec(source)
  let fields: unknown = {}
  if (frontmatter) {
    try {
      fields = parseYaml(frontmatter[1] ?? "") ?? {}
    }
    catch (error) {
      throw invalid(`the frontmatter is not valid YAML. ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  if (typeof fields !== "object" || fields === null || Array.isArray(fields)) throw invalid("the frontmatter must be a list of `key: value` lines.")
  const definition: string[] = []
  for (const [key, value] of Object.entries(fields)) {
    if (key !== "title" && key !== "description" && key !== "access") throw invalid(`the frontmatter field "${key}" is unknown. Use title, description, or access.`)
    if (key === "access" ? value !== "public" : typeof value !== "string") throw invalid(key === "access" ? "the frontmatter field \"access\" can only be \"public\"." : `the frontmatter field "${key}" must be text.`)
    definition.push(`${key}: ${JSON.stringify(value)}`)
  }
  const text = source.slice(frontmatter?.[0].length ?? 0).trim()
  if (!text) throw invalid("the file has no text below the frontmatter.")
  return `{ ${[...definition, `handler: () => ${JSON.stringify(text)}`].join(", ")} }`
}

const hooksExtensions = [".ts", ".mts", ".js", ".mjs"]

function discoverMcpHooks(options: { rootDir: string, serverDirs: readonly string[] }): string | undefined {
  const files = options.serverDirs.flatMap(directory => hooksExtensions.map(extension => resolve(directory, `mcp${extension}`))).filter(file => existsSync(file))
  if (files.length > 1) {
    throw mcpErrorDiagnostics.MCP_B0004({ message: `[vitehub] Only one MCP hooks module is allowed. Keep one of: ${files.map(file => relativeDefinitionFile(options.rootDir, file)).join(", ")}.` })
  }
  return files[0]
}

interface McpDefinitionFiles {
  tools: DiscoveredMcpTool[]
  prompts: DiscoveredMcpTool[]
  resources: DiscoveredMcpTool[]
  hooks?: string
}

function discoverAll(options: { rootDir: string, serverDirs: readonly string[] }): McpDefinitionFiles {
  const hooks = discoverMcpHooks(options)
  return { tools: discoverMcpTools(options), prompts: discoverMcpFiles("prompts", options), resources: discoverMcpFiles("resources", options), ...(hooks ? { hooks } : {}) }
}

function typeImportSpecifier(from: string, file: string): string {
  const path = relative(from, file).replace(/\.([cm]?)ts$/, ".$1js")
  return path.startsWith(".") ? path : `./${path}`
}

function renderTypes(typesFile: string, hooks: string | undefined): string {
  if (!hooks) return "export {}\n"
  return [
    "declare namespace ViteHub {",
    `  interface McpRegistry { hooks: typeof import(${JSON.stringify(typeImportSpecifier(dirname(typesFile), hooks))}).default }`,
    "}",
    "",
  ].join("\n")
}

function normalizeRoute(value: string, option: "publicRoute" | "route"): string {
  if (!/^\/[\w.~/-]*$/.test(value) || value.includes("//")) {
    throw mcpErrorDiagnostics.MCP_B0001({ message: `[vitehub] mcp.${option} must be a path such as "/mcp", without a query or "//". Got ${JSON.stringify(value)}.` })
  }
  return value.length > 1 ? value.replace(/\/+$/, "") : value
}

function packageName(projectRoot: string): string | undefined {
  const file = resolve(projectRoot, "package.json")
  if (!existsSync(file)) return undefined
  const name: unknown = JSON.parse(readFileSync(file, "utf8")).name
  return typeof name === "string" && name ? name : undefined
}

const oneProcessPresets = new Set(["bun", "deno-server", "node", "node-middleware", "node-server"])

function elicitationUnsupportedHost({ dev, preset }: { dev: boolean, preset: string }): string | undefined {
  if (dev) return undefined
  const normalized = normalizeNitroPreset(preset)
  return oneProcessPresets.has(normalized) ? undefined : normalized
}

interface RenderOptions extends Pick<McpOptions, "allowedOrigins" | "cache" | "instructions" | "serverInfo"> {
  rootDir: string
  auth: boolean | "optional"
  authMcp: string
  elicitationUnsupportedHost: string | undefined
  name: string
  only?: "public"
  publicRoute: string | undefined
  route: string
  runtime: string
}

function renderHandler(files: McpDefinitionFiles, options: RenderOptions): string {
  const field = (key: "prompts" | "resources" | "tools", prefix: string) => {
    const entries = `{ ${files[key].map((file, index) => `${JSON.stringify(file.name)}: ${prefix}${index}`).join(", ")} }`
    return options.only === "public"
      ? `  ${key}: Object.fromEntries(Object.entries(${entries}).filter(([, ${prefix}]) => ${prefix}.access === "public")),`
      : `  ${key}: ${entries},`
  }
  return [
    `import { createMcpHandler } from ${JSON.stringify(options.runtime)}`,
    ...options.auth ? [`import { verifyMcpRequest } from ${JSON.stringify(options.authMcp)}`] : [],
    ...files.tools.map((tool, index) => `import tool${index} from ${JSON.stringify(tool.handler)}`),
    ...files.prompts.map((prompt, index) => markdownFile.test(prompt.handler)
      ? `const prompt${index} = ${renderMarkdownPrompt(options.rootDir, prompt.handler)}`
      : `import prompt${index} from ${JSON.stringify(prompt.handler)}`),
    ...files.resources.map((resource, index) => `import resource${index} from ${JSON.stringify(resource.handler)}`),
    ...files.hooks ? [`import hooks from ${JSON.stringify(files.hooks)}`] : [],
    "",
    "export default createMcpHandler({",
    `  name: ${JSON.stringify(options.name)},`,
    `  route: ${JSON.stringify(options.route)},`,
    ...options.publicRoute ? [`  publicRoute: ${JSON.stringify(options.publicRoute)},`] : [],
    ...options.instructions === undefined ? [] : [`  instructions: ${JSON.stringify(options.instructions)},`],
    ...options.serverInfo === undefined ? [] : [`  serverInfo: ${JSON.stringify(options.serverInfo)},`],
    ...options.allowedOrigins?.length ? [`  allowedOrigins: ${JSON.stringify(options.allowedOrigins.map(origin => new URL(origin).origin))},`] : [],
    ...options.cache?.ttlMs ? [`  cacheTtlMs: ${JSON.stringify(options.cache.ttlMs)},`] : [],
    ...options.elicitationUnsupportedHost ? [`  elicitationUnsupportedHost: ${JSON.stringify(options.elicitationUnsupportedHost)},`] : [],
    field("tools", "tool"),
    ...files.prompts.length ? [field("prompts", "prompt")] : [],
    ...files.resources.length ? [field("resources", "resource")] : [],
    ...files.hooks ? ["  hooks,"] : [],
    ...options.auth ? ["  verify: request => verifyMcpRequest(request),"] : [],
    ...options.auth === "optional" ? ["  optional: true,"] : [],
    "})",
    "",
  ].join("\n")
}

function renderDiscovery(options: { authMcp: string, runtime: string }): string {
  return [
    `import { createMcpOAuthDiscoveryHandler } from ${JSON.stringify(options.runtime)}`,
    `import { serveMcpOAuthDiscovery } from ${JSON.stringify(options.authMcp)}`,
    "",
    "export default createMcpOAuthDiscoveryHandler(request => serveMcpOAuthDiscovery(request))",
    "",
  ].join("\n")
}

function isDefinitionFile(file: string, serverDirs: readonly string[]): boolean {
  const normalized = file.replaceAll("\\", "/")
  if (serverDirs.some(directory => hooksExtensions.some(extension => normalized === resolve(directory, `mcp${extension}`)))) return true
  return serverDirs.some(directory => ["tools", "prompts", "resources"].some(kind => normalized.startsWith(`${resolve(directory, "mcp", kind)}/`)))
    && /\.(?:c|m)?[jt]sx?$/i.test(normalized)
}

function isMarkdownPrompt(file: string, serverDirs: readonly string[]): boolean {
  const normalized = file.replaceAll("\\", "/")
  return markdownFile.test(normalized) && serverDirs.some(directory => normalized.startsWith(`${resolve(directory, "mcp/prompts")}/`))
}

/**
 * The app MCP server: each file in `server/mcp/tools/` is one tool, each module or Markdown file in `server/mcp/prompts/` one prompt, and
 * each file in `server/mcp/resources/` one resource. The server answers at `route` (`/mcp`). By default,
 * every request needs an OAuth access token from `mcpOAuth()` of `vite-hub/auth/mcp`, and the server answers
 * the OAuth discovery documents at the origin root. `auth: false` makes every definition public. `publicRoute` serves the tools with `access: "public"` to anyone.
 * The default export of `server/mcp.ts` gives hooks, and `.vitehub/types/mcp.d.ts` types its caller.
 */
export function hubMcp(options: McpVitePluginOptions = {}): McpVitePlugin {
  const route = normalizeRoute(options.route ?? "/mcp", "route")
  const publicRoute = options.publicRoute === undefined ? undefined : normalizeRoute(options.publicRoute, "publicRoute")
  if (publicRoute === route) {
    throw mcpErrorDiagnostics.MCP_B0001({ message: `[vitehub] mcp.publicRoute must differ from mcp.route. Both are ${JSON.stringify(route)}.` })
  }
  const ttlMs = options.cache?.ttlMs
  if (ttlMs !== undefined && !(Number.isSafeInteger(ttlMs) && ttlMs >= 0)) {
    throw mcpErrorDiagnostics.MCP_CACHE_TTL_INVALID({ ttlMs })
  }
  const auth = options.auth ?? true
  if (mcpPublicRouteNeedsSignedAuth(publicRoute, auth)) {
    throw mcpErrorDiagnostics.MCP_B0003({ message: `[vitehub] mcp.publicRoute needs auth: true. With mcp: { auth: ${JSON.stringify(auth)} }, the tools with access: "public" are public on ${JSON.stringify(route)} already.` })
  }
  const imports = { authMcp: options.imports?.authMcp ?? "@vite-hub/auth/mcp", runtime: options.imports?.runtime ?? "@vite-hub/mcp/runtime" }
  let vitest = false
  let projectRoot = process.cwd()
  const codeRoot = () => viteHubGeneratedCodeRoot(projectRoot, vitest ? "vitest" : "app")
  let serverDirs: string[] = []
  let base = ""
  let unsupportedHost: string | undefined

  const handlerFile = () => resolve(codeRoot(), generatedDir, "handler.ts")
  const publicHandlerFile = () => resolve(codeRoot(), generatedDir, "public.ts")
  const typesFile = () => resolve(projectRoot, ".vitehub/types/mcp.d.ts")
  const name = () => options.name ?? packageName(projectRoot) ?? "app"
  const server = () => ({ allowedOrigins: options.allowedOrigins, cache: options.cache, instructions: options.instructions, serverInfo: options.serverInfo, elicitationUnsupportedHost: unsupportedHost })
  const write = (writer: (file: string, contents: string) => unknown) => {
    const files = discoverAll({ rootDir: projectRoot, serverDirs })
    const publicPath = publicRoute ? `${base}${publicRoute}` : undefined
    const written = [writer(handlerFile(), renderHandler(files, { rootDir: projectRoot, auth, ...imports, ...server(), publicRoute: publicPath, name: name(), route: `${base}${route}` }))]
    if (!vitest) written.push(writer(typesFile(), renderTypes(typesFile(), files.hooks)))
    if (publicRoute) written.push(writer(publicHandlerFile(), renderHandler(files, { rootDir: projectRoot, auth: false, ...imports, ...server(), publicRoute: publicPath, name: name(), only: "public", route: `${base}${publicRoute}` })))
    return written
  }
  const fields = (kind: "prompts" | "resources" | "tools") => [
    { label: "Route", value: `${base}${route}` },
    { label: "Auth", value: auth === "optional" ? "OAuth (mcpOAuth), optional" : auth ? "OAuth (mcpOAuth)" : "public" },
    ...publicRoute ? [{ label: "Public route", value: `${base}${publicRoute} (${kind} with access: "public")` }] : [],
  ]
  const inspector = (kind: "prompts" | "resources") => ({
    kind: kind === "prompts" ? "mcp-prompt" : "mcp-resource",
    label: kind === "prompts" ? "MCP prompts" : "MCP resources",
    list: (): ViteHubDefinitionSummary[] => discoverMcpFiles(kind, { rootDir: projectRoot, serverDirs }).map(file => ({
      fields: fields(kind),
      file: relativeDefinitionFile(projectRoot, file.handler),
      name: file.name,
      source: `server/mcp/${kind}`,
    })),
  })

  return {
    name: MCP_VITE_PLUGIN_NAME,
    enforce: "pre",
    devtools: {
      capabilities: { build: false },
      async setup(context) {
        const { mcpInspector } = await import("is-mcp-ok/vite")
        const panel = mcpInspector({ endpoint: `${base}${route}` })
        if (context.viteConfig.plugins.some(plugin => plugin.name === panel.name)) return
        panel.devtools.setup(context)
      },
    },
    vitehub: {
      inspect: () => ({
        definitions: [{
          kind: "mcp-tool",
          label: "MCP tools",
          list: (): ViteHubDefinitionSummary[] => discoverMcpTools({ rootDir: projectRoot, serverDirs }).map(tool => ({
            fields: fields("tools"),
            file: relativeDefinitionFile(projectRoot, tool.handler),
            name: tool.name,
            source: "server/mcp/tools",
          })),
        }, inspector("prompts"), inspector("resources")],
      }),
    },
    nitro: {
      name: MCP_VITE_PLUGIN_NAME,
      setup({ options }) {
        base = viteHubBasePath(options.baseURL)
        unsupportedHost = elicitationUnsupportedHost(options)
        write(writeFileIfChangedSync)
      },
    },
    config(config) {
      vitest = viteHubGeneratedOwner(config) === "vitest"
      projectRoot = resolveViteHubProjectRoot(resolve(config.root ?? process.cwd()))
      // SAFETY: ViteHub writes this string-array metadata through its shared Vite config contract.
      const configured = (config as UserConfig & { [VITEHUB_SERVER_DIRS]?: string[] })[VITEHUB_SERVER_DIRS]
      serverDirs = configured ?? [resolve(projectRoot, "server")]
      const kit = createNitroServerKit((config as { nitro?: unknown }).nitro)
      const appBase: unknown = Reflect.get(config, VITEHUB_APP_BASE_URL)
      base = typeof appBase === "string" ? viteHubBasePath(appBase) : viteHubNitroBase(config)
      write(writeFileIfChangedSync)
      kit.addHandler({ handler: handlerFile(), ...auth === true ? { meta: { ...ownAccessRouteMeta } } : {}, route })
      if (publicRoute) kit.addHandler({ handler: publicHandlerFile(), meta: { ...ownAccessRouteMeta }, route: publicRoute })
      if (auth) {
        const discoveryFile = resolve(codeRoot(), generatedDir, "discovery.ts")
        writeFileIfChangedSync(discoveryFile, renderDiscovery(imports))
        kit.addHandler({ handler: discoveryFile, middleware: true, route: "/**" }, "start")
      }
      const alias = kit.config.alias && typeof kit.config.alias === "object" ? kit.config.alias : {}
      kit.config.alias = { ...alias, [handlerModuleId]: handlerFile() }
      ;(config as { nitro?: unknown }).nitro = kit.config
    },
    configEnvironment(name, config) {
      if (!isServerEnvironment(name, config)) return
      return { resolve: { noExternal: mergeNoExternal(config.resolve?.noExternal) } }
    },
    resolveId: {
      filter: { id: /^#vitehub\/mcp\/handler$/ },
      handler(id) {
        if (id === handlerModuleId) return handlerFile()
      },
    },
    configureServer(server) {
      const rewrite = () => Promise.all(write(writeFileIfChanged)).catch(error => server.config.logger.error(String(error)))
      const refresh = (file: string) => {
        if (isDefinitionFile(file, serverDirs) || isMarkdownPrompt(file, serverDirs)) rewrite()
      }
      server.watcher.on("add", refresh)
      server.watcher.on("unlink", refresh)
      server.watcher.on("change", (file) => {
        if (isMarkdownPrompt(file, serverDirs)) rewrite()
      })
    },
  }
}
