import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative, resolve, sep } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import ts from "typescript"

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const docsRoot = join(repoRoot, "docs")
const packagesRoot = join(repoRoot, "packages")
const fenceLanguages = new Set(["ts", "typescript", "tsx", "mts"])
export const fragmentMarker = "fragment"
export const failsMarker = "fails"

function listMarkdown(directory) {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith(".md"))
    .map(entry => join(entry.parentPath, entry.name))
    .sort()
}

function packageRoots() {
  return readdirSync(packagesRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && existsSync(join(packagesRoot, entry.name, "package.json")))
    .map(entry => join(packagesRoot, entry.name))
    .sort()
}

export function snippetSources() {
  const docs = listMarkdown(join(docsRoot, "content/docs")).map(file => ({ file, root: docsRoot }))
  const readmes = packageRoots()
    .map(root => ({ file: join(root, "README.md"), root }))
    .filter(source => existsSync(source.file))
  return [...docs, ...readmes]
}

export function extractBlocks(markdown, languages = fenceLanguages) {
  const lines = markdown.replaceAll("\r\n", "\n").split("\n")
  const blocks = []
  for (let index = 0; index < lines.length; index++) {
    const open = /^(\s*)(`{3,}|~{3,})(\S*)\s*(.*)$/.exec(lines[index])
    if (!open) continue
    const [, indent, fence, language, info] = open
    const close = new RegExp(`^\\s*${fence[0] === "`" ? "`" : "~"}{${fence.length},}\\s*$`)
    const body = []
    let end = index + 1
    while (end < lines.length && !close.test(lines[end])) {
      body.push(lines[end].startsWith(indent) ? lines[end].slice(indent.length) : lines[end].trimStart())
      end++
    }
    if (languages.has(language)) {
      const label = /\[(.+)\]/.exec(info)?.[1] ?? /^\/\/ (\S+\.(?:[cm]?ts|tsx))$/.exec(body[0] ?? "")?.[1]
      const meta = info.replace(/\[.+\]/, "").split(/\s+/).filter(Boolean)
      const fails = meta.find(entry => entry.startsWith(`${failsMarker}=`))?.slice(failsMarker.length + 1).split(",").map(code => Number(code.replace(/^TS/, "")))
      blocks.push({ code: body.join("\n"), end: end + 1, fails, fragment: meta.includes(fragmentMarker), indent, label, language, line: index + 1 })
    }
    index = end
  }
  return blocks
}

const options = {
  allowImportingTsExtensions: true,
  esModuleInterop: true,
  jsx: ts.JsxEmit.Preserve,
  lib: ["lib.esnext.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts", "lib.dom.asynciterable.d.ts"],
  module: ts.ModuleKind.ESNext,
  moduleDetection: ts.ModuleDetectionKind.Force,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  noEmit: true,
  resolveJsonModule: true,
  skipLibCheck: true,
  strict: true,
  target: ts.ScriptTarget.ESNext,
  types: ["node", "vite/client"],
}

const ambientFiles = [join(packagesRoot, "env/dist/virtual-module.d.ts")]
const nuxtModules = {
  "@nuxt/ui": "ui",
  "@vite-hub/database/nuxt": "database",
  "@vite-hub/docs/nuxt": "docs",
  "@vite-hub/ui/nuxt": "viteHubUI",
  "vite-hub/nuxt": "vitehub",
}
const appDeclarations = [
  {
    code: `import type {} from "vite-hub/_internal/runtime/internal/h3"\nexport {}\n`,
    file: join(docsRoot, ".snippets/standard-context.d.ts"),
  },
  {
    code: [
      `declare module "*.vue" {`,
      `  const component: import("vue").DefineComponent`,
      `  export default component`,
      `}`,
      `declare module "*?raw" {`,
      `  const text: string`,
      `  export default text`,
      `}`,
    ].join("\n"),
    file: join(docsRoot, ".snippets/vue-shim.d.ts"),
  },
  {
    code: [
      `declare module "cloudflare:workers" {`,
      `  export abstract class DurableObject<Env = unknown> {`,
      `    protected ctx: { storage: { get<T>(key: string): Promise<T | undefined>, put(key: string, value: unknown): Promise<void> } }`,
      `    protected env: Env`,
      `  }`,
      `}`,
    ].join("\n"),
    file: join(docsRoot, ".snippets/cloudflare-workers.d.ts"),
  },
  {
    code: [
      `declare module "#vitehub/auth/server" {`,
      `  export * from "@vite-hub/auth/server"`,
      `  export { default } from "@vite-hub/auth/server"`,
      `}`,
    ].join("\n"),
    file: join(docsRoot, ".snippets/vitehub-auth-server.d.ts"),
  },
  {
    code: [
      `declare module "@nuxt/schema" {`,
      `  interface NuxtConfig {`,
      ...Object.entries(nuxtModules).map(([module, key]) => `    ${key}?: typeof import("${module}").default extends (options: infer O, ...rest: never[]) => unknown ? Partial<O> | false : never`),
      `  }`,
      `}`,
      `export {}`,
    ].join("\n"),
    file: join(docsRoot, ".snippets/nuxt-modules.d.ts"),
  },
]

function withAppGlobals(snippet) {
  const appConfig = /(^|\/)app\.config\.ts$/.test(snippet.label ?? "") && !/^import\b[^\n]*\bdefineAppConfig\b/m.test(snippet.code)
  if (appConfig) return `${snippet.code}\ndeclare var defineAppConfig: typeof import("nuxt/app").defineAppConfig\n`
  const nuxtConfig = /(^|\/)nuxt\.config\.ts$/.test(snippet.label ?? "") || /^export default defineNuxtConfig\(/m.test(snippet.code)
  if (!nuxtConfig || /^import\b[^\n]*\bdefineNuxtConfig\b/m.test(snippet.code)) return snippet.code
  return `${snippet.code}\ndeclare var defineNuxtConfig: typeof import("nuxt/config").defineNuxtConfig\n`
}

export function collectSnippets(sources = snippetSources()) {
  const snippets = []
  for (const source of sources) {
    const page = relative(repoRoot, source.file)
    const used = new Set()
    const markdown = readFileSync(source.file, "utf8")
    const fixtures = extractBlocks(markdown, new Set(["dotenv"]))
      .filter(block => block.label && !block.fragment)
      .map(({ code, label }) => ({ code, label }))
    const emailTemplates = extractBlocks(markdown, new Set(["md"]))
      .filter(block => !block.fragment && /^server\/emails\/.+\.md$/.test(block.label ?? ""))
      .map(({ code, label }) => ({ code, name: label.slice("server/emails/".length, -".md".length) }))
    extractBlocks(markdown).forEach((block, index) => {
      const extension = block.language === "tsx" ? ".tsx" : ".ts"
      let name = block.label && /\.(?:[cm]?ts|tsx)$/.test(block.label) ? block.label.replace(/^\/+/, "") : `block-${index}${extension}`
      if (used.has(name)) name = `${index}/${name}`
      used.add(name)
      const pageRoot = join(source.root, ".snippets", page.replaceAll("/", "__"))
      snippets.push({ ...block, emailTemplates, file: join(pageRoot, name), fixtures, page, pageRoot })
    })
  }
  return snippets
}

function abilitiesDeclarations(snippets) {
  const rules = snippets.filter(snippet => snippet.label === "shared/abilities.ts" && isAppFile(snippet))
  if (rules.length > 1) throw new Error(`Only one page can show shared/abilities.ts. Found: ${rules.map(snippet => snippet.page).join(", ")}`)
  if (!rules.length) return []
  return [[join(docsRoot, ".snippets/vitehub-auth-abilities.d.ts"), [
    `declare global {`,
    `  namespace ViteHub {`,
    `    interface AuthRegistry { abilities: typeof import(${JSON.stringify(rules[0].file)}).default }`,
    `  }`,
    `}`,
    `export {}`,
  ].join("\n")]]
}
const isAppFile = snippet => !snippet.fragment && !snippet.fails

const workflowStepFile = /(?:^|\/)workflows\/(.+)\/(\d+[.-]?[^/]*\.m?ts)$/

export async function generatedDeclarations(pageSnippets) {
  const workflows = new Map()
  for (const snippet of pageSnippets) {
    const match = workflowStepFile.exec(snippet.label ?? "")
    if (!match || !isAppFile(snippet)) continue
    const definition = workflows.get(match[1]) ?? { handler: snippet.file.slice(0, -match[2].length - 1), name: match[1], steps: [] }
    definition.steps.push(snippet.file)
    workflows.set(match[1], definition)
  }
  for (const snippet of pageSnippets) {
    const index = /(?:^|\/)workflows\/(.+)\/index\.m?ts$/.exec(snippet.label ?? "")
    const definition = index && isAppFile(snippet) ? workflows.get(index[1]) : undefined
    if (definition) definition.handler = snippet.file
  }
  const declarations = [...await registryDeclarations(pageSnippets), ...await envDeclarations(pageSnippets), ...await emailTemplateDeclarations(pageSnippets)]
  if (!workflows.size) return declarations
  const { createWorkflowTypes } = await import(pathToFileURL(join(packagesRoot, "workflow/dist/vite.js")).href)
  const file = join(pageSnippets[0].pageRoot, ".vitehub/workflow.d.ts")
  return [...declarations, { code: createWorkflowTypes(file, [...workflows.values()], "@vite-hub/workflow"), file }]
}

function definitionName(directory, kind) {
  const server = new RegExp(`^server/${directory}/(.+)\\.(?:[cm]?ts|tsx)$`)
  const suffix = new RegExp(`^(?:src/)?(.+)\\.${kind}\\.[cm]?ts$`)
  return (label) => {
    const serverPath = server.exec(label)?.[1]
    let name = serverPath?.replace(/\/index$/i, "") ?? suffix.exec(label)?.[1]
    if (serverPath && (kind === "channel" || kind === "connection")) name = name.replace(new RegExp(`\\.${kind}$`, "i"), "")
    const names = name ? [name] : []
    if (serverPath && kind === "queue") {
      const suffixName = suffix.exec(label)?.[1]
      if (suffixName) names.push(suffixName)
    }
    return names
  }
}

async function collectionNames(label, code) {
  const name = /^server\/collections\/(.+)\.[cm]?ts$/.exec(label)?.[1]
  if (!name) return []
  const exportName = name.split("/").at(-1)
  const { inspectCollectionModule } = await import(pathToFileURL(join(packagesRoot, "source/dist/vite.js")).href)
  return inspectCollectionModule(label, code, exportName).routeEnabled ? [name] : []
}

async function channelNames(label, code, pageSnippets) {
  const names = definitionName("channels", "channel")(label)
  if (!names.length || !label.startsWith("server/channels/")) return names
  const indexFolder = /^server\/channels\/(.+)\/index\.(?:[cm]?ts|tsx)$/i
  if (pageSnippets.some((snippet) => {
    const indexLabel = snippet.label?.replace(/^\/+/, "") ?? ""
    const folder = isAppFile(snippet) && indexFolder.exec(indexLabel)?.[1]
    return folder && label !== indexLabel && label.startsWith(`server/channels/${folder}/`)
  })) return []
  const { isOutboundChannelSource } = await import(pathToFileURL(join(packagesRoot, "channels/dist/vite.js")).href)
  return isOutboundChannelSource(code, label) ? names : []
}

const globalModules = name => entries => ["declare global {", `  interface ${name} {`, ...entries.map(([key, path]) => `    ${key}: typeof import(${path})`), "  }", "}", "export {}"]

const registries = [
  {
    definitions: definitionName("queues", "queue"),
    render: entries => [`import "@vite-hub/queue"`, `declare module "@vite-hub/queue" {`, "  interface QueueRegistry {", ...entries.map(([key, path]) => `    ${key}: typeof import(${path}).default`), "  }", "}"],
    type: "queue",
  },
  { definitions: channelNames, render: globalModules("ViteHubChannelDefinitionModules"), type: "channels" },
  { definitions: definitionName("connections", "connection"), render: globalModules("ViteHubConnectionDefinitionModules"), type: "connections" },
  { definitions: definitionName("browsers", "browser"), render: globalModules("ViteHubBrowserDefinitionModules"), type: "browser" },
  {
    definitions: label => /^(?:server\/auth(?:\/index)?|server\.auth)\.[cm]?ts$/.test(label) ? ["definition"] : [],
    render: entries => ["declare global {", "  namespace ViteHub {", "    interface AuthRegistry {", ...entries.map(([key, path]) => `      ${key}: typeof import(${path}).default`), "    }", "  }", "}", "export {}"],
    type: "auth",
  },
  {
    definitions: label => [/^server\/sources\/(.+)\.[cm]?ts$/.exec(label)?.[1]].filter(Boolean),
    render: entries => ["declare global {", "  interface ViteHubSourceMap {", ...entries.map(([key, path]) => `    ${key}: typeof import(${path}).default`), "  }", "}", "export {}"],
    type: "source",
  },
  {
    definitions: collectionNames,
    render: entries => ["declare global {", "  interface ViteHubCollectionMap {", ...entries.map(([key, path, name]) => `    ${key}: typeof import(${path})[${JSON.stringify(name.split("/").at(-1))}]`), "  }", "}", "export {}"],
    type: "collections",
  },
  {
    definitions: label => [/^server\/webhooks\/([a-z0-9][a-z0-9-]*)\.[cm]?ts$/.exec(label)?.[1]].filter(Boolean),
    render: entries => [`import "@vite-hub/webhooks"`, `declare module "@vite-hub/webhooks" {`, "  interface WebhookRegistry {", ...entries.map(([key, path]) => `    ${key}: typeof import(${path}).default`), "  }", "}"],
    type: "webhooks",
  },
  {
    definitions: (label) => {
      if (label === "src/database.ts") return ["default"]
      const name = /^server\/databases\/([^/]+)(?:\/index)?\.[cm]?ts$/.exec(label)?.[1] ?? /^(?:src\/)?(.+)\.database\.[cm]?ts$/.exec(label)?.[1]
      return name ? [name] : []
    },
    render: entries => ["@vite-hub/database", "vite-hub/database"].flatMap(module => [
      `import ${JSON.stringify(module)}`,
      `declare module ${JSON.stringify(module)} {`,
      "  interface DatabaseRegistry {",
      ...entries.map(([key, path]) => `    ${key}: { dialect: typeof import(${path}).default extends { dialect: "postgresql" } ? "postgresql" : "sqlite"; schema: typeof import(${path}).default.schema; relations: typeof import(${path}).default.relations }`),
      "  }",
      "}",
    ]),
    type: "database",
  },
]

async function registryDeclarations(pageSnippets) {
  const declarations = []
  for (const registry of registries) {
    const definitions = new Map()
    for (const snippet of pageSnippets) {
      if (!isAppFile(snippet) || !snippet.label) continue
      const label = snippet.label.replace(/^\/+/, "")
      if (/\.d\.(?:[cm]?ts|tsx)$/i.test(label)) continue
      for (const name of await registry.definitions(label, snippet.code, pageSnippets)) if (!definitions.has(name)) definitions.set(name, snippet.file)
    }
    if (!definitions.size) continue
    const file = join(pageSnippets[0].pageRoot, `.vitehub/${registry.type}.d.ts`)
    const entries = [...definitions].map(([name, handler]) => {
      const path = relative(dirname(file), handler).replace(/\.tsx?$/, "")
      return [JSON.stringify(name), JSON.stringify(path.startsWith(".") ? path : `./${path}`), name]
    })
    declarations.push({ code: `${registry.render(entries).join("\n")}\n`, file })
  }
  return declarations
}

async function emailTemplateDeclarations(pageSnippets) {
  const templates = pageSnippets[0].emailTemplates ?? []
  if (!templates.length) return []
  const { renderEmailTemplateTypes } = await import(pathToFileURL(join(packagesRoot, "email/dist/vite.js")).href)
  const sources = templates.map(({ code, name }) => ({ file: `server/emails/${name}.md`, name, source: code }))
  const [scoped, framework] = await Promise.all(["@vite-hub/email", "vite-hub/email"].map(importBase => renderEmailTemplateTypes(sources, importBase)))
  return [
    { code: `${scoped.registry}\n${framework.registry}`, file: join(pageSnippets[0].pageRoot, ".vitehub/types/email-templates.d.ts") },
    { code: scoped.modules, file: join(pageSnippets[0].pageRoot, ".vitehub/types/email.d.ts") },
  ]
}

const configFile = /(?:^|\/)(?:vite|nuxt)\.config\.m?ts$/
const envTypesFile = ".vitehub/types/env.d.ts"

async function vitePlugins(plugins) {
  const plugin = await plugins
  if (!Array.isArray(plugin)) return plugin ? [plugin] : []
  return (await Promise.all(plugin.map(vitePlugins))).flat()
}

function mergeEnv(target, declarations) {
  for (const section of ["define", "public", "server"]) {
    if (declarations?.[section]) target[section] = { ...target[section], ...declarations[section] }
  }
}

async function envDeclarations(pageSnippets) {
  const configs = pageSnippets.filter(snippet => isAppFile(snippet) && configFile.test(snippet.label ?? "") && /\benv\s*:|\bhubEnv\s*\(/.test(snippet.code))
  if (!configs.length) return []
  const env = {}
  const plugins = []
  const directory = mkdtempSync(join(packagesRoot, "vite-hub/.snippet-config-"))
  globalThis.defineNuxtConfig ??= config => config
  try {
    for (const fixture of pageSnippets[0].fixtures ?? []) {
      const file = resolve(directory, fixture.label)
      if (!file.startsWith(`${directory}${sep}`)) continue
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, fixture.code)
    }
    for (const [index, snippet] of configs.entries()) {
      const file = join(directory, `${index}.ts`)
      writeFileSync(file, snippet.code)
      let config
      try {
        config = await (await import(pathToFileURL(file).href)).default
        if (typeof config === "function") config = await config({ command: "serve", mode: "development", isSsrBuild: false, isPreview: false })
      }
      catch {
        return []
      }
      mergeEnv(env, config.env)
      const configPlugins = await vitePlugins(config.plugins)
      const nuxtEnv = [config.vitehub?.env, ...(config.modules ?? [])
        .filter(module => Array.isArray(module) && module[0] === "vite-hub/nuxt")
        .map(module => module[1]?.env)].filter(Boolean)
      if (nuxtEnv.length) {
        const { hubEnv } = await import(pathToFileURL(join(packagesRoot, "env/dist/vite.js")).href)
        for (const options of nuxtEnv) configPlugins.push(hubEnv(options))
      }
      for (const plugin of configPlugins.filter(entry => entry?.name === "@vite-hub/env/vite")) {
        plugins.push(plugin)
        mergeEnv(env, plugin.api.resolveDeclarations(config))
      }
    }
  }
  finally {
    rmSync(directory, { force: true, recursive: true })
  }
  try {
    return await envTypes(pageSnippets[0].pageRoot, env, plugins)
  }
  catch (error) {
    throw new Error(`${pageSnippets[0].page}: the Env options of the page do not generate types.`, { cause: error })
  }
}

export function defaultEnvDeclarations() {
  return envTypes(join(docsRoot, ".snippets"), {}, [])
}

async function envTypes(pageRoot, env, plugins) {
  if (!plugins.length) {
    const { vitehub } = await import(pathToFileURL(join(packagesRoot, "vite-hub/dist/index.js")).href)
    plugins.push((await vitePlugins(vitehub({ host: "node" }))).find(entry => entry?.name === "@vite-hub/env/vite"))
  }
  const root = mkdtempSync(join(tmpdir(), "vitehub-snippet-env-"))
  let code
  try {
    for (const [index, plugin] of plugins.toReversed().entries()) {
      try {
        await plugin.api.prepareTypes(env, root)
        break
      }
      catch (error) {
        if (index === plugins.length - 1) throw error
      }
    }
    code = readFileSync(join(root, envTypesFile), "utf8")
  }
  finally {
    rmSync(root, { force: true, recursive: true })
  }
  const authEnv = [
    `import type { ServerEnv } from "#vitehub/env/server"`,
    "declare global {",
    "  namespace ViteHub {",
    "    interface AuthRuntimeEnv extends ServerEnv {}",
    "  }",
    "}",
    "",
  ].join("\n")
  return [
    { code, file: join(pageRoot, envTypesFile) },
    {
      code: [
        `import type { PublicEnv as GeneratedPublicEnv } from "#vitehub/env/public"`,
        `import type { ServerEnv as GeneratedServerEnv } from "#vitehub/env/server"`,
        ...["@vite-hub/env", "vite-hub/env"].flatMap(module => [
          `declare module ${JSON.stringify(module)} {`,
          "  interface PublicEnv extends GeneratedPublicEnv {}",
          "  interface ServerEnv extends GeneratedServerEnv {}",
          "}",
        ]),
        "",
      ].join("\n"),
      file: join(pageRoot, ".vitehub/types/env-accessors.d.ts"),
    },
    { code: authEnv, file: join(pageRoot, ".vitehub/types/auth.d.ts") },
  ]
}

const installedSourceFiles = new Map()
const installedResolutions = new Map()

export function checkSnippets(snippets, declarations = [], oldProgram = undefined) {
  const virtualFiles = new Map([
    ...[...appDeclarations, ...declarations].map(declaration => [declaration.file, declaration.code]),
    ...abilitiesDeclarations(snippets),
    ...snippets.map(snippet => [snippet.file, withAppGlobals(snippet)]),
  ])
  const versions = new Map()
  const labelFiles = new Map()
  for (const snippet of snippets) {
    if (!snippet.pageRoot || !/\.(m?ts|tsx)$/.test(snippet.label ?? "")) continue
    const file = join(snippet.pageRoot, snippet.label.replace(/^\/+/, ""))
    labelFiles.set(snippet.file, file)
    versions.set(file, [...versions.get(file) ?? [], snippet])
  }
  const lines = new Map(snippets.map(snippet => [snippet.file, snippet.line]))
  const shownVersion = (file, importer) => {
    const shown = versions.get(file).filter(isAppFile)
    const line = lines.get(importer) ?? Number.POSITIVE_INFINITY
    return (shown.findLast(snippet => snippet.line < line) ?? shown[0])?.file ?? file
  }
  const virtualDirectories = new Set()
  for (const file of virtualFiles.keys()) {
    for (let directory = dirname(file); directory !== dirname(directory) && !virtualDirectories.has(directory); directory = dirname(directory)) virtualDirectories.add(directory)
  }
  const host = ts.createCompilerHost(options)
  const fileExists = host.fileExists.bind(host)
  const readFile = host.readFile.bind(host)
  const getSourceFile = host.getSourceFile.bind(host)
  const directoryExists = host.directoryExists.bind(host)
  host.fileExists = file => virtualFiles.has(file) || fileExists(file)
  host.readFile = file => virtualFiles.get(file) ?? readFile(file)
  host.directoryExists = directory => virtualDirectories.has(directory) || directoryExists(directory)
  host.getSourceFile = (file, languageVersion, onError, shouldCreate) => {
    if (virtualFiles.has(file)) return ts.createSourceFile(file, virtualFiles.get(file), languageVersion, true)
    let sourceFile = installedSourceFiles.get(file)
    if (!sourceFile) {
      sourceFile = getSourceFile(file, languageVersion, onError, shouldCreate)
      if (sourceFile) installedSourceFiles.set(file, sourceFile)
    }
    return sourceFile
  }
  const appRoot = join(packagesRoot, "vite-hub/__snippet.ts")
  const singletons = new Set(["vite"])
  const fallbackRoots = [docsRoot, ...packageRoots()].map(root => join(root, "__snippet.ts"))
  const nuxtRoot = [appRoot, ...fallbackRoots].map(root => ts.resolveModuleName("nuxt/package.json", root, options, host).resolvedModule).find(Boolean)
  const schemaRoot = nuxtRoot && join(dirname(realpathSync(nuxtRoot.resolvedFileName)), "__snippet.ts")
  const resolveModuleName = (text, root) => {
    if (virtualFiles.has(root)) return ts.resolveModuleName(text, root, options, host)
    const key = `${text}\0${root}`
    if (!installedResolutions.has(key)) installedResolutions.set(key, ts.resolveModuleName(text, root, options, host))
    return installedResolutions.get(key)
  }
  host.resolveModuleNameLiterals = (literals, containingFile) => literals.map(({ text }) => {
    if (virtualFiles.has(containingFile) && /^\.\.?\//.test(text)) {
      const resolved = ts.resolveModuleName(text, labelFiles.get(containingFile) ?? containingFile, options, host)
      const file = resolved.resolvedModule?.resolvedFileName
      if (!file || !versions.has(file)) return resolved
      return { ...resolved, resolvedModule: { ...resolved.resolvedModule, resolvedFileName: shownVersion(file, containingFile) } }
    }
    const bare = !/^[./~#]/.test(text)
    if (singletons.has(text.split("/")[0])) return resolveModuleName(text, appRoot)
    const roots = !virtualFiles.has(containingFile) || !bare
      ? [containingFile]
      : text === "@nuxt/schema" && schemaRoot
        ? [schemaRoot]
        : containingFile.startsWith(`${docsRoot}/`) ? [appRoot, containingFile, ...fallbackRoots] : [containingFile, ...fallbackRoots]
    let resolved
    for (const root of roots) {
      resolved = resolveModuleName(text, root)
      if (resolved.resolvedModule) return resolved
    }
    return resolved
  })

  const typedEnv = declarations.some(declaration => declaration.file.endsWith(`/${envTypesFile}`))
  const program = ts.createProgram([...typedEnv ? [] : ambientFiles, ...virtualFiles.keys()], options, host, oldProgram)
  const failures = []
  for (const snippet of snippets) {
    if (snippet.fragment) continue
    const sourceFile = program.getSourceFile(snippet.file)
    let diagnostics
    try {
      diagnostics = [...program.getSyntacticDiagnostics(sourceFile), ...program.getSemanticDiagnostics(sourceFile)]
    }
    catch (error) {
      diagnostics = [{ code: 0, file: sourceFile, messageText: `TypeScript crashed: ${String(error).split("\n")[0]}`, start: 0 }]
    }
    if (snippet.fails) {
      const codes = new Set(diagnostics.map(diagnostic => diagnostic.code))
      const missing = snippet.fails.filter(code => !codes.has(code))
      diagnostics = diagnostics.filter(diagnostic => !snippet.fails.includes(diagnostic.code))
      if (missing.length) diagnostics.unshift({ code: 0, file: sourceFile, messageText: `The block is marked \`${failsMarker}=${snippet.fails.map(code => `TS${code}`).join(",")}\`, but it does not fail with ${missing.map(code => `TS${code}`).join(", ")}.`, start: 0 })
    }
    if (!diagnostics.length) continue
    failures.push({
      snippet,
      diagnostics: diagnostics.map(diagnostic => ({
        code: diagnostic.code,
        line: snippet.line + 1 + sourceFile.getLineAndCharacterOfPosition(diagnostic.start ?? 0).line,
        message: ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
      })),
    })
  }
  return { failures, program }
}

export function snippetId(snippet) {
  return `${snippet.page}#${createHash("sha256").update(snippet.code.trim()).digest("hex").slice(0, 12)}`
}

export const baselinePath = join(docsRoot, "scripts/check-snippets.baseline.json")

export function baselineEntry({ snippet, diagnostics }) {
  const checkout = `${repoRoot.replaceAll("\\", "/")}/`
  const error = diagnostics.map(diagnostic => `TS${diagnostic.code} ${diagnostic.message.replaceAll("\\", "/").replaceAll(checkout, "")}`).sort().join("\n")
  return { id: snippetId(snippet), label: snippet.label ?? null, error }
}

export function compareBaseline(failures, baseline) {
  const known = new Map(baseline.map(entry => [entry.id, entry]))
  const failed = new Set(failures.filter(({ snippet }) => !snippet.fails).map(failure => snippetId(failure.snippet)))
  const fresh = failures.filter((failure) => {
    if (failure.snippet.fails) return true
    const current = baselineEntry(failure)
    const expected = known.get(current.id)
    return !expected || expected.label !== current.label || expected.error !== current.error
  })
  const stale = baseline.filter(entry => !failed.has(entry.id))
  return { fresh, stale }
}

function readBaseline(path = baselinePath) {
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : []
}

export function updateBaseline(failures, path = baselinePath) {
  if (compareBaseline(failures, readBaseline(path)).fresh.length) return false
  const entries = failures.map(baselineEntry)
  writeFileSync(path, `${JSON.stringify(entries, null, 2)}\n`)
  return true
}

export function checkBaseline(failures, baseline) {
  const entries = failures.filter(({ snippet }) => !snippet.fails).map(baselineEntry)
  return { entries, ...compareBaseline(failures, baseline) }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const snippets = collectSnippets()
  const shared = []
  const separate = []
  for (const pageSnippets of Map.groupBy(snippets, snippet => snippet.page).values()) {
    const declarations = await generatedDeclarations(pageSnippets)
    if (declarations.length) separate.push({ declarations, pageSnippets })
    else shared.push(...pageSnippets)
  }
  const defaultEnv = await defaultEnvDeclarations()
  const withEnv = declarations => declarations.some(declaration => declaration.file.endsWith(`/${envTypesFile}`)) ? declarations : [...declarations, ...defaultEnv]
  const sharedCheck = checkSnippets(shared, defaultEnv)
  const failures = [
    ...sharedCheck.failures,
    ...separate.flatMap(({ declarations, pageSnippets }) => checkSnippets(pageSnippets, withEnv(declarations), sharedCheck.program).failures),
  ]
  const { fresh, stale } = checkBaseline(failures, readBaseline())
  if (process.argv.includes("--update-baseline") && updateBaseline(failures)) {
    console.log(`Wrote ${failures.length} known failures to ${relative(repoRoot, baselinePath)}.`)
    process.exit(0)
  }
  for (const { snippet, diagnostics } of fresh) {
    for (const diagnostic of diagnostics) console.error(`${snippet.page}:${diagnostic.line} TS${diagnostic.code} ${diagnostic.message.split("\n")[0]}`)
  }
  for (const entry of stale) console.error(`${entry.id} passes now or changed. Remove it from ${relative(repoRoot, baselinePath)}.`)
  const fragments = snippets.filter(snippet => snippet.fragment).length
  const mistakes = snippets.filter(snippet => snippet.fails).length
  console.log(`${snippets.length - fragments} TypeScript blocks type-checked, ${fragments} marked \`${fragmentMarker}\`, ${mistakes} marked \`${failsMarker}\`, ${failures.length} failed, ${failures.length - fresh.length} of them listed as known failures.`)
  if (fresh.length) console.log(`Fix each block, add \`${fragmentMarker}\` to the fence meta of a block that is an excerpt of a larger file, or \`${failsMarker}=TS<code>\` to a block that shows a type error on purpose.`)
  if (fresh.length || stale.length) process.exitCode = 1
}
