import type { RenameRow } from "./types.ts"

export const kvRenames: readonly RenameRow[] = [
  { kind: "removed-export", module: "kv", name: "KVDriversWith", fix: "Read `kv.capabilities.<operation>` or `kv.store(name).capabilities.<operation>`, or import the flags of each driver from `@vite-hub/kv/capabilities`." },
  { kind: "removed-export", module: "kv", name: "KVDriverAtomicOperations", fix: "Import the flags of each driver from `@vite-hub/kv/capabilities`, or read `kv.capabilities`." },
  { kind: "removed-export", module: "kv", name: "KVAtomicOperation", fix: "Use `keyof KVCapabilities`." },
  { kind: "number-duration", module: "kv", call: "kv.increment", argument: 1, unit: "s", wrap: "ttl" },
  { kind: "number-duration", module: "kv", call: "kv.lock", argument: 1, option: "ttl", unit: "s" },
  { kind: "number-duration", module: "kv", call: "kv.lock", argument: 1, option: "wait", unit: "s" },
  { kind: "number-duration", module: "kv", call: "kv.set", argument: 2, option: "ttl", unit: "s" },
  { kind: "number-duration", module: "kv", call: "kv.setMany", argument: 1, option: "ttl", unit: "s" },
  { kind: "number-duration", module: "kv", call: "kv.setIfAbsent", argument: 2, option: "ttl", unit: "s" },
  { kind: "renamed-result-field", module: "kv", use: "kv", calls: ["list"], from: "keys", to: "items", fix: "Read `items`. Each item is `{ key, value?, metadata? }`, so pass `page.items.map(item => item.key)` where a list of key strings is needed, as in `kv.getMany()`." },
  { kind: "removed-export", module: "kv", name: "KVGetType", fix: "Pass `{ type: \"text\" }` or `{ type: \"bytes\" }` to `kv.get()`, or `{ schema }` to check the value." },
  { kind: "removed-export", module: "kv", name: "KVGetTypeMap", fix: "Use `KVReadType` for the read types, or `KVSchemaOutput<typeof schema>` for a schema." },
]
