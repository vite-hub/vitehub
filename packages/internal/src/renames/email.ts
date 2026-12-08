import type { RenameRow } from "./types.ts"

export const emailRenames: readonly RenameRow[] = [
  { kind: "removed-export", module: "email", name: "emailOutboxRuntimeId", fix: "Import `emailOutboxRuntimeId` from `@vite-hub/email/runtime/console`, next to `listEmailOutbox()`." },
  { kind: "removed-option", module: "email", call: "email.send", name: "scheduledAt", fix: "Replace `scheduledAt: new Date(...)` with `delay`, a duration such as `\"1h\"`. Only the resend driver supports `delay`." },
]
