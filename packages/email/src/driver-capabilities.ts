import { defineDriverCapabilities } from "@vite-hub/runtime/capabilities"

import type { EmailCapabilities } from "./capabilities.ts"

export const customEmailCapabilities: EmailCapabilities = defineDriverCapabilities("custom", {
  idempotencyKey: true,
  metadata: true,
  multipleRecipients: true,
  scheduledAt: true,
  tags: true,
})

const pending = "The Email driver has not been resolved. Declare capabilities to make them available before the first send."

export const unresolvedEmailCapabilities: EmailCapabilities = defineDriverCapabilities("custom", {
  idempotencyKey: false,
  metadata: false,
  multipleRecipients: false,
  scheduledAt: false,
  tags: false,
}, {
  idempotencyKey: pending,
  metadata: pending,
  multipleRecipients: pending,
  scheduledAt: pending,
  tags: pending,
})
