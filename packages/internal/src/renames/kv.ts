import type { RenameRow } from "./types.ts"

export const kvRenames: readonly RenameRow[] = [
  { kind: "removed-export", module: "kv", name: "KVDriversWith", fix: "Read `kv.capabilities.<operation>` or `kv.store(name).capabilities.<operation>`, or import the flags of each driver from `@vite-hub/kv/capabilities`." },
  { kind: "removed-export", module: "kv", name: "KVDriverAtomicOperations", fix: "Import the flags of each driver from `@vite-hub/kv/capabilities`, or read `kv.capabilities`." },
  { kind: "removed-export", module: "kv", name: "KVAtomicOperation", fix: "Use `keyof KVCapabilities`." },
]
