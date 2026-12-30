import { forgeEnv, readForgeEnv } from "@vite-hub/internal/forge"
import { markSourceOrigin } from "@vite-hub/internal/object"
import { github as createGitHubSource, type GitHubSourceOptions as SourcePackageGitHubSourceOptions } from "@vite-hub/source"

import { matchesAny } from "../core/glob.ts"
import { resolveGitHubIgnore } from "./github-ignore.ts"
import { prepareWorkspaceSource } from "./preparation.ts"
import { withWorkspaceRuntimeOptions } from "./runtime-options.ts"
import { resolveWorkspaceEnv } from "../env.ts"
import { readGitHubEnvToken } from "../providers/github/shared.ts"
import type { ExactOptions, WorkspaceSourceRuntimeOptions } from "./runtime-options.ts"
import type { MaybePromise, WorkspaceSource, WorkspaceSourceResolutionContext } from "../core/types.ts"
import { workspaceErrorDiagnostics } from "../error-diagnostics.ts"

type GitHubAuth = NonNullable<SourcePackageGitHubSourceOptions["auth"]>
type GitHubResolvedSourceOptions = Omit<GitHubSourceOptions, "repo"> & Partial<Pick<GitHubSourceOptions, "repo">>

export interface GitHubSourceOptions extends Omit<SourcePackageGitHubSourceOptions, "auth" | "ignore">, WorkspaceSourceRuntimeOptions {
  auth?: GitHubAuth
  /** Adds to the default Source ignores. Set to false to include every matched path. */
  ignore?: false | string | readonly string[]
}

export type GitHubSourceResolver = (
  context: WorkspaceSourceResolutionContext,
) => MaybePromise<GitHubResolvedSourceOptions | false | null | undefined>

export type GitHubSourceInput = GitHubSourceOptions | GitHubSourceResolver

export function github<const TOptions extends GitHubSourceOptions>(options: ExactOptions<TOptions, GitHubSourceOptions>): WorkspaceSource
export function github(resolve: GitHubSourceResolver): WorkspaceSource
export function github(input: GitHubSourceInput): WorkspaceSource {
  if (typeof input === "function") return resolvableGitHubSource(input)

  const options = { ...input }
  const resolvedOptions = {
    ...options,
    ignore: resolveGitHubIgnore(options.ignore),
  }
  const baseSource = createGitHubSource({
    ...resolvedOptions,
    auth: createGitHubAuthResolver(resolvedOptions.auth),
  })
  const sourceByRootAndToken = new Map<string, typeof baseSource>()

  async function getSourceForRoot(rootDir: string) {
    const token = await resolveGitHubAuth(resolvedOptions.auth, rootDir)
    const cacheKey = `${rootDir}\0${token || ""}`
    const cachedSource = sourceByRootAndToken.get(cacheKey)
    if (cachedSource) return cachedSource
    const source = createGitHubSource({
      ...resolvedOptions,
      auth: token,
    })
    sourceByRootAndToken.set(cacheKey, source)
    return source
  }

  const bound = withWorkspaceRuntimeOptions({
    ...baseSource,
    fingerprint: {
      ignore: resolvedOptions.ignore,
      include: resolvedOptions.include,
      ref: resolvedOptions.ref,
      repo: resolvedOptions.repo,
      root: resolvedOptions.root,
    },
    async resolveRevision(ctx) {
      const source = await getSourceForRoot(ctx.rootDir)
      return await source.resolveRevision?.(ctx)
    },
    async prepare(ctx) {
      const source = await getSourceForRoot(ctx.rootDir)
      await prepareWorkspaceSource(source, ctx)
    },
    async checkAccess(ctx) {
      if (!await resolveGitHubAuth(resolvedOptions.auth, ctx.rootDir)) return
      await (await getSourceForRoot(ctx.rootDir)).resolveRevision?.(ctx)
    },
    async getKeys(ctx) {
      const source = await getSourceForRoot(ctx.rootDir)
      return await source.getKeys(ctx)
    },
    async getItem(key, ctx) {
      const source = await getSourceForRoot(ctx.rootDir)
      return await source.getItem(key, ctx)
    },
    async getItems(ctx) {
      const source = await getSourceForRoot(ctx.rootDir)
      return await source.getItems?.(ctx) ?? await Promise.all((await source.getKeys(ctx)).map(key => source.getItem(key, ctx)))
    },
    async getMeta(key, ctx) {
      const source = await getSourceForRoot(ctx.rootDir)
      return await source.getMeta?.(key, ctx)
    },
    subset(include) {
      const { cache, ignore, include: sourceInclude, ref, repo, root } = options
      const subset = github({ auth: options.auth, cache, ignore, include: [...include], ref, repo, root })
      if (!sourceInclude) return subset
      const holds = (key: string) => matchesAny(key, typeof sourceInclude === "string" ? sourceInclude : [...sourceInclude])
      const getKeys = async (ctx: Parameters<WorkspaceSource["getKeys"]>[0]) => (await subset.getKeys(ctx)).filter(holds)
      const filtered: WorkspaceSource = {
        ...subset,
        getKeys,
        async getItems(ctx) {
          return await Promise.all((await getKeys(ctx)).map(key => subset.getItem(key, ctx)))
        },
      }
      return markSourceOrigin(filtered, "github", ref)
    },
  }, resolvedOptions)
  return markSourceOrigin(bound, "github", resolvedOptions.ref)
}

function resolvableGitHubSource(resolve: GitHubSourceResolver): WorkspaceSource {
  return {
    fingerprint: {
      sourceResolution: "github",
    },
    materialize: "lazy",
    async getKeys() {
      return []
    },
    async getItem(key) {
      throw workspaceErrorDiagnostics.WORKSPACE_R0060({ message: `[vitehub] github() resolver did not resolve before reading ${JSON.stringify(key)}.` })
    },
    async getItems() {
      return []
    },
    async resolve(ctx) {
      const options = await resolve(ctx)
      return options ? github(githubResolutionDefaults(options, ctx)) : false
    },
  }
}

function githubResolutionDefaults(options: GitHubResolvedSourceOptions, ctx: WorkspaceSourceResolutionContext): GitHubSourceOptions {
  const source = pullRequestSource(ctx.invocation.context.get("pullRequest"))
  const repo = options.repo || source?.repo
  if (!repo) throw workspaceErrorDiagnostics.WORKSPACE_R0061({ message: "[vitehub] github() resolver requires repo or typed pullRequest source context." })
  return {
    ...options,
    mount: options.mount ?? ctx.source.mountPath,
    ref: options.ref ?? source?.ref,
    repo,
  }
}

function pullRequestSource(value: unknown): { ref?: string, repo?: string } | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return
  const flatRef = (value as { headRef?: unknown }).headRef
  const directSource = (value as { source?: unknown }).source
  if (directSource && typeof directSource === "object" && !Array.isArray(directSource)) {
    const ref = (directSource as { ref?: unknown }).ref
    const repo = (directSource as { repo?: unknown }).repo
    if (typeof repo === "string" && repo) {
      const resolvedRef = typeof ref === "string" && ref ? ref : typeof flatRef === "string" && flatRef ? flatRef : undefined
      return { ...(resolvedRef ? { ref: resolvedRef } : {}), repo }
    }
  }
  const flatRepo = (value as { repository?: unknown }).repository
  if (typeof flatRepo === "string" && flatRepo) {
    return {
      ...(typeof flatRef === "string" && flatRef ? { ref: flatRef } : {}),
      repo: flatRepo,
    }
  }
  const pullRequest = (value as { pullRequest?: unknown }).pullRequest
  if (!pullRequest || typeof pullRequest !== "object" || Array.isArray(pullRequest)) return
  const source = (pullRequest as { source?: unknown }).source
  if (!source || typeof source !== "object" || Array.isArray(source)) return
  const ref = (source as { ref?: unknown }).ref
  const repo = (source as { repo?: unknown }).repo
  return {
    ...(typeof ref === "string" && ref ? { ref } : {}),
    ...(typeof repo === "string" && repo ? { repo } : {}),
  }
}

function createGitHubAuthResolver(auth: GitHubAuth | undefined) {
  if (auth === false) return false
  return async () => {
    return await resolveExplicitGitHubAuth(auth) || readGitHubEnvToken()
  }
}

async function resolveGitHubAuth(auth: GitHubAuth | undefined, rootDir: string): Promise<GitHubAuth | undefined> {
  if (auth === false) return false
  return await resolveExplicitGitHubAuth(auth)
    || readGitHubEnvToken()
    || await resolveGitHubEnvFileToken(rootDir)
    || await resolveGitHubCliToken()
}

async function resolveExplicitGitHubAuth(auth: GitHubAuth | undefined): Promise<string | undefined> {
  if (auth === false) return undefined
  if (typeof auth === "function") return await auth()
  return typeof auth === "string" ? auth : undefined
}

async function resolveGitHubEnvFileToken(rootDir: string): Promise<string | undefined> {
  const env = Object.fromEntries(await Promise.all(forgeEnv.github.token.names.map(async name => [name, await resolveWorkspaceEnv(rootDir, name)] as const)))
  return readForgeEnv(forgeEnv.github.token, env)
}

const githubCliTokenTtlMs = 60_000
const githubCliTokenErrorTtlMs = 10_000
const githubCliTokenCacheLimit = 8

interface CachedGitHubCliToken {
  expiresAt: number
  value: string | undefined
}

const githubCliTokenCache = new Map<string, CachedGitHubCliToken>()
const githubCliTokenInFlight = new Map<string, Promise<string | undefined>>()

export function resetGitHubCliTokenCache(): void {
  githubCliTokenCache.clear()
  githubCliTokenInFlight.clear()
}

function githubCliTokenCacheKey(): string {
  return `${process.env.GH_CONFIG_DIR ?? ""}\0${process.env.PATH ?? ""}`
}

async function resolveGitHubCliToken(): Promise<string | undefined> {
  const key = githubCliTokenCacheKey()
  const now = Date.now()
  const cached = githubCliTokenCache.get(key)
  if (cached && cached.expiresAt > now) return cached.value
  const pending = githubCliTokenInFlight.get(key)
  if (pending) return await pending
  const read = readGitHubCliToken().then((value) => {
    if (githubCliTokenCache.size >= githubCliTokenCacheLimit) {
      const oldest = githubCliTokenCache.keys().next().value
      if (oldest !== undefined) githubCliTokenCache.delete(oldest)
    }
    githubCliTokenCache.set(key, {
      expiresAt: Date.now() + (value ? githubCliTokenTtlMs : githubCliTokenErrorTtlMs),
      value,
    })
    return value
  }).finally(() => {
    if (githubCliTokenInFlight.get(key) === read) githubCliTokenInFlight.delete(key)
  })
  githubCliTokenInFlight.set(key, read)
  return await read
}

async function readGitHubCliToken(): Promise<string | undefined> {
  try {
    const { execFile } = await import("node:child_process")
    return await new Promise<string | undefined>((resolve) => {
      execFile("gh", ["auth", "token", "--hostname", "github.com"], {
        encoding: "utf8",
        timeout: 2_000,
      }, (error, stdout) => {
        if (error) {
          resolve(undefined)
          return
        }
        resolve(stdout.trim() || undefined)
      })
    })
  }
  catch {
    return
  }
}
