import { existsSync, readdirSync, readFileSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join, relative, resolve } from "node:path"

import { renderDatabaseLookup } from "./database-lookup.injected.ts"
import { cmsErrorDiagnostics } from "./error-diagnostics.ts"
import { contentExtendsRemovedError, contentStoreDefaultWorkspace, contentStoreGitHubDefaults, contentStoreOptionKeys, contentStoreOptionProblem, contentStoreOptionsProblem, contentStoreTypeOf } from "@vite-hub/content/store"

import type { ContentStoreOptions } from "@vite-hub/content/store"

/** How `server/content.ts` selects the default store, read from its source without running it. */
export interface CmsStoreUsage {
  /** The Content Definition file. */
  file: string
  /** Options from `store: { ... }`. Empty without `store`. */
  options: ContentStoreOptions
  /** Whether `defineContent()` passes its own `authorize`, or a spread makes its presence unknown. */
  authorize?: true | "unknown"
}

/** The GitHub store, with defaults filled in. */
export interface CmsGitHubPlan {
  /** `owner/name`. Without it the store reads `VITEHUB_WORKSPACE_GITHUB_REPOSITORY` when it is first used. */
  repo?: string
  /** The published branch. */
  branch: string
  /** The branch that holds drafts. */
  draftBranch: string
  /** The folder in the repository, or `""` for the repository root. */
  root: string
  publish: "commit" | "pr"
}

/** The resources that the default store borrows, resolved for one app. */
export interface CmsStorePlan extends CmsStoreUsage {
  /** Where documents live: the Blob + Database store, or a GitHub repository. */
  store: "blob-database" | "github"
  /** The Blob store. Undefined for the GitHub store, which keeps files in Git. */
  blob?: string
  /** Set for the GitHub store. */
  github?: CmsGitHubPlan
  database: string
  /**
   * How the Database was chosen: the default-or-only rule, the `database` option, or `implicit` when the app has no
   * Database Definition and uses the implicit `default` Database of `@vite-hub/database`.
   */
  databaseReason: "default" | "implicit" | "only" | "option"
  workspace: string
}

interface AstNode {
  type: string
  [key: string]: unknown
}

type ParseAst = (source: string, options: { lang: "ts" | "tsx" | "js" | "jsx" }) => unknown

function isNode(value: unknown): value is AstNode {
  return value !== null && Object(value) === value && String(Reflect.get(Object(value), "type")) === Reflect.get(Object(value), "type")
}

function unwrap(node: unknown): unknown {
  let current = node
  while (isNode(current) && ["ParenthesizedExpression", "TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression", "TSTypeAssertion"].includes(current.type)) {
    current = current.expression
  }
  return current
}

function propertyName(node: AstNode): string | undefined {
  if (node.type !== "Property" || node.computed === true) return
  const key = node.key
  if (!isNode(key)) return
  if (key.type === "Identifier") return String(key.name)
  if (key.type === "Literal" && String(key.value) === key.value) return key.value
}

function stringValue(node: unknown): string | undefined {
  const value = unwrap(node)
  if (!isNode(value)) return
  if (value.type === "Literal" && String(value.value) === value.value) return value.value
  if (value.type === "TemplateLiteral" && Array.isArray(value.expressions) && !value.expressions.length && Array.isArray(value.quasis) && value.quasis.length === 1) {
    const quasi = value.quasis[0]
    const cooked: unknown = isNode(quasi) ? Reflect.get(Object(quasi.value), "cooked") : undefined
    if (String(cooked) === cooked) return cooked
  }
}

function displayPath(file: string, projectRoot: string): string {
  return JSON.stringify(relative(projectRoot, file).replaceAll("\\", "/"))
}

function storeError(file: string, projectRoot: string, message: string): Error {
  return cmsErrorDiagnostics.CONTENT_B0001({ message: `[vitehub] ${displayPath(file, projectRoot)}: ${message}` })
}

/** The app lacks something the default store needs. */
export function cmsRequirementError(file: string, projectRoot: string, message: string): Error {
  return cmsErrorDiagnostics.CONTENT_B0002({ message: `[vitehub] ${displayPath(file, projectRoot)} stores its collections in the default store: ${message}` })
}

/**
 * Read whether `server/content.ts` selects the default store. The build cannot run the Definition, so the store is
 * selected when the exported `defineContent()` call has a `collections` key and no `workspace` key, and its options are
 * the literals of `store: { ... }`. Returns undefined when it does not select the store. Throws
 * `CONTENT_EXTENDS_REMOVED` when the call has an `extends` key.
 */
export function readCmsStoreUsage(source: string, file: string, projectRoot: string, parseAst: ParseAst): CmsStoreUsage | undefined {
  return readCmsStoreUsageInternal(source, file, projectRoot, parseAst, new Set(), "default")
}

function readCmsStoreUsageInternal(source: string, file: string, projectRoot: string, parseAst: ParseAst, seen: Set<string>, exportName: string): CmsStoreUsage | undefined {
  const resolvedFile = resolve(file)
  if (seen.has(resolvedFile)) return
  seen.add(resolvedFile)
  const lang = /\.[cm]?tsx$/.test(file) ? "tsx" : /\.[cm]?jsx$/.test(file) ? "jsx" : /\.[cm]?ts$/.test(file) ? "ts" : "js"
  const program = parseAst(source, { lang })
  if (!isNode(program)) return
  for (const statement of Array.isArray(program.body) ? program.body : []) {
    if (!isNode(statement) || statement.type !== "ExportNamedDeclaration" || !isNode(statement.source)) continue
    let targetExport: string | undefined
    for (const specifier of Array.isArray(statement.specifiers) ? statement.specifiers : []) {
      if (!isNode(specifier) || specifier.type !== "ExportSpecifier" || !isNode(specifier.exported) || !isNode(specifier.local)) continue
      const name = specifier.exported.type === "Identifier" ? specifier.exported.name : specifier.exported.value
      if (name === exportName) targetExport = String(specifier.local.type === "Identifier" ? specifier.local.name : specifier.local.value)
    }
    const specifier = statement.source.value
    if (!targetExport || typeof specifier !== "string" || !specifier.startsWith(".")) continue
    const base = resolve(file, "..", specifier)
    const candidates = [base, ...[".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs"].map(ext => `${base}${ext}`), ...["index.ts", "index.tsx", "index.js", "index.jsx", "index.mts", "index.cts", "index.mjs", "index.cjs"].map(name => join(base, name))]
    const target = candidates.find(candidate => existsSync(candidate))
    if (target) {
      const usage = readCmsStoreUsageInternal(readFileSync(target, "utf8"), target, projectRoot, parseAst, seen, targetExport)
      if (usage) return usage
    }
  }
  for (const statement of Array.isArray(program.body) ? program.body : []) {
    if (exportName === "default") break
    if (!isNode(statement) || statement.type !== "ExportAllDeclaration" || !isNode(statement.source)) continue
    const specifier = statement.source.value
    if (typeof specifier !== "string" || !specifier.startsWith(".")) continue
    const base = resolve(file, "..", specifier)
    const candidates = [base, ...[".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs"].map(ext => `${base}${ext}`), ...["index.ts", "index.tsx", "index.js", "index.jsx", "index.mts", "index.cts", "index.mjs", "index.cjs"].map(name => join(base, name))]
    const target = candidates.find(candidate => existsSync(candidate))
    if (target) {
      const usage = readCmsStoreUsageInternal(readFileSync(target, "utf8"), target, projectRoot, parseAst, seen, exportName)
      if (usage) return usage
    }
  }
  if (!source.includes("defineContent")) return

  const defineContentBindings = new Set<string>()
  for (const statement of Array.isArray(program.body) ? program.body : []) {
    if (!isNode(statement) || statement.type !== "ImportDeclaration" || statement.importKind === "type") continue
    const from = isNode(statement.source) ? statement.source.value : undefined
    if (from !== "vite-hub/content" && from !== "@vite-hub/content") continue
    for (const specifier of Array.isArray(statement.specifiers) ? statement.specifiers : []) {
      if (!isNode(specifier) || specifier.type !== "ImportSpecifier" || !isNode(specifier.local) || !isNode(specifier.imported)) continue
      const imported = specifier.imported.type === "Identifier" ? specifier.imported.name : specifier.imported.value
      if (imported === "defineContent") defineContentBindings.add(String(specifier.local.name))
    }
  }

  const exportedContentBindings = new Set<string>()
  for (const statement of Array.isArray(program.body) ? program.body : []) {
    if (!isNode(statement)) continue
    if (statement.type === "ExportDefaultDeclaration") {
      const value = unwrap(statement.declaration)
      if (exportName === "default" && isNode(value) && value.type === "Identifier") exportedContentBindings.add(String(value.name))
      continue
    }
    if (statement.type !== "ExportNamedDeclaration" || isNode(statement.source)) continue
    const declaration = statement.declaration
    if (isNode(declaration) && declaration.type === "VariableDeclaration") {
      for (const declarator of Array.isArray(declaration.declarations) ? declaration.declarations : []) {
        if (isNode(declarator) && isNode(declarator.id) && declarator.id.type === "Identifier" && declarator.id.name === exportName) {
          exportedContentBindings.add(String(declarator.id.name))
        }
      }
    }
    for (const specifier of Array.isArray(statement.specifiers) ? statement.specifiers : []) {
      if (!isNode(specifier) || specifier.type !== "ExportSpecifier" || !isNode(specifier.local) || !isNode(specifier.exported)) continue
      const exported = specifier.exported.type === "Identifier" ? specifier.exported.name : specifier.exported.value
      if (exported === exportName) exportedContentBindings.add(String(specifier.local.name))
    }
  }
  let contentOptions: AstNode | undefined
  for (const statement of Array.isArray(program.body) ? program.body : []) {
    if (!isNode(statement)) continue
    if (statement.type === "ExportDefaultDeclaration") {
      const init = unwrap(statement.declaration)
      if (exportName === "default" && isNode(init) && init.type === "CallExpression" && isNode(init.callee) && init.callee.type === "Identifier" && defineContentBindings.has(String(init.callee.name))) {
        const argument = unwrap(Array.isArray(init.arguments) ? init.arguments[0] : undefined)
        if (isNode(argument) && argument.type === "ObjectExpression") contentOptions = argument
      }
      continue
    }
    const declaration = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement
    if (!isNode(declaration) || declaration.type !== "VariableDeclaration") continue
    for (const declarator of Array.isArray(declaration.declarations) ? declaration.declarations : []) {
      if (!isNode(declarator) || !isNode(declarator.id) || declarator.id.type !== "Identifier" || !exportedContentBindings.has(String(declarator.id.name))) continue
      const init = unwrap(declarator.init)
      if (!isNode(init) || init.type !== "CallExpression" || !isNode(init.callee) || init.callee.type !== "Identifier" || !defineContentBindings.has(String(init.callee.name))) continue
      const argument = unwrap(Array.isArray(init.arguments) ? init.arguments[0] : undefined)
      if (isNode(argument) && argument.type === "ObjectExpression") contentOptions = argument
    }
  }

  if (!contentOptions) return
  const properties = Array.isArray(contentOptions.properties) ? contentOptions.properties : []
  const keys = properties.flatMap(property => isNode(property) && property.type === "Property" ? [propertyName(property)] : [])
  if (keys.includes("extends")) throw contentExtendsRemovedError()
  if (!keys.includes("collections") || keys.includes("workspace")) return

  let ownPolicy: CmsStoreUsage["authorize"]
  let storeNode: unknown
  for (const property of properties) {
    if (!isNode(property)) continue
    if (property.type === "SpreadElement") {
      ownPolicy = "unknown"
      continue
    }
    const name = propertyName(property)
    if (name === "store") storeNode = unwrap(property.value)
    if (name !== "authorize") continue
    const value = unwrap(property.value)
    const absent = isNode(value) && ((value.type === "Identifier" && value.name === "undefined") || (value.type === "UnaryExpression" && value.operator === "void"))
    ownPolicy = absent ? undefined : true
  }
  const access = ownPolicy ? { authorize: ownPolicy } : {}
  if (storeNode === undefined || (isNode(storeNode) && storeNode.type === "Identifier" && storeNode.name === "undefined")) return { file, options: {}, ...access }

  const usage = `Pass it as defineContent({ store: { ${contentStoreOptionKeys.join(", ")} } }) with literal values.`
  if (!isNode(storeNode) || storeNode.type !== "ObjectExpression") {
    throw storeError(file, projectRoot, `store must be an object literal. ${usage}`)
  }
  const options: ContentStoreOptions = {}
  for (const property of Array.isArray(storeNode.properties) ? storeNode.properties : []) {
    const key = isNode(property) ? propertyName(property) : undefined
    if (!isNode(property) || key === undefined || property.kind !== "init" || property.method === true) {
      throw storeError(file, projectRoot, "store options must be plain properties with literal values, because the build reads them without running the file.")
    }
    if (!contentStoreOptionKeys.includes(key)) {
      throw storeError(file, projectRoot, `unknown store option ${JSON.stringify(key)}. Use ${contentStoreOptionKeys.join(", ")}.`)
    }
    const valueNode = unwrap(property.value)
    if (isNode(valueNode) && valueNode.type === "Identifier" && valueNode.name === "undefined") continue
    const value = stringValue(valueNode)
    if (value === undefined) {
      throw storeError(file, projectRoot, `store option ${JSON.stringify(key)} must be a string literal, because the build reads it without running the file.`)
    }
    const problem = contentStoreOptionProblem(key, value)
    if (problem) throw storeError(file, projectRoot, `store option ${JSON.stringify(key)} ${problem}`)
    // SAFETY: key is one of the option names and value is a valid literal for it, both checked above.
    Reflect.set(options, key, value)
  }
  const problem = contentStoreOptionsProblem(options)
  if (problem) throw storeError(file, projectRoot, `store ${problem}`)
  return { file, options, ...access }
}

/** Database names and how to pick one, from `@vite-hub/database/config`. */
export interface CmsDatabaseChoices {
  names: readonly string[]
  resolveDefault(names: readonly string[]): { status: "resolved", name: string, reason: "default" | "only" } | { status: "ambiguous", names: string[] } | { status: "none" }
}

/** Pick the Database, Blob store, and Workspace name that the default store uses. Fails with the option to set. */
export function resolveCmsStorePlan(usage: CmsStoreUsage, databases: CmsDatabaseChoices, projectRoot: string): CmsStorePlan {
  const store = contentStoreTypeOf(usage.options)
  const stored = store === "github"
    ? { store, github: githubPlan(usage.options) } satisfies Pick<CmsStorePlan, "github" | "store">
    : { store, blob: usage.options.blob ?? "default" } satisfies Pick<CmsStorePlan, "blob" | "store">
  const workspace = usage.options.workspace ?? contentStoreDefaultWorkspace
  const choices = databases.names.length ? [...databases.names].sort().map(name => JSON.stringify(name)).join(", ") : "none"
  if (usage.options.database !== undefined) {
    if (!databases.names.includes(usage.options.database)) {
      throw cmsRequirementError(usage.file, projectRoot, `option database is ${JSON.stringify(usage.options.database)}, but no Database Definition has that name. Database Definitions: ${choices}.`)
    }
    return { ...usage, ...stored, database: usage.options.database, databaseReason: "option", workspace }
  }
  const resolution = databases.resolveDefault(databases.names)
  if (resolution.status === "none") return { ...usage, ...stored, database: "default", databaseReason: "implicit", workspace }
  if (resolution.status === "ambiguous") {
    throw cmsRequirementError(usage.file, projectRoot, `it needs one Database, but the app has several and none is named "default": ${choices}. Choose one with store: { database: ${JSON.stringify(resolution.names[0])} }.`)
  }
  return { ...usage, ...stored, database: resolution.name, databaseReason: resolution.reason, workspace }
}

function githubPlan(options: ContentStoreOptions): CmsGitHubPlan {
  return {
    ...(options.repo === undefined ? {} : { repo: options.repo }),
    branch: options.branch ?? contentStoreGitHubDefaults.branch,
    draftBranch: options.draftBranch ?? contentStoreGitHubDefaults.draftBranch,
    root: options.root ?? contentStoreGitHubDefaults.root,
    publish: options.publish ?? contentStoreGitHubDefaults.publish,
  }
}

/** Read the Definition file and its store usage. */
export async function readCmsStoreUsageFile(file: string, projectRoot: string, parseAst: ParseAst): Promise<CmsStoreUsage | undefined> {
  return readCmsStoreUsage(await readFile(file, "utf8"), resolve(file), projectRoot, parseAst)
}

const contentFilePattern = /^content\.[cm]?[jt]s$/

/**
 * Whether `server/content.ts` selects the default store, read synchronously so `vitehub()` can enable Workspace,
 * Database, and Blob while Vite filters plugins. Returns false when the file is missing or ambiguous; the Source and
 * Content plugins report those cases.
 */
export function usesCmsStoreSync(input: { projectRoot: string, serverDirs?: readonly string[] }, parseAst: ParseAst): boolean {
  return cmsStoreSync(input, parseAst) !== undefined
}

/** The selected default store, without executing the Content Definition. */
export function cmsStoreSync(input: { projectRoot: string, serverDirs?: readonly string[] }, parseAst: ParseAst): "blob-database" | "github" | undefined {
  const root = resolve(input.projectRoot)
  const serverDirs = input.serverDirs?.map(directory => resolve(root, directory)) ?? [resolve(root, "server")]
  const files = serverDirs.flatMap((directory) => {
    try {
      return readdirSync(directory, { withFileTypes: true })
        .filter(entry => entry.isFile() && contentFilePattern.test(entry.name))
        .map(entry => join(directory, entry.name))
    }
    catch {
      return []
    }
  })
  if (files.length !== 1) return undefined
  const file = files[0]!
  const source = readFileSync(file, "utf8")
  if (lastStoreCheck?.file !== file || lastStoreCheck.source !== source) {
    const usage = readCmsStoreUsage(source, file, root, parseAst)
    lastStoreCheck = { file, source, store: usage ? contentStoreTypeOf(usage.options) : undefined }
  }
  return lastStoreCheck.store
}

let lastStoreCheck: { file: string, source: string, store: "blob-database" | "github" | undefined } | undefined

/** Import paths that the generated Workspace module uses. */
export interface CmsWorkspaceImports {
  /** Exports `createBlobDatabaseWorkspaceStore` and `workspaceHistorySchema`. */
  blobDatabase: string
  /** Exports `contentSessionsSchema`, the presence and edit lease table that the store adds to its Database. */
  contentDatabase?: string
  /** Exports `databases`, the runtime Database registry. */
  database: string
  /** Exports `defineWorkspace`. */
  workspace: string
}

/** Export of the generated module that holds the Workspace Definition. */
export const cmsWorkspaceExport = "contentWorkspace"

/**
 * The generated Workspace Definition module. It creates a lazy store when it loads, so the build can load it to bundle
 * Workspace assets. The Blob + Database Store looks up its Blob store and Database by name on first use, so durability
 * can read both. The GitHub store reads its token on first use.
 */
export function renderCmsWorkspaceModule(plan: CmsStorePlan, imports: CmsWorkspaceImports): string {
  if (plan.store === "github" && plan.github) return renderGitHubWorkspaceModule(plan, plan.github, imports)
  return [
    "// Generated by @vite-hub/cms for the store of server/content.ts. Do not edit.",
    `import { defineWorkspace } from ${JSON.stringify(imports.workspace)}`,
    `import { createBlobDatabaseWorkspaceStore } from ${JSON.stringify(imports.blobDatabase)}`,
    "",
    `export const ${cmsWorkspaceExport} = defineWorkspace({`,
    "  store: createBlobDatabaseWorkspaceStore({",
    `    blob: ${JSON.stringify(plan.blob ?? "default")},`,
    `    database: ${JSON.stringify(plan.database)},`,
    `    workspace: ${JSON.stringify(plan.workspace)},`,
    "  }),",
    "})",
    "",
  ].join("\n")
}

function renderGitHubWorkspaceModule(plan: CmsStorePlan, github: CmsGitHubPlan, imports: CmsWorkspaceImports): string {
  return [
    "// Generated by @vite-hub/cms for the store of server/content.ts. Do not edit.",
    `import { useDatabase } from ${JSON.stringify(imports.database)}`,
    `import { defineWorkspace } from ${JSON.stringify(imports.workspace)}`,
    "",
    "// The Database holds editor sessions only. Documents and their history live in the repository.",
    ...renderDatabaseLookup(plan.database),
    "",
    `export const ${cmsWorkspaceExport} = defineWorkspace({`,
    "  store: {",
    '    driver: "github",',
    ...(github.repo ? [`    repo: ${JSON.stringify(github.repo)},`] : []),
    `    branch: ${JSON.stringify(github.branch)},`,
    `    root: ${JSON.stringify(github.root)},`,
    `    refs: { published: ${JSON.stringify(github.branch)}, draft: ${JSON.stringify(github.draftBranch)} },`,
    "    database,",
    "  },",
    '  rules: { "**": { write: false } },',
    "})",
    "",
  ].join("\n")
}
