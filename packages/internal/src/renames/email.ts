import type { RenameRow } from "./types.ts"

export const emailRenames: readonly RenameRow[] = [
  { kind: "removed-export", module: "email", name: "emailOutboxRuntimeId", fix: "Import `emailOutboxRuntimeId` from `@vite-hub/email/runtime/console`, next to `listEmailOutbox()`." },
  { kind: "renamed-option", module: "email", call: "email.send", argument: 0, from: "scheduledAt", to: "delay" },
]
