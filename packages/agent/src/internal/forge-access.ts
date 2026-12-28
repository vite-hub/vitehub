import { abortable } from "@vite-hub/internal/abort"
import { forgeEnv } from "@vite-hub/internal/forge"
import { isRuntimeDiagnostic } from "@vite-hub/runtime"
import type { ForgeKind } from "./forge-kind.ts"
import type { WorkspaceDefinition } from "@vite-hub/workspace"
import { normalizeWorkspaceSourcesMetadata } from "@vite-hub/workspace/source-metadata"
import * as v from "valibot"

import { agentDiagnostics } from "../runtime-diagnostics.ts"
import type { AgentCallbackContext } from "../types.ts"
import { readBuiltInEnv } from "@vite-hub/channels/server/internal"
import {
  channelForgeAccess,
  forgeAccessKey,
  readForgeAccess,
  sameGitHubHost,
  withForgeAccess,
  type ForgeAccess,
  type ForgeAccessIdentity,
  type ForgeAccessResult,
  type ForgeAccessScope,
} from "./forge-access-key.ts"
import { loadForge } from "./forge-module.ts"
import { pullRequestCheckoutPlan, pullRequestRepositories } from "./pull-request-checkout.ts"
import { isRuntimeRecord } from "./runtime-type.ts"

export {
  channelForgeAccess,
  forgeAccessKey,
  readForgeAccess,
  sameGitHubHost,
  withForgeAccess,
  type ForgeAccess,
  type ForgeAccessIdentity,
  type ForgeAccessResult,
  type ForgeAccessScope,
}

const sealedEnvSchema = v.looseObject({ unseal: v.function() })
const envTextSchema = v.pipe(v.string(), v.trim(), v.minLength(1))

function envString(value: unknown): string | undefined {
  const parsed = v.safeParse(envTextSchema, v.is(sealedEnvSchema, value) ? value.unseal() : value)
  return parsed.success ? parsed.output : undefined
}

function isGitHubDotCom(baseUrl: string | undefined): boolean {
  return baseUrl === undefined || new URL(baseUrl).href === "https://api.github.com/"
}

/**
 * Forge connection for one repository. GitHub on github.com uses the forge access of the Agent's
 * github() Channel first. Other forges, and Agents without that access, read Server Env.
 */
export async function forgeConnection(
  context: AgentCallbackContext & { runtimeContext?: object },
  input: { forge: ForgeKind, repository: string, baseUrl?: string, signal?: AbortSignal },
): Promise<{ forge: ForgeKind, baseUrl?: string, token: string }> {
  const { forge: kind, repository, baseUrl, signal } = input
  const specs = forgeEnv[kind]
  const readEnv = () => abortable(signal, "Reading the Forge Server Env was aborted.", () => readBuiltInEnv(kind, specs, Object.keys(specs), context))
  const env = baseUrl === undefined ? await readEnv() : undefined
  const resolvedBaseUrl = baseUrl ?? envString(env?.baseUrl)
  const access = kind === "github" ? readForgeAccess(context.runtimeContext) : undefined
  if (access) {
    const result = await access(context, { repository, baseUrl: resolvedBaseUrl, signal })
    if (result && sameGitHubHost(resolvedBaseUrl, result.baseUrl)) return { forge: kind, baseUrl: result.baseUrl ?? resolvedBaseUrl, token: result.token }
  }
  const credentials = env ?? await readEnv()
  const { useForge } = await loadForge()
  let forge
  try {
    forge = useForge({
      forge: kind,
      env: Object.fromEntries(Object.entries(specs).map(([field, spec]) => [spec.names[0], envString(credentials[field])])),
      ...(resolvedBaseUrl ? { baseUrl: resolvedBaseUrl } : {}),
    })
  }
  catch (error) {
    if (!isRuntimeDiagnostic(error) || error.code !== "FORGE_MISSING_ENV") throw error
    const names =
      kind === "github"
        ? "VITEHUB_GITHUB_APP_ID with VITEHUB_GITHUB_PRIVATE_KEY or VITEHUB_GITHUB_PRIVATE_KEY_PATH; optional VITEHUB_GITHUB_APP_INSTALLATIONS, or VITEHUB_GITHUB_INSTALLATION_ID with VITEHUB_GITHUB_APP_OWNER; or VITEHUB_GITHUB_TOKEN. FORGES_GITHUB_* names are also read"
        : specs.token.names.join(", ")
    throw agentDiagnostics.AGENT_R0941({ message: `[vitehub] Forge requires Server Env credentials: ${names}.`, cause: error })
  }
  const [error, minted] = await forge.token({ repository, ...(signal ? { signal } : {}) })
  if (error) throw error
  return { forge: kind, ...(resolvedBaseUrl ? { baseUrl: resolvedBaseUrl } : {}), token: minted.token }
}

/** Repositories that one run's `git` and `gh` can reach. */
export interface ForgeGitScope {
  /** Base repository of a pull request run. */
  repository?: string
  /** Head repository when it differs from `repository`, such as a fork. */
  headRepository?: string
  /** Repositories a run without a pull request can reach: the Agent's GitHub Sources. */
  repositories?: readonly string[]
}

/** `owner/name` of each GitHub Source in the Workspace, once per repository. */
export function workspaceGitHubRepositories(definition: WorkspaceDefinition | undefined): string[] {
  if (!definition?.sources) return []
  let sources
  try {
    sources = normalizeWorkspaceSourcesMetadata(definition.sources)
  }
  catch {
    return []
  }
  const repositories: string[] = []
  for (const { source } of sources) {
    if (source.name !== "github") continue
    const fingerprint = source.fingerprint
    if (!isRuntimeRecord(fingerprint)) continue
    const resolved = isRuntimeRecord(fingerprint.sourceResolution) && isRuntimeRecord(fingerprint.source) ? fingerprint.source : fingerprint
    const options = resolved.inferredSource === "github" && isRuntimeRecord(resolved.options) ? resolved.options : resolved
    const repo = options.repo
    if (typeof repo !== "string" || !/^[\w.-]+\/[\w.-]+$/.test(repo)) continue
    if (!repositories.some(known => known.toLowerCase() === repo.toLowerCase())) repositories.push(repo)
  }
  return repositories
}

/**
 * Git scope of one run: its pull request's repositories, or else the Agent's GitHub Sources,
 * so a Teams or chat run can clone the repositories its Workspace already names.
 */
export function forgeGitScope(
  context: { get(key: string): unknown } | undefined,
  workspace: WorkspaceDefinition | undefined,
): ForgeGitScope | undefined {
  const pullRequest = pullRequestCheckoutPlan(context) ?? pullRequestRepositories(context)
  if (pullRequest) return pullRequest
  const repositories = workspaceGitHubRepositories(workspace)
  return repositories.length ? { repositories } : undefined
}

const forgeGitTokenLifetime = 55 * 60_000

function gitAuthEntries(forge: typeof import("@vite-hub/forge"), repository: string, token: string, baseUrl?: string): { key: string, value: string }[] {
  const header = forge.forgeGitAuthHeader(forge.forgeGitCredentials({ forge: "github", repository, token, baseUrl }))
  if (!header) return []
  const withoutSuffix = header.key.replace(/\.git\.extraheader$/, ".extraheader")
  return [header, { key: withoutSuffix, value: header.value }]
}

/**
 * Environment for `git` and `gh` in a GitHub run. It uses the forge access of the Agent's
 * github() Channel. Git credentials go in `GIT_CONFIG_KEY_<n>` and `GIT_CONFIG_VALUE_<n>`,
 * scoped to the pull request's base and head repositories, or else to `scope.repositories`,
 * so the token is not in process arguments. A Source repository the forge access cannot
 * reach is left out, and `git` reports it as unauthenticated. When the forge access has an
 * identity, it is the commit author and committer (`GIT_AUTHOR_*`, `GIT_COMMITTER_*`).
 * Empty without forge access or without a repository.
 */
export async function forgeGitEnvironment(
  context: AgentCallbackContext,
  runtimeContext: object | undefined,
  scope: ForgeGitScope | undefined,
  signal?: AbortSignal,
): Promise<Record<string, string>> {
  const access = readForgeAccess(runtimeContext)
  if (!access || !scope) return {}
  const forge = await loadForge()
  const request = (repository: string) => access(context, { repository, minLifetime: forgeGitTokenLifetime, ...(signal ? { signal } : {}) })
  const entries: { key: string, value: string }[] = []
  let primary: ForgeAccessResult | undefined
  if (scope.repository) {
    primary = await request(scope.repository)
    if (!primary) return {}
    entries.push(...gitAuthEntries(forge, scope.repository, primary.token, primary.baseUrl))
    const headRepository = scope.headRepository
    if (headRepository && headRepository.toLowerCase() !== scope.repository.toLowerCase()) {
      const headToken = await request(headRepository)
      if (headToken) entries.push(...gitAuthEntries(forge, headRepository, headToken.token, headToken.baseUrl))
    }
  }
  else {
    for (const repository of scope.repositories || []) {
      const result = await request(repository).catch((error: unknown) => {
        if (signal?.aborted) throw error
        return undefined
      })
      if (!result) continue
      primary ??= result
      entries.push(...gitAuthEntries(forge, repository, result.token, result.baseUrl))
    }
    if (!primary) return {}
  }
  const { token, baseUrl } = primary
  const publicGitHub = isGitHubDotCom(baseUrl)
  const env: Record<string, string> = {
    GH_HOST: publicGitHub ? "github.com" : new URL(baseUrl!).hostname,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_COUNT: String(entries.length),
    GIT_TERMINAL_PROMPT: "0",
  }
  if (publicGitHub) {
    env.GH_TOKEN = token
    env.GITHUB_TOKEN = token
  }
  else {
    env.GH_ENTERPRISE_TOKEN = token
    env.GITHUB_ENTERPRISE_TOKEN = token
  }
  for (const [index, entry] of entries.entries()) {
    env[`GIT_CONFIG_KEY_${index}`] = entry.key
    env[`GIT_CONFIG_VALUE_${index}`] = entry.value
  }
  const login = primary.identity?.login.trim()
  const email = primary.identity?.email?.trim()
  if (login) {
    env.GIT_AUTHOR_NAME = login
    env.GIT_COMMITTER_NAME = login
  }
  if (email) {
    env.GIT_AUTHOR_EMAIL = email
    env.GIT_COMMITTER_EMAIL = email
  }
  return env
}
