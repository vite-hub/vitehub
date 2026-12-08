import type { RenameRow } from "./types.ts"

export const sourceRenames: readonly RenameRow[] = [
  { kind: "renamed-option", module: "source", call: "useSource", argument: 1, from: "abortSignal", to: "signal" },
  { kind: "tuple-result", module: "source", use: "useSource", receiver: "", methods: ["capabilities", "exists", "get", "items", "keys", "list", "meta", "read", "revision"] },
]
