import type { EmailCapabilities } from "./capabilities.ts"
import { defineDriverCapabilities, inspectCapabilities } from "@vite-hub/runtime/capabilities"

const resendOnly = "Use the resend driver for this option."

export const cloudflareRawCapabilities: EmailCapabilities = defineDriverCapabilities("cloudflare", {
  idempotencyKey: false,
  metadata: false,
  multipleRecipients: false,
  delay: false,
  tags: false,
}, {
  idempotencyKey: `The Cloudflare Email binding has no idempotency key, so a retry can deliver the message twice. Add a Database to make idempotencyKey work, or use the resend driver.`,
  metadata: `The Cloudflare Email binding has no field for metadata. ${resendOnly}`,
  multipleRecipients: "A raw EmailMessage takes one envelope recipient. Remove the `EmailMessage` option to send with the structured builder.",
  delay: `The Cloudflare Email binding sends at once and has no delayed delivery. ${resendOnly}`,
  tags: `The Cloudflare Email binding has no field for tags. ${resendOnly}`,
})

export function withStoredIdempotency(capabilities: EmailCapabilities): EmailCapabilities {
  if (capabilities.idempotencyKey) return capabilities
  const report = inspectCapabilities(capabilities)
  const reasons = report?.reasons ?? {}
  return defineDriverCapabilities(report?.driver ?? "custom", { ...capabilities, idempotencyKey: true }, {
    delay: reasons.delay ?? "",
    idempotencyKey: "",
    metadata: reasons.metadata ?? "",
    multipleRecipients: reasons.multipleRecipients ?? "",
    tags: reasons.tags ?? "",
  })
}
