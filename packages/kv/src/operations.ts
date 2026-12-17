import { defineOperation } from "@vite-hub/internal/operations"
import * as v from "valibot"

import { kvDevMaximumListLimit } from "./results.ts"

import type { AnyOperation, OperationDefinition, OperationInit } from "@vite-hub/internal/operations"
import type { KVDevDeleteResult, KVDevGetResult, KVDevHasResult, KVDevListResult, KVDevSetResult } from "./runtime/operations.ts"

const runtime = () => import("./runtime/operations.ts")

const store = v.optional(v.pipe(v.string(), v.check(name => name.trim() !== "", "Name a store.")))
const key = v.string()

function defineKVOperation<Input, Output>(definition: Omit<OperationInit<Input, Output> & { name: string }, "section" | "user">): OperationDefinition<Input, Output> {
  return defineOperation({ ...definition, section: "kv", user: false })
}

const list = defineKVOperation<{ cursor?: string, limit?: number, prefix?: string, store?: string }, KVDevListResult>({
  description: "List the keys of a KV store, one page at a time.",
  input: v.object({
    cursor: v.optional(v.string()),
    limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(kvDevMaximumListLimit))),
    prefix: v.optional(v.string()),
    store,
  }),
  kind: "read",
  mcp: { catalog: true },
  name: "kv.list",
  run: async input => await (await runtime()).runKVOperation("list", input) as KVDevListResult,
})

const get = defineKVOperation<{ key: string, preview?: boolean, store?: string }, KVDevGetResult>({
  cli: { positional: ["key"] },
  description: "Read the value of one key. `preview` returns it as text of at most 256 KiB.",
  input: v.object({ key, preview: v.optional(v.boolean()), store }),
  kind: "read",
  mcp: { catalog: true },
  name: "kv.get",
  run: async input => await (await runtime()).runKVOperation("get", input) as KVDevGetResult,
})

const has = defineKVOperation<{ key: string, store?: string }, KVDevHasResult>({
  cli: { positional: ["key"] },
  description: "Check if a key exists.",
  input: v.object({ key, store }),
  kind: "read",
  mcp: { catalog: true },
  name: "kv.has",
  run: async input => await (await runtime()).runKVOperation("has", input) as KVDevHasResult,
})

const set = defineKVOperation<{ key: string, store?: string, ttl?: number, value: unknown }, KVDevSetResult>({
  cli: { positional: ["key", "value"] },
  description: "Write the value of one key. A string, or any JSON value.",
  input: v.object({ key, store, ttl: v.optional(v.pipe(v.number(), v.finite(), v.gtValue(0))), value: v.unknown() }),
  kind: "write",
  mcp: { catalog: true },
  http: { maxBytes: 4 * 1_024 * 1_024 },
  name: "kv.set",
  run: async input => await (await runtime()).runKVOperation("set", input) as KVDevSetResult,
  report: output => output.created ? `Created the key ${output.key} in the store ${output.store}.` : `Updated the key ${output.key} in the store ${output.store}.`,
})

const deleteKey = defineKVOperation<{ key: string, store?: string }, KVDevDeleteResult>({
  cli: { positional: ["key"] },
  description: "Delete one key. There is no operation that clears a store.",
  input: v.object({ key, store }),
  kind: "destructive",
  mcp: { catalog: true },
  name: "kv.delete",
  run: async input => await (await runtime()).runKVOperation("delete", input) as KVDevDeleteResult,
  report: output => output.deleted ? `Deleted the key ${output.key} from the store ${output.store}.` : `The key ${output.key} was not in the store ${output.store}.`,
})

/** The `kv.*` operations: list, get, has, set, and delete. The Console, `vitehub kv`, and agents run them. */
export const kvOperations: readonly AnyOperation[] = [list, get, has, set, deleteKey]

export type { KVDevDeleteResult, KVDevGetResult, KVDevHasResult, KVDevListResult, KVDevSetResult }

export { createStandaloneOperationHandler } from "@vite-hub/internal/operations-dev"
