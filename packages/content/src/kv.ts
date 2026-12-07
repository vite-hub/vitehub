import type { Duration } from "@vite-hub/runtime"

/** The part of a ViteHub KV store that Content uses, such as `kv` from `@vite-hub/kv`. */
export interface ContentKV {
  get(key: string): Promise<readonly [unknown, unknown]>
  set<T>(key: string, value: T, options?: { ttl?: Duration }): Promise<readonly [unknown, unknown]>
}

/** Reads a value that Content wrote under `key`, as the type it wrote. */
export async function readContentKV<T>(store: ContentKV, key: string): Promise<readonly [unknown, T | null | undefined]> {
  const [error, value] = await store.get(key)
  return [error, value as T | null | undefined]
}

let installedKV: ContentKV | undefined
let installedBuild: string | undefined

/**
 * Give Content the KV store that keeps the heads of `github()` Sources and the GitHub answers of a GitHub Workspace
 * store. When the app enables ViteHub KV, the build calls it at the top of `server/content.ts`; you do not call it
 * yourself. Without it, no Source is live, and each server instance reads the repository again after it starts.
 */
export function registerContentKV(store: ContentKV | undefined, build?: string): void {
  installedKV = store
  installedBuild = build
}

export function contentKV(): ContentKV | undefined {
  return installedKV
}

export function contentKVBuild(): string | undefined {
  return installedBuild
}
