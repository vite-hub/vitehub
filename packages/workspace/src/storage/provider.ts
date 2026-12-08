import { defu } from "defu"
import { resolve } from "node:path"

import { forgeEnv, readForgeEnv } from "@vite-hub/internal/forge"
import { readEnv, trimmed } from "@vite-hub/internal/env"

import { blobDatabaseStoreCapabilities, cloudflareStoreCapabilities, githubStoreCapabilities, localStoreCapabilities, memoryStoreCapabilities, pendingStoreCapabilities, vercelStoreCapabilities, workspaceStoreCapabilities } from "../core/capabilities.ts"
import { workspaceError } from "../core/errors.ts"
import { assertNoGitHubRepositoryKey } from "../providers/github/shared.ts"
import { createGitHubWorkspaceStore } from "../providers/github/store.ts"
import { getWorkspaceRuntimeConfig } from "../runtime/config.ts"
import { getWorkspaceHostedStoreLoader } from "../runtime/hosted-store-loader.ts"
import { createLocalWorkspaceStore } from "./local.ts"
import { createMemoryWorkspaceStore } from "./memory.ts"
import { ownedBlobPrefix } from "./owned-blob-prefix.ts"

import type {
  CloudflareArtifactsWorkspaceStoreOptions,
  DatabaseWorkspaceStoreOptions,
  GitHubWorkspaceOption,
  GitHubWorkspaceStoreOptions,
  VercelBlobWorkspaceStoreOptions,
  ResolvedWorkspaceModuleOptions,
  WorkspaceCapabilities,
  WorkspaceDefinition,
  WorkspaceStore,
  WorkspaceStoreOptions,
} from "../core/types.ts"
import { workspaceErrorDiagnostics } from "../error-diagnostics.ts"

export interface WorkspaceResolutionInput {
  dev?: boolean
  env?: Record<string, string | undefined>
  hosting?: string
  rootDir?: string
  runtime?: boolean
}

export const MASKED_WORKSPACE_RUNTIME_VALUE = "********"
export type ResolvedWorkspaceStoreOptions = Exclude<WorkspaceStoreOptions, WorkspaceStore>

function workspaceRepoName(name: string | undefined) {
  return name ? name.replace(/[^a-zA-Z0-9_.-]/g, "-") : undefined
}

export function isWorkspaceStore(value: WorkspaceStoreOptions | undefined): value is WorkspaceStore {
  if (!value) return false
  if (Object.hasOwn(value, "readFile")) {
    return "readFile" in value && typeof value.readFile === "function"
  }
  let prototype = Object.getPrototypeOf(value)
  while (prototype && prototype !== Object.prototype) {
    if (Object.hasOwn(prototype, "readFile")) {
      return Object.hasOwn(prototype, "constructor")
        && prototype.constructor !== Object
        && "readFile" in value && typeof value.readFile === "function"
    }
    prototype = Object.getPrototypeOf(prototype)
  }
  return false
}

function gitHubWorkspaceOption(value: GitHubWorkspaceOption | undefined): GitHubWorkspaceOption | undefined {
  return typeof value === "function" ? value : trimmed(value)
}

export function resolveCloudflareArtifactsStore(
  config: Partial<CloudflareArtifactsWorkspaceStoreOptions> = {},
  env: Record<string, string | undefined> = process.env,
): CloudflareArtifactsWorkspaceStoreOptions {
  const repoPrefix = trimmed(config.repoPrefix)
    ?? readEnv(env, "WORKSPACE_ARTIFACTS_REPO_PREFIX", "VITEHUB_WORKSPACE_ARTIFACTS_REPO_PREFIX")
    ?? "vitehub-workspace-"
  const repo = trimmed(config.repo)
    ?? workspaceRepoName(readEnv(env, "WORKSPACE_ARTIFACTS_REPO", "VITEHUB_WORKSPACE_ARTIFACTS_REPO"))

  return defu(
    {
      binding: trimmed(config.binding) ?? readEnv(env, "WORKSPACE_ARTIFACTS_BINDING", "VITEHUB_WORKSPACE_ARTIFACTS_BINDING"),
      branch: trimmed(config.branch) ?? readEnv(env, "WORKSPACE_ARTIFACTS_BRANCH", "VITEHUB_WORKSPACE_ARTIFACTS_BRANCH"),
      namespace: trimmed(config.namespace) ?? readEnv(env, "WORKSPACE_ARTIFACTS_NAMESPACE", "VITEHUB_WORKSPACE_ARTIFACTS_NAMESPACE"),
      repo,
      repoPrefix,
    },
    {
      binding: "WORKSPACE_ARTIFACTS",
      namespace: "vitehub",
      driver: "cloudflare" as const,
    },
  )
}

export function resolveVercelBlobWorkspaceStore(
  config: Partial<VercelBlobWorkspaceStoreOptions> = {},
  env: Record<string, string | undefined> = process.env,
): VercelBlobWorkspaceStoreOptions {
  const prefix = config.prefix ?? readEnv(env, "WORKSPACE_BLOB_PREFIX", "VITEHUB_WORKSPACE_BLOB_PREFIX")
  ownedBlobPrefix("workspaces", prefix, "Workspace")
  return {
    access: config.access ?? "private",
    ...(prefix === undefined ? {} : { prefix }),
    driver: "vercel",
    token: MASKED_WORKSPACE_RUNTIME_VALUE,
  }
}

export function resolveGitHubWorkspaceStore(
  config: Partial<GitHubWorkspaceStoreOptions> = {},
  env: Record<string, string | undefined> = process.env,
  input: Pick<WorkspaceResolutionInput, "runtime"> = {},
): GitHubWorkspaceStoreOptions {
  assertNoGitHubRepositoryKey(config)
  const branch = gitHubWorkspaceOption(config.branch)
    ?? readEnv(env, "VITEHUB_WORKSPACE_GITHUB_BRANCH")
  const root = config.root === "" ? "" : gitHubWorkspaceOption(config.root)
    ?? readEnv(env, "VITEHUB_WORKSPACE_GITHUB_ROOT")
  return {
    branch: branch ?? (input.runtime ? undefined : "main"),
    ...(config.database === undefined ? {} : { database: config.database }),
    driver: "github",
    ...(config.refs ? { refs: { ...config.refs } } : {}),
    repo: gitHubWorkspaceOption(config.repo)
      ?? readEnv(env, "VITEHUB_WORKSPACE_GITHUB_REPOSITORY"),
    root: root ?? (input.runtime ? undefined : ".vitehub/workspaces/<workspace>"),
    token: input.runtime
      ? gitHubWorkspaceOption(config.token)
        ?? readForgeEnv(forgeEnv.github.token, env)
        ?? MASKED_WORKSPACE_RUNTIME_VALUE
      : MASKED_WORKSPACE_RUNTIME_VALUE,
  }
}

export function resolveDatabaseWorkspaceStore(config: Partial<DatabaseWorkspaceStoreOptions> = {}): DatabaseWorkspaceStoreOptions {
  return {
    blob: trimmed(config.blob) ?? "default",
    database: trimmed(config.database) ?? "default",
    driver: "database",
    ...(config.prefix === undefined ? {} : { prefix: config.prefix }),
  }
}

export function hasVercelWorkspaceBlobEnv(env: Record<string, string | undefined>): boolean {
  return Boolean(readEnv(env, "BLOB_STORE_ID", "BLOB_READ_WRITE_TOKEN"))
}

const workspaceStoreDrivers = new Set<unknown>(["cloudflare", "database", "github", "local", "memory", "vercel"])
const renamedWorkspaceStoreDrivers = new Map([["cloudflare-artifacts", "cloudflare"], ["vercel-blob", "vercel"]])

export function normalizeWorkspaceStoreOptions(
  store: WorkspaceStoreOptions | undefined,
  input: WorkspaceResolutionInput = {},
): ResolvedWorkspaceStoreOptions | undefined {
  if (isWorkspaceStore(store)) return

  if (input.dev && !store) return { driver: "local" as const }

  const env = input.env || process.env
  const hosting = input.hosting || ""

  if (store && Object.hasOwn(store, "provider") && store.driver === undefined) {
    // SAFETY: An app config without types still passes the former `provider` key.
    const provider = (store as { provider?: unknown }).provider
    const driver = renamedWorkspaceStoreDrivers.get(String(provider)) ?? provider
    throw workspaceErrorDiagnostics.WORKSPACE_RENAMED_STORE_PROVIDER_KEY({ driver: JSON.stringify(driver) ?? String(driver), provider: JSON.stringify(provider) ?? String(provider) })
  }
  if (store?.driver !== undefined && !workspaceStoreDrivers.has(store.driver)) {
    throw workspaceErrorDiagnostics.WORKSPACE_UNKNOWN_STORE_DRIVER({ driver: JSON.stringify(store.driver), renamed: renamedWorkspaceStoreDrivers.get(String(store.driver)) })
  }
  if (store?.driver === "cloudflare") return resolveCloudflareArtifactsStore(store, env)
  if (store?.driver === "database") return resolveDatabaseWorkspaceStore(store)
  if (store?.driver === "github") return resolveGitHubWorkspaceStore(store, env, input)
  if (store?.driver === "memory") return store
  if (store?.driver === "vercel") return resolveVercelBlobWorkspaceStore(store, env)
  if (store?.driver === "local" || store?.root) return defu(store, { driver: "local" as const }) as ResolvedWorkspaceStoreOptions
  if (store && "driver" in store) throw workspaceError(`[vitehub] Unsupported workspace store driver: ${String(store.driver)}.`)

  if (hosting.includes("cloudflare")) return { driver: "memory" as const }
  if (hasVercelWorkspaceBlobEnv(env)) return resolveVercelBlobWorkspaceStore({}, env)
  if (hosting.includes("vercel")) return { driver: "memory" as const }

  return { driver: "local" as const }
}

/** Resolve the effective store once for the runtime and its durability report. */
export function resolveWorkspaceDefinitionStore(
  definition: WorkspaceDefinition,
  runtimeConfig: false | ResolvedWorkspaceModuleOptions = getWorkspaceRuntimeConfig(),
  input: WorkspaceResolutionInput = {},
): WorkspaceStoreOptions | undefined {
  if (isWorkspaceStore(definition.store)) return definition.store
  const rootDir = definition.rootDir || process.cwd()
  const runtimeStore = runtimeConfig ? runtimeConfig.store : undefined
  return normalizeWorkspaceStoreOptions(definition.store || runtimeStore, {
    env: typeof process !== "undefined" ? process.env : {},
    hosting: (typeof process !== "undefined" ? process.env.VITEHUB_HOST : undefined) || (globalThis.navigator?.userAgent === "Cloudflare-Workers" ? "cloudflare" : undefined),
    rootDir,
    runtime: true,
    ...input,
  })
}

const workspaceDriverCapabilities = new Map<string, WorkspaceCapabilities>([
  ["cloudflare", cloudflareStoreCapabilities],
  ["database", blobDatabaseStoreCapabilities],
  ["github", githubStoreCapabilities],
  ["local", localStoreCapabilities],
  ["memory", memoryStoreCapabilities],
  ["vercel", vercelStoreCapabilities],
])

/** The capabilities of the Store that a Definition configures, read without creating the Store. */
export function workspaceDefinitionStoreCapabilities(definition: WorkspaceDefinition): WorkspaceCapabilities {
  let store: WorkspaceStoreOptions | undefined
  try {
    store = resolveWorkspaceDefinitionStore(definition)
  }
  catch {
    return pendingStoreCapabilities
  }
  if (isWorkspaceStore(store)) return workspaceStoreCapabilities(store)
  return workspaceDriverCapabilities.get(store?.driver ?? "local") ?? pendingStoreCapabilities
}

export function createWorkspaceStoreFromProvider(definition: WorkspaceDefinition): WorkspaceStore {
  const runtimeConfig = getWorkspaceRuntimeConfig()
  const store = resolveWorkspaceDefinitionStore(definition, runtimeConfig)
  if (isWorkspaceStore(store)) return store
  const rootDir = definition.rootDir || process.cwd()

  if (store?.driver === "memory") return createMemoryWorkspaceStore()
  if (store?.driver === "cloudflare" || store?.driver === "database" || store?.driver === "github" || store?.driver === "vercel") {
    const hostedStore = getWorkspaceHostedStoreLoader()?.(store, definition.name)
    if (hostedStore) return hostedStore
    if (store.driver === "github") return createGitHubWorkspaceStore(store, definition.name)
    throw workspaceError(`[vitehub] Hosted workspace store "${store.driver}" is not available in this runtime.`)
  }

  const root = store?.root
    ? resolve(rootDir, store.root)
    : runtimeConfig
      ? resolve(runtimeConfig.root, definition.name)
      : resolve(rootDir, ".vitehub/workspaces", definition.name)
  return createLocalWorkspaceStore(root, { ignore: store?.ignore, locks: store?.locks })
}

export function isMaskedWorkspaceRuntimeValue(value: string | undefined): boolean {
  return !value || value === MASKED_WORKSPACE_RUNTIME_VALUE
}

/**
 * Uses OIDC when the project has `BLOB_STORE_ID`, like `@vite-hub/blob`. The store then has no
 * token, so `@vercel/blob` reads the OIDC token itself and falls back to `BLOB_READ_WRITE_TOKEN`.
 */
export function resolveRuntimeVercelBlobWorkspaceStore(
  config: VercelBlobWorkspaceStoreOptions,
  env: Record<string, string | undefined>,
): VercelBlobWorkspaceStoreOptions {
  const { token: _maskedToken, ...store } = config
  if (readEnv(env, "BLOB_STORE_ID")) return store

  const token = readEnv(env, "BLOB_READ_WRITE_TOKEN")
  if (isMaskedWorkspaceRuntimeValue(token)) {
    throw workspaceErrorDiagnostics.WORKSPACE_R0066({ message: "Missing Vercel Blob credentials for Workspace storage. Connect a Blob store to the Vercel project so it gets `BLOB_STORE_ID`, or set `BLOB_READ_WRITE_TOKEN` off Vercel." })
  }

  return { ...store, token }
}
