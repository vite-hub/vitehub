import { readdirSync, readFileSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join, relative, resolve } from "node:path"

import { ambiguousContentStorage, isNode, isUndefinedExpression, propertyName, selectContentStorage, stringValue, unwrap, type ContentDefinitionParser, type ContentTenantsUsage } from "@vite-hub/internal/build/content-storage"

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
  /** Whether `defineContent({ tenants })` opens tenants only by id, also from each request, or a spread hides it. */
  tenants?: ContentTenantsUsage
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

/** Read the default store options without evaluating the Content Definition. */
export function readCmsStoreUsage(source: string, file: string, projectRoot: string, parseAst: ContentDefinitionParser): CmsStoreUsage | undefined {
  const selection = selectContentStorage(source, file, parseAst)
  file = selection.file
  if (selection.kind === "extends") throw contentExtendsRemovedError()
  if (selection.kind === "ambiguous") throw storeError(file, projectRoot, ambiguousContentStorage)
  if (selection.kind === "conflict") throw storeError(file, projectRoot, "Set either store or workspace, not both.")
  if (selection.kind !== "default") return
  const { store: storeNode, authorize, tenants } = selection
  const access = { ...authorize ? { authorize } : {}, ...tenants ? { tenants } : {} }
  if (storeNode === undefined) return { file, options: {}, ...access }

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
    if (isUndefinedExpression(valueNode)) {
      Reflect.deleteProperty(options, key)
      continue
    }
    const value = stringValue(valueNode)
    if (value === undefined) {
      throw storeError(file, projectRoot, `store option ${JSON.stringify(key)} must be a string literal, because the build reads it without running the file.`)
    }
    const problem = contentStoreOptionProblem(key, value)
    if (problem) throw storeError(file, projectRoot, `store option ${JSON.stringify(key)} ${problem}`)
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
export async function readCmsStoreUsageFile(file: string, projectRoot: string, parseAst: ContentDefinitionParser): Promise<CmsStoreUsage | undefined> {
  return readCmsStoreUsage(await readFile(file, "utf8"), resolve(file), projectRoot, parseAst)
}

const contentFilePattern = /^content\.[cm]?[jt]s$/

/**
 * Whether `server/content.ts` selects the default store, read synchronously so `vitehub()` can enable Workspace,
 * Database, and Blob while Vite filters plugins. Returns false when the file is missing or ambiguous; the Source and
 * Content plugins report those cases.
 */
export function usesCmsStoreSync(input: { projectRoot: string, serverDirs?: readonly string[] }, parseAst: ContentDefinitionParser): boolean {
  return cmsStoreSync(input, parseAst) !== undefined
}

/** The selected default store, without executing the Content Definition. */
export function cmsStoreSync(input: { projectRoot: string, serverDirs?: readonly string[] }, parseAst: ContentDefinitionParser): "blob-database" | "github" | undefined {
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
  /** Exports `workspaceHistorySchema` for Postgres. */
  blobDatabasePostgres?: string
  /** Exports `contentSessionsSchema`, the presence and edit lease table that the store adds to its Database. */
  contentDatabase?: string
  /** Exports `contentSessionsSchema` for Postgres. */
  contentDatabasePostgres?: string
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
