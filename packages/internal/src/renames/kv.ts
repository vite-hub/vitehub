import type { RenameRow } from "./types.ts"

export const kvRenames: readonly RenameRow[] = [
  { kind: "removed-export", module: "kv", name: "KVDriversWith", fix: "Read `kv.capabilities.<operation>` or `kv.store(name).capabilities.<operation>`, or import the flags of each driver from `@vite-hub/kv/capabilities`." },
  { kind: "removed-export", module: "kv", name: "KVDriverAtomicOperations", fix: "Import the flags of each driver from `@vite-hub/kv/capabilities`, or read `kv.capabilities`." },
  { kind: "removed-export", module: "kv", name: "KVAtomicOperation", fix: "Use `keyof KVCapabilities`." },
  { kind: "number-duration", module: "kv", call: "kv.increment", argument: 1, unit: "s", wrap: "ttl" },
  { kind: "number-duration", module: "kv", call: "kv.lock", argument: 1, option: "ttl", unit: "s" },
  { kind: "number-duration", module: "kv", call: "kv.lock", argument: 1, option: "wait", unit: "s" },
]
