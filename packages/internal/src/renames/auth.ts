import type { RenameRow } from "./types.ts"

export const authRenames: readonly RenameRow[] = [
  { kind: "tuple-result", module: "auth/server", use: "checkCaller" },
]
