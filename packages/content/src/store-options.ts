/*
 * The `store` option of `defineContent()`: the rules that the Vite build and the runtime both use.
 *
 * The build reads `store` from `server/content.ts` without running the file, so it is a plain object of literals.
 * This module owns the option names, the value rules, the defaults, and the runtime defaults that follow from a
 * store. `@vite-hub/cms` reads the same rules to generate the Workspace. It does not load the Content runtime, and
 * the rules do not read the environment: the same config selects the same store on every machine.
 */
import { contentErrorDiagnostics } from "./error-diagnostics.ts"

/** The store of `defineContent({ collections })`. Use literal values, so the build can read them. */
export interface ContentStoreOptions {
  /**
   * Database that receives the Workspace history tables, and with the GitHub store only the editor sessions table.
   * Defaults to the Database named `default`, or the only one. Without a Database Definition, the tables go to the
   * implicit `default` Database.
   */
  database?: string
  /** Blob store that holds file contents. Defaults to `default`. Not for the GitHub store. */
  blob?: string
  /** Name of the Workspace that the build adds. Defaults to `content`. */
  workspace?: string
  /** Where documents live. `repo` selects `"github"`, which keeps them in a repository; otherwise `"blob-database"`. */
  type?: "blob-database" | "github"
  /**
   * The repository, as `owner/name`. Setting it selects the GitHub store. A GitHub store without it (`type: "github"`)
   * reads `VITEHUB_WORKSPACE_GITHUB_REPOSITORY` when first used.
   */
  repo?: string
  /** GitHub store: the published branch. Defaults to `main`. */
  branch?: string
  /** GitHub store: the branch that holds drafts. Defaults to `vitehub/content`. It is created at the first save. */
  draftBranch?: string
  /**
   * GitHub store: the folder of the repository that holds the collections' paths. Defaults to `""`, the repository
   * root, where a collection path such as `content/posts/**\/*.md` starts at the root.
   */
  root?: string
  /** GitHub store: how a publish reaches `branch`. `"commit"` (default) commits to it. `"pr"` opens a pull request from a `vitehub/publish/*` branch, which only Console access or a signed link previews. */
  publish?: "commit" | "pr"
}

/** Options that name a resource of the Blob + Database store. */
export const contentStoreNameOptions = ["blob", "database", "workspace"] as const

/** Options that only the GitHub store reads. */
export const contentStoreGitHubOptions = ["repo", "branch", "draftBranch", "root", "publish"] as const

/** Every option of `store`. */
export const contentStoreOptionKeys: readonly string[] = [...contentStoreNameOptions, "type", ...contentStoreGitHubOptions]

export const contentStoreTypes = ["blob-database", "github"] as const
export const contentStorePublishModes = ["commit", "pr"] as const

/** The Workspace name when `store` sets none. */
export const contentStoreDefaultWorkspace = "content"

const namePattern = /^[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)*$/i
const repoPattern = /^[A-Za-z0-9-]+\/(?!\.{1,2}$)[A-Za-z0-9_.-]+$/
const branchPattern = /^[\w-]+(?:[./][\w-]+)*$/
const rootPattern = /^[\w.-]+(?:\/[\w.-]+)*$/

/** What the GitHub store uses when an option is left out. */
export const contentStoreGitHubDefaults = { branch: "main", draftBranch: "vitehub/content", publish: "commit", root: "" } as const

/**
 * Why `value` is not valid for the `store` option `key`, worded to complete `option "key" ...`, or undefined when it is
 * valid. The build and the runtime check the same rules.
 */
export function contentStoreOptionProblem(key: string, value: unknown): string | undefined {
  if (value === undefined) return
  const text = String(value) === value ? value : undefined
  if (contentStoreNameOptions.some(name => name === key)) {
    return text !== undefined && namePattern.test(text) ? undefined : "must be a name of letters, numbers, dots, underscores, dashes, and slashes."
  }
  if (key === "type") {
    return text !== undefined && contentStoreTypes.some(type => type === text) ? undefined : `must be "blob-database" or "github".`
  }
  if (key === "repo") {
    return text !== undefined && repoPattern.test(text) ? undefined : "must be a repository in owner/name format."
  }
  if (key === "branch" || key === "draftBranch") {
    return text !== undefined && text.length <= 128 && branchPattern.test(text) ? undefined : "must be a branch name of letters, numbers, underscores, and dashes, separated by single dots or slashes."
  }
  if (key === "root") {
    return text !== undefined && (text === "" || (rootPattern.test(text) && !text.split("/").some(part => part === "." || part === ".."))) ? undefined : "must be a folder inside the repository, such as \"content\", or \"\" for the repository root."
  }
  if (key === "publish") {
    return text !== undefined && contentStorePublishModes.some(mode => mode === text) ? undefined : `must be "commit" or "pr".`
  }
  return "is not a store option."
}

/**
 * The store that the options select. `repo` selects the GitHub store, so `type: "github"` is needed only for a GitHub
 * store without `repo`.
 */
export function contentStoreTypeOf(options: ContentStoreOptions): typeof contentStoreTypes[number] {
  const type: unknown = Reflect.get(options, "type")
  if (type === "github" || type === "blob-database") return type
  return Reflect.get(options, "repo") === undefined ? "blob-database" : "github"
}

/** A problem with the combination of options, or undefined. Pass only the options that the app set. */
export function contentStoreOptionsProblem(options: ContentStoreOptions): string | undefined {
  const get = (key: string): unknown => Reflect.get(options, key)
  if (contentStoreTypeOf(options) !== "github") {
    const used = contentStoreGitHubOptions.filter(key => get(key) !== undefined)
    if (!used.length) return
    const fix = get("type") === "blob-database" ? `Remove type: "blob-database" to keep content in Git, or remove ${used.length === 1 ? "it" : "them"}.` : `Set repo: "owner/name" to keep content in Git, or remove ${used.length === 1 ? "it" : "them"}.`
    return `option${used.length === 1 ? "" : "s"} ${used.map(key => JSON.stringify(key)).join(", ")} only ${used.length === 1 ? "applies" : "apply"} to the GitHub store. ${fix}`
  }
  if (get("blob") !== undefined) return `option "blob" does not apply to the GitHub store, which keeps files in Git and needs no Blob store.`
  const branch = get("branch") ?? contentStoreGitHubDefaults.branch
  const draft = get("draftBranch") ?? contentStoreGitHubDefaults.draftBranch
  if (branch === draft) return `option "draftBranch" must differ from "branch". Both are ${JSON.stringify(branch)}.`
}

/** The Workspace and the Content settings that a store implies. */
export interface ContentStoreDefaults {
  workspace: string
  publish?: "pr"
  /** Branches of `github()` Sources that `content.sources.allow()` never makes public: the CMS draft branch. */
  privateBranches: readonly string[]
}

/** Check `store` against every rule and return what it implies for `defineContent()`. Throws `CONTENT_STORE_OPTION_INVALID`. */
export function contentStoreDefaults(store: ContentStoreOptions | undefined): ContentStoreDefaults {
  const options: ContentStoreOptions = store ?? {}
  if (Object(options) !== options || Array.isArray(options)) {
    throw contentErrorDiagnostics.CONTENT_STORE_OPTION_INVALID({ problem: "must be an object, such as { repo: \"owner/name\" }." })
  }
  for (const key of Object.keys(options)) {
    const problem = contentStoreOptionProblem(key, Reflect.get(options, key))
    if (problem) throw contentErrorDiagnostics.CONTENT_STORE_OPTION_INVALID({ problem: `option ${JSON.stringify(key)} ${problem}` })
  }
  const problem = contentStoreOptionsProblem(options)
  if (problem) throw contentErrorDiagnostics.CONTENT_STORE_OPTION_INVALID({ problem })
  const github = contentStoreTypeOf(options) === "github"
  return {
    workspace: store?.workspace ?? contentStoreDefaultWorkspace,
    ...(github && store?.publish === "pr" ? { publish: "pr" as const } : {}),
    privateBranches: github ? [store?.draftBranch ?? contentStoreGitHubDefaults.draftBranch] : [],
  }
}

/** The error for an app that still passes `extends`. */
export function contentExtendsRemovedError(): Error {
  return contentErrorDiagnostics.CONTENT_EXTENDS_REMOVED()
}
