/*
 * Forge access carrier helpers shared between Channel definitions and Agent Invocation wiring.
 * Owns: the private `forgeAccessKey` symbol, `readForgeAccess()`, `channelForgeAccess()`, `withForgeAccess()`,
 * `sameGitHubHost()`, and the `ForgeAccess` types.
 * Invariants: pure synchronous helpers with no forge SDK, workspace, or checkout dependencies.
 * Does not: mint tokens, read Server Env, or inspect pull request checkouts. `forge-access.ts` owns those.
 */
import type { AgentCallbackContext } from "../types.ts"

/** Scope of one forge access request. */
export interface ForgeAccessScope {
  /** `owner/name` of the repository that the token must reach. */
  repository: string
  baseUrl?: string
  signal?: AbortSignal
  /** Milliseconds the token must stay valid. A cached token that expires sooner is replaced. */
  minLifetime?: number
}

/** Git commit author of the GitHub user or App that owns the forge access. */
export interface ForgeAccessIdentity { login: string, email?: string }

/** Resolves a repository-scoped GitHub token. A github() Channel with an `app` supplies one to its Agent. */
export interface ForgeAccessResult { token: string, baseUrl?: string, identity?: ForgeAccessIdentity }

export type ForgeAccess = (context: AgentCallbackContext, scope: ForgeAccessScope) => Promise<ForgeAccessResult | undefined>

/** Private key of the forge access on a github() Channel and on the Agent runtime context. */
export const forgeAccessKey: unique symbol = Symbol.for("vitehub.agent.forgeAccess")

/** Read the forge access that a github() Channel or a runtime context carries. */
export function readForgeAccess(value: unknown): ForgeAccess | undefined {
  if ((typeof value !== "object" || value === null) && typeof value !== "function") return undefined
  const access: unknown = Reflect.get(value, forgeAccessKey)
  // SAFETY: github() and withForgeAccess() store only ForgeAccess functions under forgeAccessKey.
  return typeof access === "function" ? access as ForgeAccess : undefined
}

/** The forge access of the Agent's github() Channels, when exactly one Channel supplies it. */
export function channelForgeAccess(channels: Readonly<Record<string, unknown>> | undefined): ForgeAccess | undefined {
  const found = new Set<ForgeAccess>()
  for (const channel of Object.values(channels || {})) {
    const access = readForgeAccess(channel)
    if (access) found.add(access)
  }
  return found.size === 1 ? [...found][0] : undefined
}

/** Give the Invocation the forge access of the Agent's github() Channel. Access that the context already has stays. */
export function withForgeAccess<TContext extends object>(channels: Readonly<Record<string, unknown>> | undefined, context: TContext): TContext {
  if (readForgeAccess(context)) return context
  const access = channelForgeAccess(channels)
  return access ? { ...context, [forgeAccessKey]: access } : context
}

export function sameGitHubHost(left: string | undefined, right: string | undefined): boolean {
  const root = (value: string | undefined) => {
    if (!value) return "https://github.com"
    const url = new URL(value)
    const host = url.host === "api.github.com" ? "github.com" : url.host
    return `${url.protocol}//${host}${url.pathname.replace(/\/api\/v3\/?$/, "").replace(/\/+$/, "")}`
  }
  return root(left) === root(right)
}
