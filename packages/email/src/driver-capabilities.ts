import { defineDriverCapabilities, unavailableCapabilities } from "@vite-hub/runtime/capabilities"

import type { EmailCapabilities } from "./capabilities.ts"

export const customEmailCapabilities: EmailCapabilities = defineDriverCapabilities("custom", {
  idempotencyKey: true,
  metadata: true,
  multipleRecipients: true,
  delay: true,
  tags: true,
})

export const unresolvedEmailCapabilities: EmailCapabilities = unavailableCapabilities({
  idempotencyKey: false,
  metadata: false,
  multipleRecipients: false,
  delay: false,
  tags: false,
}, "The Email driver has not been resolved. Declare capabilities to make them available before the first send.")
