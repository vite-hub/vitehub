import type { RenameRow } from "./types.ts"

export const envRenames: readonly RenameRow[] = [
  { kind: "renamed-option", module: "env", call: "verifyWebhook", argument: 1, from: "toleranceSeconds", to: "tolerance" },
  { kind: "number-duration", module: "env", call: "verifyWebhook", argument: 1, option: "tolerance", unit: "s" },
  { kind: "number-duration", module: "env", call: "seal", argument: 2, option: "ttl", unit: "s" },
]
