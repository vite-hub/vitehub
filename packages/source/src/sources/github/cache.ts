import { createHash } from "node:crypto"
import { createMemoryStorage } from "ocache"

import type { GitHubSourceOptions } from "./types.ts"
import type { SourceCacheOptions } from "../../core/types.ts"

export function normalizeGitHubCache(options: Pick<GitHubSourceOptions, "cache">): SourceCacheOptions | undefined {
  if (options.cache === false) return
  if (options.cache && typeof options.cache === "object") {
    return { maxAge: options.cache.maxAge }
  }
}

export function createGitHubCacheKey(input: {
  authScope: string
  ignore?: string | readonly string[]
  include?: string | string[]
  key?: string
  kind: string
  ref: string
  repo: string
  root: string
}) {
  return JSON.stringify([
    input.kind,
    input.repo,
    input.ref,
    input.root,
    input.include ?? null,
    input.ignore ?? null,
    input.authScope,
    input.key || "",
  ])
}

export function githubAuthenticationScope(token: string | undefined) {
  return token ? createHash("sha256").update(token).digest("hex") : "anonymous"
}

export function dedupeProviderPromise<TResult>(
  promises: Map<string, Promise<TResult>>,
  key: string,
  load: () => Promise<TResult>,
) {
  const promise = promises.get(key)
  if (promise) return promise
  const nextPromise = load().finally(() => {
    promises.delete(key)
  })
  promises.set(key, nextPromise)
  return nextPromise
}

export function defineCachedFunction<Args extends unknown[], Result>(
  load: (...args: Args) => Promise<Result>,
  options: SourceCacheOptions & { getKey: (...args: Args) => string, name: string },
) {
  const pending = new Map<string, Promise<Result>>()
  const storage = createMemoryStorage()
  const ttl = options.maxAge ?? 1

  return (...args: Args) => {
    const key = options.getKey(...args)
    return dedupeProviderPromise(pending, key, async () => {
      const cached = await storage.get<Result>(key)
      if (cached !== null) return cached

      const value = await resolveWithTimeout(load(...args))
      if (ttl > 0 && value !== undefined) await storage.set(key, value, { ttl })
      return value
    })
  }
}

function resolveWithTimeout<Result>(read: Promise<Result>) {
  return new Promise<Result>((resolve, reject) => {
    const timer = setTimeout(() => {
      const error = new Error("[ocache] Resolver timed out after 30s.")
      error.name = "TimeoutError"
      reject(error)
    }, 30_000)
    timer.unref?.()
    void read.then(resolve, reject).finally(() => clearTimeout(timer))
  })
}
