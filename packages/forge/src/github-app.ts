import { createHash } from "node:crypto"

import type { ForgeProvider } from "forges"
import { forgeDiagnostics } from "./error-diagnostics.ts"
import { abortError, forgeErrorStatus, forgeResponseError, withSignal } from "./provider.ts"
import { isRecord } from "@vite-hub/internal/object"

export interface GitHubAppInstallationOptions {
  /** Bypass the cached repository installation lookup and query GitHub again. */
  refresh?: boolean
  signal?: AbortSignal
}

export interface GitHubAppCredentials {
  installationToken(
    installationId: number | string,
    options?: {
      refresh?: boolean
      signal?: AbortSignal
      /** Mint a new token when the cached one expires within this many milliseconds. Default 60000. */
      minLifetime?: number
    },
  ): Promise<{ token: string, expiresAt: Date }>
  /** GET /repos/{repository}/installation with the app JWT. */
  installation(repository: string, signal?: AbortSignal | GitHubAppInstallationOptions): Promise<number>
  /**
   * GET /app, and GET /users/{login} for the bot user's noreply `email`, the commit email that GitHub links to the
   * App. Cached per App: an App's identity does not change.
   */
  app(signal?: AbortSignal): Promise<{ id: number, slug: string, login: string, email: string }>
  /**
   * Every repository that the App's installations can access, from `GET /app/installations` and
   * `GET /installation/repositories`, all pages. Suspended installations are skipped.
   */
  repositories(signal?: AbortSignal): Promise<GitHubAppRepository[]>
  /**
   * Webhook deliveries of the App that failed since `since` (epoch milliseconds) and that no later
   * attempt delivered, oldest first, from `GET /app/hook/deliveries`. GitHub does not retry a failed
   * delivery by itself.
   */
  failedDeliveries(since: number, signal?: AbortSignal): Promise<GitHubAppDelivery[]>
  /** Asks GitHub to send a delivery again: `POST /app/hook/deliveries/{id}/attempts`. */
  redeliver(id: string, signal?: AbortSignal): Promise<void>
}

/** One webhook delivery of a GitHub App. */
export interface GitHubAppDelivery {
  /** A decimal string: delivery IDs are larger than `Number.MAX_SAFE_INTEGER`. */
  id: string
  /** Shared by every attempt of the same event; the receiver's `X-GitHub-Delivery`. */
  guid: string
  event: string
  action?: string
  deliveredAt: number
  statusCode: number
  /** Attempts of this `guid` in the listed window. */
  attempts: number
}

/** A repository that one App installation can access. */
export interface GitHubAppRepository {
  /** `owner/name`, as GitHub spells it. */
  repository: string
  installationId: number
  archived: boolean
}

export interface GitHubAppInput {
  appId: number | string
  privateKey: string
  baseUrl?: string
  fetch?: typeof fetch
  userAgent?: string
}

class LruCache<K, V> {
  private readonly entries = new Map<K, V>()
  private readonly limit: number

  constructor(limit: number) {
    this.limit = limit
  }

  get(key: K): V | undefined {
    const value = this.entries.get(key)
    if (value === undefined) return undefined
    this.entries.delete(key)
    this.entries.set(key, value)
    return value
  }

  set(key: K, value: V): void {
    if (this.entries.has(key)) this.entries.delete(key)
    this.entries.set(key, value)
    if (this.entries.size > this.limit) this.entries.delete(this.entries.keys().next().value!)
  }

  delete(key: K): void {
    this.entries.delete(key)
  }
}

interface InstallationToken {
  token: string
  expiresAt: number
}

interface CachedRepoInstallation {
  installationId: number
  expiresAt: number
}

interface RepoLookup {
  pending?: Promise<number>
}

interface TokenMint {
  minted: Promise<InstallationToken>
  waiters: number
  stop(reason: unknown): void
}

const appProviderLimit = 128
const installationCacheLimit = 2048
const repoInstallationTtlMs = 5 * 60_000
const repositoriesConcurrency = 8

const appProviders = new LruCache<string, Promise<ForgeProvider>>(appProviderLimit)
const appIdentities = new LruCache<string, ReturnType<typeof appIdentity>>(appProviderLimit)
const installationTokens = new LruCache<string, InstallationToken>(installationCacheLimit)
const repoLookups = new Map<string, RepoLookup>()
const repoInstallations = new LruCache<string, CachedRepoInstallation>(installationCacheLimit)
const tokenMints = new Map<string, TokenMint>()
const tokenGenerations = new Map<string, symbol>()
const credentialEvictors = new WeakMap<GitHubAppCredentials, (repository: string) => void>()

const fetchIds = new WeakMap<typeof fetch, number>()
let nextFetchId = 0

function fetchId(fetcher: typeof fetch | undefined): number {
  if (!fetcher) return 0
  let id = fetchIds.get(fetcher)
  if (id === undefined) {
    id = ++nextFetchId
    fetchIds.set(fetcher, id)
  }
  return id
}

function appProviderKey(input: GitHubAppInput): string {
  return createHash("sha256")
    .update(`${input.baseUrl || "https://api.github.com"}\0${input.appId}\0${input.privateKey}\0${input.userAgent ?? ""}\0${fetchId(input.fetch)}`)
    .digest("hex")
}

function appProvider(input: GitHubAppInput, key: string): Promise<ForgeProvider> {
  const cached = appProviders.get(key)
  if (cached) return cached
  const pending = import("forges/github").then(({ github }) => github({
    ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}),
    ...(input.fetch ? { fetch: input.fetch } : {}),
    userAgent: input.userAgent ?? "vitehub",
    auth: { type: "app" as const, appId: input.appId, privateKey: input.privateKey },
  }))
  pending.catch(() => {
    if (appProviders.get(key) === pending) appProviders.delete(key)
  })
  appProviders.set(key, pending)
  return pending
}

function isCacheEvictingStatus(status: number | undefined): boolean {
  return status === 401 || status === 403 || status === 404
}

function tokenMint(provider: ForgeProvider, tokenKey: string, installationId: string, refresh: boolean): TokenMint {
  const shared = !refresh && globalThis.navigator?.userAgent !== "Cloudflare-Workers"
  const existing = shared ? tokenMints.get(tokenKey) : undefined
  if (existing) return existing
  const generation = Symbol()
  tokenGenerations.set(tokenKey, generation)
  if (refresh) tokenMints.delete(tokenKey)
  const controller = new AbortController()
  let stopped = false
  const forget = () => {
    if (tokenGenerations.get(tokenKey) === generation) tokenGenerations.delete(tokenKey)
    if (tokenMints.get(tokenKey) === mint) tokenMints.delete(tokenKey)
  }
  const mint: TokenMint = {
    waiters: 0,
    minted: provider.request<{ token?: string, expires_at: string }>("POST", `/app/installations/${installationId}/access_tokens`, { signal: controller.signal })
      .then((response) => {
        if (!response.data.token) throw forgeResponseError("GitHub App installation token response did not include token.")
        const minted = { token: response.data.token, expiresAt: new Date(response.data.expires_at).getTime() }
        if (!stopped && tokenGenerations.get(tokenKey) === generation) installationTokens.set(tokenKey, minted)
        return minted
      }, (error: unknown) => {
        if (tokenGenerations.get(tokenKey) === generation && isCacheEvictingStatus(forgeErrorStatus(error))) installationTokens.delete(tokenKey)
        throw error
      })
      .finally(forget),
    stop(reason) {
      stopped = true
      forget()
      controller.abort(reason)
    },
  }
  if (shared) tokenMints.set(tokenKey, mint)
  return mint
}

async function joinTokenMint(mint: TokenMint, signal: AbortSignal | undefined): Promise<InstallationToken> {
  mint.waiters++
  try {
    return await withSignal(mint.minted, signal)
  }
  finally {
    mint.waiters--
    if (!mint.waiters && signal?.aborted) mint.stop(signal.reason)
  }
}

function positiveId(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

async function appIdentity(input: GitHubAppInput, key: string) {
  const provider = await appProvider(input, key)
  const response = await provider.request<unknown>("GET", "/app")
  const id = positiveId(isRecord(response.data) ? response.data.id : undefined)
  const slug = isRecord(response.data) && typeof response.data.slug === "string" ? response.data.slug : undefined
  if (!id) throw forgeResponseError("GitHub App metadata did not include an ID.")
  if (!slug) throw forgeResponseError("GitHub App response did not include a slug.")
  const login = `${slug}[bot]`
  const { github } = await import("forges/github")
  const userId = await github({ ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}), ...(input.fetch ? { fetch: input.fetch } : {}), userAgent: input.userAgent ?? "vitehub" })
    .request<unknown>("GET", `/users/${encodeURIComponent(login)}`)
    .then(user => positiveId(isRecord(user.data) ? user.data.id : undefined), () => undefined)
  return { verified: userId !== undefined, identity: { id, slug, login, email: userId ? `${userId}+${login}@users.noreply.github.com` : `${login}@users.noreply.github.com` } }
}

function isAbortSignal(value: AbortSignal | GitHubAppInstallationOptions | undefined): value is AbortSignal {
  return value !== undefined && "aborted" in value
}

export function evictGitHubAppRepositoryInstallation(credentials: GitHubAppCredentials, repository: string): void {
  credentialEvictors.get(credentials)?.(repository)
}

/**
 * GitHub App credentials. One App JWT provider is shared per API base, App, private key, user agent,
 * and fetch function, while repository installation lookups and installation tokens use bounded LRU caches.
 */
export function githubAppCredentials(input: GitHubAppInput): GitHubAppCredentials {
  const key = appProviderKey(input)
  const repoCacheKey = (repository: string) => `${key}\0${repository.toLowerCase()}`

  async function lookupInstallation(repository: string, cacheKey: string, lookup: RepoLookup, signal?: AbortSignal) {
    const path = `/repos/${repository}/installation`
    try {
      const provider = await withSignal(appProvider(input, key), signal)
      const response = await provider.request<unknown>("GET", path, { signal })
      const id = positiveId(isRecord(response.data) ? response.data.id : undefined)
      if (!id) throw forgeDiagnostics.FORGE_R0001({ message: `GitHub App is not installed for ${repository}.` })
      if (repoLookups.get(cacheKey) === lookup) repoInstallations.set(cacheKey, { installationId: id, expiresAt: Date.now() + repoInstallationTtlMs })
      return id
    }
    catch (error) {
      if (signal?.aborted) throw abortError(signal)
      const status = forgeErrorStatus(error)
      if (repoLookups.get(cacheKey) === lookup && isCacheEvictingStatus(status)) repoInstallations.delete(cacheKey)
      if (status === undefined) throw error
      throw forgeDiagnostics.FORGE_R0001({ message: `GitHub App request ${path} failed with ${status}.`, cause: error })
    }
    finally {
      if (repoLookups.get(cacheKey) === lookup) repoLookups.delete(cacheKey)
    }
  }

  const credentials: GitHubAppCredentials = {
    async installationToken(installationId, options = {}) {
      if (options.signal?.aborted) throw abortError(options.signal)
      const id = String(installationId)
      const tokenKey = `${key}\0${id}`
      if (options.refresh) installationTokens.delete(tokenKey)
      else {
        const cached = installationTokens.get(tokenKey)
        if (cached && cached.expiresAt > Date.now() + Math.max(options.minLifetime ?? 0, 60_000)) {
          return { token: cached.token, expiresAt: new Date(cached.expiresAt) }
        }
      }
      const provider = await withSignal(appProvider(input, key), options.signal)
      const minted = await joinTokenMint(tokenMint(provider, tokenKey, id, Boolean(options.refresh)), options.signal)
      return { token: minted.token, expiresAt: new Date(minted.expiresAt) }
    },
    async installation(repository, signalOrOptions) {
      const signal = isAbortSignal(signalOrOptions) ? signalOrOptions : signalOrOptions?.signal
      if (signal?.aborted) throw abortError(signal)
      const refresh = isAbortSignal(signalOrOptions) ? false : Boolean(signalOrOptions?.refresh)
      const cacheKey = repoCacheKey(repository)
      if (refresh) repoInstallations.delete(cacheKey)
      else {
        const cached = repoInstallations.get(cacheKey)
        if (cached && cached.expiresAt > Date.now()) return cached.installationId
        if (cached) repoInstallations.delete(cacheKey)
      }
      const shared = !refresh && !signal && globalThis.navigator?.userAgent !== "Cloudflare-Workers"
      const existing = shared ? repoLookups.get(cacheKey)?.pending : undefined
      if (existing) return existing
      const lookup: RepoLookup = {}
      repoLookups.set(cacheKey, lookup)
      const pending = lookupInstallation(repository, cacheKey, lookup, signal)
      if (shared) lookup.pending = pending
      return pending
    },
    async app(signal) {
      let pending = appIdentities.get(key)
      if (!pending) {
        const lookup = appIdentity(input, key)
        const evict = () => {
          if (appIdentities.get(key) === lookup) appIdentities.delete(key)
        }
        void lookup.then(({ verified }) => { if (!verified) evict() }, evict)
        appIdentities.set(key, lookup)
        pending = lookup
      }
      return (await withSignal(pending, signal)).identity
    },
    async repositories(signal) {
      const provider = await withSignal(appProvider(input, key), signal)
      const active: Array<{ installation: Awaited<ReturnType<typeof provider.installations.list>> extends AsyncIterable<infer T> ? T : never, installationId: number }> = []
      for await (const installation of provider.installations.list({ perPage: 100, signal })) {
        const installationId = positiveId(Number(installation.id))
        if (!installationId || (isRecord(installation.raw) && installation.raw.suspended_at)) continue
        active.push({ installation, installationId })
      }
      const batches: GitHubAppRepository[][] = Array.from({ length: active.length }, () => [])
      let cursor = 0
      const workers = Math.min(repositoriesConcurrency, active.length)
      await Promise.all(Array.from({ length: workers }, async () => {
        while (cursor < active.length) {
          if (signal?.aborted) throw abortError(signal)
          const index = cursor++
          const { installation, installationId } = active[index]!
          const batch = batches[index]!
          for await (const repo of provider.installations.repos(installation, { perPage: 100, signal })) {
            batch.push({ repository: `${repo.ref.owner}/${repo.ref.name}`, installationId, archived: repo.isArchived })
          }
        }
      }))
      return batches.flat()
    },
    async failedDeliveries(since, signal) {
      const provider = await withSignal(appProvider(input, key), signal)
      const attempts: GitHubAppDelivery[] = []
      let cursor: string | undefined
      for (let page = 0; page < 200; page++) {
        const response = await provider.request("GET", "/app/hook/deliveries", { query: { per_page: 100, ...cursor ? { cursor } : {} }, signal, raw: true })
        const data: unknown = JSON.parse((await new Response(response.body).text()).replace(/"id":\s*(\d+)/g, '"id":"$1"'))
        const items = Array.isArray(data) ? data.flatMap(delivery) : []
        attempts.push(...items)
        cursor = /[?&]cursor=([^&>]+)[^>]*>;\s*rel="next"/.exec(response.headers.get("link") ?? "")?.[1]
        if (!cursor || !items.length || items.at(-1)!.deliveredAt < since) break
      }
      const recent = attempts.filter(item => item.deliveredAt >= since)
      const delivered = new Set(recent.filter(item => item.statusCode >= 200 && item.statusCode < 300).map(item => item.guid))
      const failed = new Map<string, GitHubAppDelivery>()
      for (const item of recent) {
        if (delivered.has(item.guid)) continue
        const seen = failed.get(item.guid)
        failed.set(item.guid, seen ? { ...seen.deliveredAt > item.deliveredAt ? seen : item, attempts: seen.attempts + 1 } : item)
      }
      return [...failed.values()].sort((a, b) => a.deliveredAt - b.deliveredAt)
    },
    async redeliver(id, signal) {
      const provider = await withSignal(appProvider(input, key), signal)
      await provider.request("POST", `/app/hook/deliveries/${id}/attempts`, { signal })
    },
  }
  credentialEvictors.set(credentials, repository => {
    const cacheKey = repoCacheKey(repository)
    repoLookups.delete(cacheKey)
    repoInstallations.delete(cacheKey)
  })
  return credentials
}

function delivery(value: unknown): GitHubAppDelivery[] {
  if (!isRecord(value)) return []
  const id = typeof value.id === "string" && /^[1-9]\d*$/.test(value.id) ? value.id : undefined
  const deliveredAt = typeof value.delivered_at === "string" ? Date.parse(value.delivered_at) : Number.NaN
  if (!id || typeof value.guid !== "string" || typeof value.event !== "string" || typeof value.status_code !== "number" || Number.isNaN(deliveredAt)) return []
  return [{ id, guid: value.guid, event: value.event, ...typeof value.action === "string" ? { action: value.action } : {}, deliveredAt, statusCode: value.status_code, attempts: 1 }]
}

/** Read a GitHub App private key from an inline value or a file path. Escaped "\\n" becomes a newline. */
export async function readGitHubAppPrivateKey(inline: string | undefined, path: string | undefined): Promise<string | undefined> {
  const value = inline?.trim()
  if (value) return value.replace(/\\n/g, "\n")
  if (!path) return undefined
  const { readFile } = await import(/* @vite-ignore */ "node:fs/promises")
  const file = (await readFile(path, "utf8")).trim()
  return file ? file.replace(/\\n/g, "\n") : undefined
}
