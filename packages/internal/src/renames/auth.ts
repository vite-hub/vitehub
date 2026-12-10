import type { RenameRow } from "./types.ts"

export const requireCallerRewrite = { module: "auth/server", from: "requireCaller", to: "checkCaller" } as const

export const authRenames: readonly RenameRow[] = [
  { kind: "tuple-result", module: "auth/server", use: "checkCaller" },
]
