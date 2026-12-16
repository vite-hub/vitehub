import { defineOperation } from "@vite-hub/internal/operations"
import * as v from "valibot"

import { cacheMaximumListLimit } from "./entries.ts"

import type { AnyOperation, OperationDefinition, OperationInit } from "@vite-hub/internal/operations"

const runtime = () => import("./runtime.ts")

function defineCacheOperation<const Name extends string, Input, Output>(definition: Omit<OperationInit<Input, Output>, "section" | "user"> & { name: Name }): OperationDefinition<Input, Output, Name> {
  return defineOperation({ ...definition, mcp: { catalog: true }, section: "cache", user: false })
}

const key = v.pipe(v.string(), v.minLength(1))

const list = defineCacheOperation({
  description: "List the entries of Nitro's cache, one page at a time, with group, name, size, and expiry. `prefix` matches the start of the key.",
  input: v.strictObject({
    cursor: v.optional(v.string()),
    limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(cacheMaximumListLimit))),
    prefix: v.optional(v.string()),
  }),
  kind: "read",
  name: "cache.list",
  run: async input => (await runtime()).listCache(input),
})

const get = defineCacheOperation({
  cli: { positional: ["key"] },
  description: "Read one entry of Nitro's cache with its value as JSON text of at most 256 KiB.",
  input: v.strictObject({ key }),
  kind: "read",
  name: "cache.get",
  run: async input => (await runtime()).getCache(input),
})

const deleteEntries = defineCacheOperation({
  cli: { positional: ["key"] },
  description: "Invalidate one entry of Nitro's cache by key, or at most 1,000 entries whose keys start with `prefix`. The app computes the value again on the next call.",
  input: v.strictObject({ key: v.optional(key), prefix: v.optional(key) }),
  kind: "destructive",
  name: "cache.delete",
  run: async input => (await runtime()).deleteCache(input),
  report: ({ deleted, key, more, prefix }) => key === undefined
    ? `Deleted ${deleted} cache entries that start with "${prefix}"${more ? ". More entries match" : ""}.`
    : deleted ? `Deleted the cache entry "${key}".` : `The cache has no entry "${key}".`,
})

/** The `cache.*` operations: list, get, and delete. The Console, `vitehub cache`, and agents run them. */
export const cacheOperations: readonly AnyOperation[] = [list, get, deleteEntries]
