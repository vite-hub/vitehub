import type { RenameRow } from "./types.ts"

export const emailRenames: readonly RenameRow[] = [
  { kind: "removed-export", module: "email", name: "emailOutboxRuntimeId", fix: "Import `emailOutboxRuntimeId` from `@vite-hub/email/runtime/console`, next to `listEmailOutbox()`." },
]
