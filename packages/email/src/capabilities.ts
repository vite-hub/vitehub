import { defineDriverCapabilities } from "@vite-hub/runtime/capabilities"

/**
 * What the driver of Email can do. Read it from `email.capabilities` before you send an option that some drivers lack.
 * A send with an option whose flag is `false` returns `EMAIL_OPERATION_UNSUPPORTED` with the reason. `to`, `cc`, `bcc`,
 * `replyTo`, `headers`, `attachments`, and `unsubscribe` work on every driver.
 *
 * - `idempotencyKey`: `send({ idempotencyKey })` sends one message for each key. Resend keeps a key for 24 hours.
 * - `metadata`: `send({ metadata })` keeps key and value pairs with the message.
 * - `multipleRecipients`: one message can have more than one recipient in `to`, `cc`, and `bcc` together.
 * - `scheduledAt`: `send({ scheduledAt })` sends the message at a later time.
 * - `tags`: `send({ tags })` labels the message in the dashboard of the provider.
 */
export type EmailCapabilities = Readonly<{
  idempotencyKey: boolean
  metadata: boolean
  multipleRecipients: boolean
  scheduledAt: boolean
  tags: boolean
}>

const resendOnly = "Use the resend driver for this option."

export const resendCapabilities: EmailCapabilities = defineDriverCapabilities("resend", {
  idempotencyKey: true,
  metadata: true,
  multipleRecipients: true,
  scheduledAt: true,
  tags: true,
})

export const smtpCapabilities: EmailCapabilities = defineDriverCapabilities("smtp", {
  idempotencyKey: false,
  metadata: false,
  multipleRecipients: true,
  scheduledAt: false,
  tags: false,
}, {
  idempotencyKey: `SMTP has no idempotency key, so a retry can deliver the message twice. ${resendOnly}`,
  metadata: `SMTP has no field for metadata. ${resendOnly}`,
  scheduledAt: `SMTP sends at once and has no scheduled delivery. ${resendOnly}`,
  tags: `SMTP has no field for tags. ${resendOnly}`,
})

export const cloudflareCapabilities: EmailCapabilities = defineDriverCapabilities("cloudflare", {
  idempotencyKey: false,
  metadata: false,
  multipleRecipients: true,
  scheduledAt: false,
  tags: false,
}, {
  idempotencyKey: `The Cloudflare Email binding has no idempotency key, so a retry can deliver the message twice. ${resendOnly}`,
  metadata: `The Cloudflare Email binding has no field for metadata. ${resendOnly}`,
  scheduledAt: `The Cloudflare Email binding sends at once and has no scheduled delivery. ${resendOnly}`,
  tags: `The Cloudflare Email binding has no field for tags. ${resendOnly}`,
})

export const cloudflareRawCapabilities: EmailCapabilities = defineDriverCapabilities("cloudflare", {
  idempotencyKey: false,
  metadata: false,
  multipleRecipients: false,
  scheduledAt: false,
  tags: false,
}, {
  idempotencyKey: `The Cloudflare Email binding has no idempotency key, so a retry can deliver the message twice. ${resendOnly}`,
  metadata: `The Cloudflare Email binding has no field for metadata. ${resendOnly}`,
  multipleRecipients: "A raw EmailMessage takes one envelope recipient. Remove the `EmailMessage` option to send with the structured builder.",
  scheduledAt: `The Cloudflare Email binding sends at once and has no scheduled delivery. ${resendOnly}`,
  tags: `The Cloudflare Email binding has no field for tags. ${resendOnly}`,
})

export const logCapabilities: EmailCapabilities = defineDriverCapabilities("log", {
  idempotencyKey: true,
  metadata: true,
  multipleRecipients: true,
  scheduledAt: true,
  tags: true,
})
