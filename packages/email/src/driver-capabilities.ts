import { defineDriverCapabilities } from "@vite-hub/runtime/capabilities"

import type { EmailCapabilities } from "./capabilities.ts"

export const customEmailCapabilities: EmailCapabilities = defineDriverCapabilities("custom", {
  idempotencyKey: true,
  metadata: true,
  multipleRecipients: true,
  scheduledAt: true,
  tags: true,
})
