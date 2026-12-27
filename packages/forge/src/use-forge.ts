import { getActiveCloudflareBinding } from "@vite-hub/internal/runtime/cloudflare-env"
import { isRuntimeDiagnostic } from "@vite-hub/runtime"

import type { Result } from "@vite-hub/runtime"
import type { ForgeProvider } from "forges"
import type { GitHubProvider } from "forges/github"

import { forgeEnv, readForgeEnv } from "./env.ts"
import { forgeErrors } from "./errors.ts"
import { evictGitHubAppRepositoryInstallation, githubAppCredentials, readGitHubAppPrivateKey } from "./github-app.ts"
import { githubInstallationFor, githubInstallationRouting } from "./github-installations.ts"
import { githubUser } from "./github-user.ts"
import { abortError, forgeErrorStatus, forgeProvider } from "./provider.ts"

import type { ForgeEnvField } from "./env.ts"
import type { GitHubAppCredentials } from "./github-app.ts"
import type { GitHubInstallationRouting } from "./github-installations.ts"
import type { ForgeUser } from "./github-user.ts"
import type { ForgeKind } from "./provider.ts"

/** Where `useForge()` reads its env: a record such as `process.env`, or a lookup by variable name. */
export type ForgeEnvSource = Record<string, unknown> | ((name: string) => unknown)

export interface UseForgeOptions<TKind extends ForgeKind = "github"> {
  /** Default `"github"`. */
  forge?: TKind
  /**
   * GitHub: the API base, for GitHub Enterprise Server. GitLab, Forgejo and Gitea: the instance root.
   * Default: `VITEHUB_GITHUB_BASE_URL`, `VITEHUB_GITLAB_BASE_URL`, `VITEHUB_FORGEJO_BASE_URL` or `VITEHUB_GITEA_BASE_URL`.
   */
  baseUrl?: string
  /** Default: the bindings of the active Cloudflare request, then `process.env`. */
  env?: ForgeEnvSource
  fetch?: typeof fetch
  /** Default `"vitehub"`. */
  userAgent?: string
  /**
   * `false` stops providers from revalidating repeated GETs with `If-None-Match`. Default: on for GitHub.
   * With a GitHub App, a cached response survives token rotation within the same installation.
   */
  conditionalRequests?: boolean
}

export interface ForgeCallOptions {
  /**
   * `owner/name`. With a GitHub App, the token is for the installation of the repository owner in
   * `VITEHUB_GITHUB_APP_INSTALLATIONS`, or `VITEHUB_GITHUB_INSTALLATION_ID` when the owner is `VITEHUB_GITHUB_APP_OWNER`.
   * Otherwise GitHub finds the installation that can reach the repository.
   */
  repository?: string
  /**
   * The GitHub App installation to use, such as `installation.id` of a webhook delivery.
   * It replaces the installation that `repository` selects.
   */
  installation?: number
  /** Mint a new GitHub App installation token instead of the cached one. */
  refresh?: boolean
  /** Milliseconds the token must stay valid. A cached installation token that expires sooner is replaced. Default 60000. */
  minLifetime?: number
  signal?: AbortSignal
}

export interface ForgeToken {
  token: string
  /** When a GitHub App installation token expires. `undefined` for a configured token. */
  expiresAt: Date | undefined
}

/** The GitHub App that `useForge()` acts as. `login` is the bot user, such as `my-app[bot]`. */
export interface ForgeAppIdentity {
  id: number
  slug: string
  login: string
  /** The bot's commit email, such as `41898282+my-app[bot]@users.noreply.github.com`. GitHub links these commits to the App. */
  email: string
}

/** The `forges` provider of one Forge. A GitHub provider also has `graphql()`. */
export type ForgeProviderOf<TKind extends ForgeKind> = [TKind] extends ["github"] ? GitHubProvider : ForgeProvider

/** Codes of the errors that `useForge()` returns or throws. */
export type ForgeErrorCode =
  | "FORGE_APP_NOT_INSTALLED"
  | "FORGE_REQUEST_FAILED"
  | "FORGE_MISSING_ENV"
  | "FORGE_INVALID_ENV"
  | "FORGE_MISSING_INSTALLATION"
  | "FORGE_NOT_APP"

/** Runtime errors of a token request. */
export type ForgeTokenErrorCode = "FORGE_APP_NOT_INSTALLED" | "FORGE_REQUEST_FAILED"

/** One Forge identity, read from Server Env. */
export interface Forge<TKind extends ForgeKind = ForgeKind> {
  readonly kind: TKind
  /** `"app"`: GitHub App installation tokens. `"token"`: the configured token. */
  readonly auth: "app" | "token"
  readonly baseUrl: string | undefined
  /**
   * GitHub App user-to-server tokens, to act as a person who authorized the App.
   * `undefined` unless the Forge is GitHub and `VITEHUB_GITHUB_CLIENT_ID` and `VITEHUB_GITHUB_CLIENT_SECRET` are set.
   */
  readonly user: ForgeUser | undefined
  /** A token for API calls, `git`, or `gh`. Installation tokens are cached until one minute before they expire. */
  token(options?: ForgeCallOptions): Promise<Result<ForgeToken, ForgeTokenErrorCode>>
  /** A `forges` provider that uses `token()`. Get a new one for each job: an installation token expires after one hour. */
  provider(options?: ForgeCallOptions): Promise<Result<ForgeProviderOf<TKind>, ForgeTokenErrorCode>>
  /** The GitHub App. Throws `FORGE_NOT_APP` when the Forge uses a token. */
  app(options?: { signal?: AbortSignal }): Promise<Result<ForgeAppIdentity, "FORGE_REQUEST_FAILED">>
}

interface GitHubAppConfig {
  appId: string
  installations: GitHubInstallationRouting
  privateKey: string | undefined
  privateKeyPath: string | undefined
}

function hostEnv(name: string): unknown {
  return getActiveCloudflareBinding<unknown>(name) ?? globalThis.process?.env?.[name]
}

function primaryName(field: ForgeEnvField): string {
  return field.names[0]
}

function readGitHubApp(env: ForgeEnvSource): GitHubAppConfig | undefined {
  const { github } = forgeEnv
  const appId = readForgeEnv(github.appId, env)
  const privateKey = readForgeEnv(github.privateKey, env)
  const privateKeyPath = readForgeEnv(github.privateKeyPath, env)
  if (!appId && !privateKey && !privateKeyPath) return undefined
  if (!appId) throw forgeErrors.FORGE_MISSING_ENV({ forge: "github", names: primaryName(github.appId) })
  if (!privateKey && !privateKeyPath) {
    throw forgeErrors.FORGE_MISSING_ENV({ forge: "github", names: `${primaryName(github.privateKey)} or ${primaryName(github.privateKeyPath)}` })
  }
  const installations = githubInstallationRouting({
    installationId: readForgeEnv(github.installationId, env),
    appOwner: readForgeEnv(github.appOwner, env),
    appInstallations: readForgeEnv(github.appInstallations, env),
  })
  return { appId, installations, privateKey, privateKeyPath }
}

interface GitHubUserConfig {
  clientId: string
  clientSecret: string
}

function readGitHubUser(env: ForgeEnvSource): GitHubUserConfig | undefined {
  const { github } = forgeEnv
  const clientId = readForgeEnv(github.clientId, env)
  const clientSecret = readForgeEnv(github.clientSecret, env)
  if (!clientId || !clientSecret) return undefined
  return { clientId, clientSecret }
}

async function readAppPrivateKey(config: GitHubAppConfig): Promise<string> {
  const name = primaryName(forgeEnv.github.privateKeyPath)
  const privateKey = await readGitHubAppPrivateKey(config.privateKey, config.privateKeyPath).catch((cause: unknown) => {
    throw forgeErrors.FORGE_INVALID_ENV({ cause, name, problem: `names a file that cannot be read: ${config.privateKeyPath}` })
  })
  if (!privateKey) throw forgeErrors.FORGE_INVALID_ENV({ name, problem: `names an empty file: ${config.privateKeyPath}` })
  return privateKey
}

function requestFailed(operation: string, cause: unknown, signal: AbortSignal | undefined) {
  if (signal?.aborted) throw abortError(signal)
  const status = forgeErrorStatus(cause) ?? (isRuntimeDiagnostic(cause) ? forgeErrorStatus(cause.cause) : undefined)
  return forgeErrors.FORGE_REQUEST_FAILED({ cause, operation, ...(status === undefined ? {} : { status }) })
}

function resolveForgeConfig<TKind extends ForgeKind>(options: UseForgeOptions<TKind>) {
  // SAFETY: Without `forge`, TKind is its "github" default.
  const kind = (options.forge ?? "github") as TKind
  const env = options.env ?? hostEnv
  const githubApp = kind === "github" ? readGitHubApp(env) : undefined
  const githubUserConfig = kind === "github" ? readGitHubUser(env) : undefined
  const configuredToken = githubApp ? undefined : readForgeEnv(forgeEnv[kind].token, env)
  const credential: { app: GitHubAppConfig } | { token: string } | undefined = githubApp
    ? { app: githubApp }
    : configuredToken ? { token: configuredToken } : undefined
  if (!credential) {
    const names = kind === "github"
      ? "VITEHUB_GITHUB_APP_ID with VITEHUB_GITHUB_PRIVATE_KEY or VITEHUB_GITHUB_PRIVATE_KEY_PATH, or VITEHUB_GITHUB_TOKEN"
      : primaryName(forgeEnv[kind].token)
    throw forgeErrors.FORGE_MISSING_ENV({ forge: kind, names })
  }
  const baseUrl = options.baseUrl ?? readForgeEnv(forgeEnv[kind].baseUrl, env)
  const webhookSecret = kind === "gitea" ? readForgeEnv(forgeEnv.gitea.webhookSecret, env) : undefined
  return { kind, credential, baseUrl, webhookSecret, githubUserConfig }
}

/**
 * The Forge identity of this deployment, read from the same Server Env as Channels, Workspaces and Sources.
 * GitHub uses a GitHub App when `VITEHUB_GITHUB_APP_ID` is set, and `VITEHUB_GITHUB_TOKEN` otherwise.
 * Throws a config error when the env has no credentials. Runtime operations return `[error, data]`.
 *
 * ```ts
 * const [error, provider] = await useForge().provider({ repository: "acme/web" })
 * ```
 */
export function useForge<TKind extends ForgeKind = "github">(options: UseForgeOptions<TKind> = {}): Forge<TKind> {
  const { kind, credential, baseUrl, webhookSecret, githubUserConfig } = resolveForgeConfig(options)
  const userAgent = options.userAgent ?? "vitehub"
  const user = githubUserConfig
    ? githubUser({
        ...githubUserConfig,
        userAgent,
        ...(baseUrl ? { baseUrl } : {}),
        ...(options.fetch ? { fetch: options.fetch } : {}),
        ...(options.conditionalRequests === false ? { conditionalRequests: false } : {}),
      })
    : undefined

  let credentials: Promise<GitHubAppCredentials> | undefined
  function appCredentials(config: GitHubAppConfig): Promise<GitHubAppCredentials> {
    credentials ??= readAppPrivateKey(config).then(privateKey =>
      githubAppCredentials({ appId: config.appId, privateKey, userAgent, ...(baseUrl ? { baseUrl } : {}), ...(options.fetch ? { fetch: options.fetch } : {}) }))
    credentials.catch(() => { credentials = undefined })
    return credentials
  }

  async function installationToken(config: GitHubAppConfig, call: ForgeCallOptions): Promise<Result<ForgeToken & { identity: string }, ForgeTokenErrorCode>> {
    const { repository, signal } = call
    const client = await appCredentials(config)
    let installation = call.installation ?? githubInstallationFor(config.installations, repository)
    const lookedUpRepository = installation === undefined ? repository : undefined
    if (installation === undefined) {
      if (!repository) throw forgeErrors.FORGE_MISSING_INSTALLATION()
      try {
        installation = await client.installation(repository, { refresh: call.refresh, signal })
      }
      catch (cause) {
        if (signal?.aborted) throw abortError(signal)
        const lookup = isRuntimeDiagnostic(cause) && cause.code === "FORGE_R0001"
        const status = lookup ? forgeErrorStatus(cause.cause) : undefined
        if (lookup && (status === undefined || status === 404)) return [forgeErrors.FORGE_APP_NOT_INSTALLED({ cause, repository }), undefined]
        return [requestFailed(`GET /repos/${repository}/installation`, cause, signal), undefined]
      }
    }
    try {
      const minted = await client.installationToken(installation, {
        signal,
        ...(call.refresh ? { refresh: true } : {}),
        ...(call.minLifetime === undefined ? {} : { minLifetime: call.minLifetime }),
      })
      return [undefined, { token: minted.token, expiresAt: minted.expiresAt, identity: `app:${config.appId}:${installation}` }]
    }
    catch (cause) {
      const status = forgeErrorStatus(cause)
      if (lookedUpRepository && (status === 401 || status === 403 || status === 404)) {
        evictGitHubAppRepositoryInstallation(client, lookedUpRepository)
      }
      return [requestFailed(`POST /app/installations/${installation}/access_tokens`, cause, signal), undefined]
    }
  }

  const forge: Forge<TKind> = {
    kind,
    auth: "app" in credential ? "app" : "token",
    baseUrl,
    user,
    async token(call = {}) {
      if (call.signal?.aborted) throw abortError(call.signal)
      if (!("app" in credential)) return [undefined, { token: credential.token, expiresAt: undefined }]
      const [error, minted] = await installationToken(credential.app, call)
      return error ? [error, undefined] : [undefined, { token: minted.token, expiresAt: minted.expiresAt }]
    },
    async provider(call = {}) {
      if (call.signal?.aborted) throw abortError(call.signal)
      const [error, minted] = "app" in credential
        ? await installationToken(credential.app, call)
        : [undefined, { token: credential.token, identity: undefined }]
      if (call.signal?.aborted) throw abortError(call.signal)
      if (error) return [error, undefined]
      const provider = await forgeProvider({
        forge: kind,
        token: minted.token,
        userAgent,
        ...(options.conditionalRequests === false
          ? { conditionalRequests: false }
          : minted.identity ? { conditionalRequests: { identity: minted.identity } } : {}),
        ...(baseUrl ? { baseUrl } : {}),
        ...(webhookSecret ? { webhookSecret } : {}),
        ...(options.fetch ? { fetch: options.fetch } : {}),
      })
      if (call.signal?.aborted) throw abortError(call.signal)
      // SAFETY: forgeProvider() returns a GitHubProvider for "github", as its overloads declare.
      return [undefined, provider as ForgeProviderOf<TKind>]
    },
    async app(call = {}) {
      if (!("app" in credential)) throw forgeErrors.FORGE_NOT_APP()
      const client = await appCredentials(credential.app)
      try {
        return [undefined, await client.app(call.signal)]
      }
      catch (cause) {
        return [requestFailed("GET /app", cause, call.signal), undefined]
      }
    },
  }
  return forge
}

/** What `checkForge()` found: the Forge, how it signs in, and whether `forge.user` is set. */
export interface ForgeCheck<TKind extends ForgeKind = ForgeKind> {
  kind: TKind
  auth: "app" | "token"
  /** Whether the GitHub App client ID and secret are set, so `forge.user` can sign people in. */
  user: boolean
}

/** Codes that `checkForge()` returns. */
export type ForgeCheckErrorCode = "FORGE_MISSING_ENV" | "FORGE_INVALID_ENV"

/**
 * Checks the Forge env and sends no request, for example for a Setup page. It returns `[undefined, { kind, auth, user }]`
 * when local configuration is valid, or `[error, undefined]` with a configuration error. It checks the base URL
 * and signs locally with the GitHub App private key, but does not check that the forge accepts the credentials.
 *
 * ```ts
 * const [error] = await checkForge()
 * if (error) return { configured: false, fix: error.fix }
 * ```
 */
export async function checkForge<TKind extends ForgeKind = "github">(options: UseForgeOptions<TKind> = {}): Promise<Result<ForgeCheck<TKind>, ForgeCheckErrorCode>> {
  try {
    const { kind, credential, baseUrl, githubUserConfig } = resolveForgeConfig(options)
    const user = githubUserConfig !== undefined
    if (baseUrl) {
      try {
        await forgeProvider({ forge: kind, baseUrl, ...(options.fetch ? { fetch: options.fetch } : {}) })
      }
      catch (error) {
        if (!(error instanceof TypeError)) throw error
        const name = options.baseUrl === undefined ? primaryName(forgeEnv[kind].baseUrl) : "baseUrl"
        throw forgeErrors.FORGE_INVALID_ENV({ name, problem: "must be a valid HTTP(S) base URL without credentials, a query, or a fragment" })
      }
    }
    if (!("app" in credential)) return [undefined, { kind, auth: "token", user }]

    const { app } = credential
    const privateKey = await readAppPrivateKey(app)
    const { signRs256Jwt } = await import("forges/kit")
    try {
      const now = Math.floor(Date.now() / 1000)
      await signRs256Jwt(privateKey, { iss: app.appId, iat: now, exp: now + 60 })
    }
    catch (cause) {
      const name = primaryName(app.privateKey ? forgeEnv.github.privateKey : forgeEnv.github.privateKeyPath)
      throw forgeErrors.FORGE_INVALID_ENV({ cause, name, problem: "must supply a PEM-encoded RSA private key that can sign a GitHub App JWT" })
    }
    return [undefined, { kind, auth: "app", user }]
  }
  catch (error) {
    if (forgeErrors.FORGE_MISSING_ENV.is(error) || forgeErrors.FORGE_INVALID_ENV.is(error)) return [error, undefined]
    throw error
  }
}
