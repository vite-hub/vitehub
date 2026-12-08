import { defineDriverCapabilities, inspectCapabilities } from "@vite-hub/runtime/capabilities"

/**
 * What the driver of Email can do. Read it from `email.capabilities` before you send an option that some drivers lack.
 * A send with an option whose flag is `false` returns `EMAIL_OPERATION_UNSUPPORTED` with the reason. `to`, `cc`, `bcc`,
 * `replyTo`, `headers`, `attachments`, and `unsubscribe` work on every driver.
 *
 * - `idempotencyKey`: `send({ idempotencyKey })` sends one message for each key. Resend keeps a key for 24 hours. Other drivers
 *   have it when the app has a Database, which keeps the key for one day.
 * - `metadata`: `send({ metadata })` keeps key and value pairs with the message.
 * - `multipleRecipients`: one message can have more than one recipient in `to`, `cc`, and `bcc` together.
 * - `delay`: `send({ delay })` sends the message after a duration, such as `"1h"`.
 * - `tags`: `send({ tags })` labels the message in the dashboard of the provider.
 */
export type EmailCapabilities = Readonly<{
  idempotencyKey: boolean
  metadata: boolean
  multipleRecipients: boolean
  delay: boolean
  tags: boolean
}>

const resendOnly = "Use the resend driver for this option."

export const resendCapabilities: EmailCapabilities = defineDriverCapabilities("resend", {
  idempotencyKey: true,
  metadata: true,
  multipleRecipients: true,
  delay: true,
  tags: true,
})

export const smtpCapabilities: EmailCapabilities = defineDriverCapabilities("smtp", {
  idempotencyKey: false,
  metadata: false,
  multipleRecipients: true,
  delay: false,
  tags: false,
}, {
  idempotencyKey: `SMTP has no idempotency key, so a retry can deliver the message twice. Add a Database to make idempotencyKey work, or use the resend driver.`,
  metadata: `SMTP has no field for metadata. ${resendOnly}`,
  delay: `SMTP sends at once and has no delayed delivery. ${resendOnly}`,
  tags: `SMTP has no field for tags. ${resendOnly}`,
})

export const cloudflareCapabilities: EmailCapabilities = defineDriverCapabilities("cloudflare", {
  idempotencyKey: false,
  metadata: false,
  multipleRecipients: true,
  delay: false,
  tags: false,
}, {
  idempotencyKey: `The Cloudflare Email binding has no idempotency key, so a retry can deliver the message twice. Add a Database to make idempotencyKey work, or use the resend driver.`,
  metadata: `The Cloudflare Email binding has no field for metadata. ${resendOnly}`,
  delay: `The Cloudflare Email binding sends at once and has no delayed delivery. ${resendOnly}`,
  tags: `The Cloudflare Email binding has no field for tags. ${resendOnly}`,
})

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

export const logCapabilities: EmailCapabilities = defineDriverCapabilities("log", {
  idempotencyKey: true,
  metadata: true,
  multipleRecipients: true,
  delay: true,
  tags: true,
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
