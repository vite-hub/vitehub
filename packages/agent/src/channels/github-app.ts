/*
 * The GitHub App of a GitHub Channel: settings, the Forge client, access tokens, and the webhook secret.
 * Owns: reading `app` options and the `github` Server Env namespace, `githubAppForge()`, installation and pull request
 * access, the metadata token, and the webhook registration defaults with the App's secret.
 * Invariants: an `app` option wins over Server Env. A missing required setting fails with an Agent diagnostic. `useForge()` caches the installation tokens; this module keeps no token state.
 * Does not: read webhook payloads or render comments.
 */
import type { Forge } from "@vite-hub/forge"
import { forgeEnv, forgeErrorStatus } from "@vite-hub/internal/forge"
import { agentDiagnostics } from "../agent-diagnostics.ts"
import { channelEnv } from "../channel-env.ts"
import { sameGitHubHost } from "../internal/forge-access.ts"
import { loadForge } from "../internal/forge-module.ts"
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import type {
  AgentCallbackContext,
  AgentChannelDefinition,
  AgentChannelDeliveryEffectContext,
  AgentChannelWebhookRegistrationDefinition,
  AgentRuntimeConfig,
  AgentWebhookSecret,
} from "../types.ts"
import { githubCommandFromEffect } from "./github-input.ts"
import type { GitHubAppAccess, GitHubAppContext, GitHubAppOptions, GitHubAppValue } from "./github-options.ts"
import { cleanSecret, unseal } from "./values.ts"

export async function resolveGithubAppOption<T, TRuntimeConfig extends AgentRuntimeConfig>(
  value: GitHubAppValue<T, TRuntimeConfig> | undefined,
  context: GitHubAppContext<TRuntimeConfig>,
): Promise<T | undefined> {
  if (value === undefined) return undefined
  // SAFETY: This option boundary accepts only resolvers with the declared GitHub App context signature.
  if (typeof value === "function") return await (value as (context: GitHubAppContext<TRuntimeConfig>) => T | Promise<T>)(context)
  // SAFETY: A resolver record is invoked with the GitHub App context promised by the option contract.
  if (isRuntimeRecord(value) && typeof value.resolve === "function") return await (value.resolve as (context: GitHubAppContext<TRuntimeConfig>) => T | Promise<T>)(context)
  // SAFETY: Non-resolver option values already carry the generic option contract.
  return value as T
}

async function githubEnv<TRuntimeConfig extends AgentRuntimeConfig>(context: GitHubAppContext<TRuntimeConfig>): Promise<Record<string, unknown>> {
  return Object.fromEntries(Object.entries(await channelEnv("github", context)).filter(([, value]) => value !== undefined))
}

export function githubAppOptions<TRuntimeConfig extends AgentRuntimeConfig>(
  app: true | GitHubAppOptions<TRuntimeConfig> | undefined,
): GitHubAppOptions<TRuntimeConfig> | undefined {
  return app === true ? {} : app
}

async function githubAppSetting<TRuntimeConfig extends AgentRuntimeConfig>(
  options: GitHubAppOptions<TRuntimeConfig>,
  env: Record<string, unknown>,
  key: keyof GitHubAppOptions<TRuntimeConfig>,
  envKey: string,
  context: AgentCallbackContext<TRuntimeConfig> | AgentChannelDeliveryEffectContext<TRuntimeConfig>,
): Promise<unknown> {
  // SAFETY: The option key selects values from this runtime configuration; resolution preserves their unknown boundary type.
  const option = options[key] as GitHubAppValue<unknown, TRuntimeConfig> | undefined
  return await resolveGithubAppOption(option, context) ?? unseal(env[envKey])
}

function requiredString(value: unknown, name: string): string {
  const string = typeof value === "number" ? String(value) : cleanSecret(value)
  if (!string) throw agentDiagnostics.AGENT_R0345({ message: `[vitehub] Missing GitHub App ${name}.` })
  return string
}

/** A Server Env value that can be a number, as text. */
function envNumberText(value: unknown): string | undefined {
  const plain = unseal(value)
  return typeof plain === "number" ? String(plain) : cleanSecret(plain)
}

function requiredNumber(value: unknown, name: string): number {
  const number = typeof value === "number" ? value : Number(cleanSecret(value))
  if (!Number.isFinite(number)) throw agentDiagnostics.AGENT_R0346({ message: `[vitehub] Missing GitHub App ${name}.` })
  return number
}

async function githubAppPrivateKey<TRuntimeConfig extends AgentRuntimeConfig>(
  options: GitHubAppOptions<TRuntimeConfig>,
  env: Record<string, unknown>,
  context: AgentCallbackContext<TRuntimeConfig> | AgentChannelDeliveryEffectContext<TRuntimeConfig>,
) {
  const inline = cleanSecret(await githubAppSetting(options, env, "privateKey", "privateKey", context))
  const path = cleanSecret(await githubAppSetting(options, env, "privateKeyPath", "privateKeyPath", context))
  const { readGitHubAppPrivateKey } = await loadForge()
  try {
    const privateKey = await readGitHubAppPrivateKey(inline, path)
    if (privateKey) return privateKey
  }
  catch (error) {
    throw agentDiagnostics.AGENT_R0347({ message: `[vitehub] Failed to read GitHub App privateKeyPath: ${path}`, cause: error })
  }
  throw agentDiagnostics.AGENT_R0348({ message: "[vitehub] Missing GitHub App privateKey. github.app.privateKey, github.app.privateKeyPath, VITEHUB_GITHUB_PRIVATE_KEY, or VITEHUB_GITHUB_PRIVATE_KEY_PATH is required." })
}

/**
 * The Forge of the Channel's GitHub App: `app` options first, then Server Env. `useForge()` mints and caches the
 * installation tokens, and routes repository owners to installations as Server Env sets it.
 */
export async function githubAppForge<TRuntimeConfig extends AgentRuntimeConfig>(
  options: GitHubAppOptions<TRuntimeConfig>,
  context: GitHubAppContext<TRuntimeConfig>,
  routeInstallation = false,
): Promise<Forge<"github">> {
  const env = await githubEnv(context)
  const appId = requiredString(await githubAppSetting(options, env, "appId", "appId", context), "appId")
  const privateKey = await githubAppPrivateKey(options, env, context)
  const { github } = forgeEnv
  const { useForge } = await loadForge()
  return useForge({
    env: {
      [github.appId.names[0]]: appId,
      [github.privateKey.names[0]]: privateKey,
      ...(routeInstallation ? {
        [github.installationId.names[0]]: envNumberText(env.installationId),
        [github.appOwner.names[0]]: cleanSecret(env.appOwner),
        [github.appInstallations.names[0]]: cleanSecret(env.appInstallations),
      } : {}),
    },
    ...(options.apiBaseUrl ? { baseUrl: options.apiBaseUrl } : {}),
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.userAgent ? { userAgent: options.userAgent } : {}),
  })
}

export async function githubAppInstallationAccess<TRuntimeConfig extends AgentRuntimeConfig>(
  app: true | GitHubAppOptions<TRuntimeConfig>,
  context: GitHubAppContext<TRuntimeConfig>,
  installation?: number,
  repository?: string,
  signal?: AbortSignal,
  minLifetime?: number,
): Promise<GitHubAppAccess> {
  const options = githubAppOptions(app) || {}
  if (options.token) {
    const access = typeof options.token === "function" ? await options.token(context, {
      repository: repository ?? ("effect" in context ? githubCommandFromEffect(context)?.repository : undefined),
      signal,
      ...(minLifetime === undefined ? {} : { minLifetime }),
    }) : options.token
    return typeof access === "object"
      ? { token: requiredString(access.token, "token"), identity: access.identity }
      : { token: requiredString(access, "token") }
  }
  const configured = installation
    // SAFETY: Presence of the effect discriminator establishes the delivery-effect context variant.
    ?? ("effect" in context ? githubCommandFromEffect(context as AgentChannelDeliveryEffectContext<TRuntimeConfig>)?.installationId : undefined)
    ?? await resolveGithubAppOption(options.installationId, context)
  const forge = await githubAppForge(options, context, configured === undefined || configured === "")
  // Without an installation, useForge() routes the repository owner, or asks GitHub which installation reaches it.
  const [error, minted] = await forge.token({
    ...(repository ? { repository } : {}),
    ...(configured === undefined || configured === "" ? {} : { installation: requiredNumber(configured, "installationId") }),
    ...(signal ? { signal } : {}),
    ...(minLifetime === undefined ? {} : { minLifetime }),
  })
  if (!error) return { token: minted.token }
  const status = forgeErrorStatus(error.cause)
  if (status !== undefined) throw agentDiagnostics.AGENT_R0350({ message: `[vitehub] GitHub delivery effect failed with ${status}.`, cause: error })
  if ((await loadForge()).isForgeResponseError(error.cause)) throw agentDiagnostics.AGENT_R0349({ message: "[vitehub] GitHub App installation token response did not include token.", cause: error })
  throw error
}

export async function githubPullRequestAccess<TRuntimeConfig extends AgentRuntimeConfig>(
  app: true | GitHubAppOptions<TRuntimeConfig> | undefined,
  context: GitHubAppContext<TRuntimeConfig>,
  installation?: number,
  repository?: string,
  signal?: AbortSignal,
  minLifetime?: number,
): Promise<GitHubAppAccess | undefined> {
  const env = await githubEnv(context)
  const token = cleanSecret(env.token)
  const envBaseUrl = cleanSecret(env.baseUrl)
  const fallback = token && (!envBaseUrl || sameGitHubHost(envBaseUrl, githubAppOptions(app)?.apiBaseUrl)) ? { token } : undefined
  if (!app) return fallback
  try {
    return await githubAppInstallationAccess(app, context, installation, repository, signal, minLifetime)
  }
  catch (error) {
    if (fallback) return fallback
    throw error
  }
}

export async function githubPullRequestMetadataToken<TRuntimeConfig extends AgentRuntimeConfig>(
  app: true | GitHubAppOptions<TRuntimeConfig> | undefined,
  context: GitHubAppContext<TRuntimeConfig>,
  installation?: number,
  repository?: string,
): Promise<string | undefined> {
  return (await githubPullRequestAccess(app, context, installation, repository))?.token
}

async function githubAppWebhookSecret<TRuntimeConfig extends AgentRuntimeConfig>(
  app: true | GitHubAppOptions<TRuntimeConfig>,
  context: AgentCallbackContext<TRuntimeConfig>,
): Promise<string | false> {
  const options = githubAppOptions(app) || {}
  const env = await githubEnv(context)
  const secret = await githubAppSetting(options, env, "webhookSecret", "webhookSecret", context)
  if (secret === false) return false
  return cleanSecret(secret) || ""
}

function staticGithubAppWebhookSecret<TRuntimeConfig extends AgentRuntimeConfig>(
  app: true | GitHubAppOptions<TRuntimeConfig>,
): string | false | undefined {
  if (app === true) return
  const secret = app.webhookSecret
  if (secret === false) return false
  if (typeof secret === "function") return
  return cleanSecret(secret)
}

/** The registration `secret` of a GitHub App. A static secret is a value, so it goes in a function: a string names a variable. */
function githubAppWebhookSecretResolver<TRuntimeConfig extends AgentRuntimeConfig>(
  app: true | GitHubAppOptions<TRuntimeConfig>,
): AgentWebhookSecret<TRuntimeConfig> {
  const staticSecret = staticGithubAppWebhookSecret(app)
  if (staticSecret === false) return false
  if (staticSecret !== undefined) return () => staticSecret
  return context => githubAppWebhookSecret(app, context)
}

export function githubWebhookDefaults<TRuntimeConfig extends AgentRuntimeConfig>(
  webhooks: AgentChannelDefinition<TRuntimeConfig>["webhooks"],
  app?: true | GitHubAppOptions<TRuntimeConfig>,
): AgentChannelDefinition<TRuntimeConfig>["webhooks"] {
  const defaults = {
    secretHeader: "x-hub-signature-256",
    ...(app ? { secret: githubAppWebhookSecretResolver(app) } : {}),
    signature: "github" as const,
  }
  if (webhooks === undefined || webhooks === true) return defaults
  if (webhooks === false) return false
  const apply = (webhook: AgentChannelWebhookRegistrationDefinition<TRuntimeConfig>) => ({ ...defaults, ...webhook })
  return Array.isArray(webhooks) ? webhooks.map(apply) : apply(webhooks)
}
