/**
 * The PostHog driver. It sends each message with the transactional email API of PostHog, which queues the message
 * and returns its id. PostHog groups sends under a template key: the driver uses the name of the ViteHub template,
 * or the `templateKey` option for a message without one. A file goes to the storage of PostHog before the send, so
 * a failed upload sends nothing. The driver does not read the delivery status.
 */
import { posthogCapabilities } from "../capabilities.ts"
import { emailProviderError, isEmailProviderError } from "../provider.ts"
import { isString, parseRecord, requestText, validateIdempotencyKey } from "./http.ts"
import { addresses, addressValue, applyUnsubscribe, formatAddress, requiredOption, validateAddresses, validateAttachments } from "./shared.ts"
import { isRecordOrFunction as isRecord } from "@vite-hub/internal/object"
import { parseDelay } from "@vite-hub/runtime/duration"

import type { EmailAddressList, EmailAttachment, EmailDriver, EmailDriverContext, EmailMessage, EmailProviderError, EmailProviderErrorCode } from "../types.ts"

export interface PosthogEmailDriverOptions {
  /** A project secret API key with the Transactional email scope set to Write. It starts with `phs_`. */
  apiKey: string
  /**
   * The PostHog host where you log in, such as `https://eu.posthog.com`.
   * @default "https://us.posthog.com"
   */
  endpoint?: string
  /**
   * The template key of a message that has no ViteHub template. Letters, digits, `-`, and `_`.
   * @default "email"
   */
  templateKey?: string
  fetch?: typeof fetch
}

interface Connection {
  apiKey: string
  endpoint: string
  fetch: typeof fetch
}

const provider = { driver: "posthog", label: "PostHog" }
const templateKeyPattern = /^[\w-]{1,256}$/

function responseError(response: Response, body: Record<string, unknown>, retryable: boolean, cause: unknown = body): EmailProviderError {
  const { status } = response
  const quota = body.code === "quota_limited" ? "monthly" : body.code === "upload_quota_exceeded" ? "daily" : undefined
  const code: EmailProviderErrorCode = status === 401 || status === 403
    ? "AUTH"
    : status === 408
      ? "TIMEOUT"
      : status === 429
        ? "RATE_LIMIT"
        : status >= 500
          ? "NETWORK"
          : "PROVIDER"
  return emailProviderError("posthog", code, isString(body.detail) ? body.detail : isString(body.code) ? body.code : `HTTP ${status}`, {
    cause,
    quota,
    retryable: (code === "RATE_LIMIT" && !quota)
      || body.code === "idempotency_key_in_flight"
      || ((code === "TIMEOUT" || code === "NETWORK") && retryable),
    status,
  })
}

async function post(connection: Connection, path: string, body: string, context: EmailDriverContext, retryable: boolean, idempotencyKey?: string) {
  const [failure, reply] = await requestText(provider, {
    fetch: connection.fetch,
    init: {
      body,
      headers: {
        "authorization": `Bearer ${connection.apiKey}`,
        "content-type": "application/json",
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
      },
      method: "POST",
    },
    retryable,
    signal: context.signal,
    unreadable: (response, cause) => responseError(response, {}, retryable, cause),
    url: `${connection.endpoint}${path}`,
  })
  if (failure) throw failure
  const fields = parseRecord(reply.text)
  if (!reply.response.ok) throw responseError(reply.response, fields, retryable)
  return fields
}

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
  return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("")
}

async function uploadAttachments(connection: Connection, attachments: readonly EmailAttachment[], context: EmailDriverContext): Promise<Record<string, unknown>[]> {
  const files = await Promise.all(attachments.map(async (attachment) => {
    const bytes = typeof attachment.content === "string" ? new TextEncoder().encode(attachment.content) : new Uint8Array(attachment.content)
    return { attachment, bytes, sha256: await sha256(bytes) }
  }))
  const answer = await post(connection, "/api/messaging/attachments/uploads/", JSON.stringify({
    files: files.map(file => ({ sha256: file.sha256, size: file.bytes.byteLength })),
  }), context, true)
  const slots = Array.isArray(answer.files) ? answer.files.filter(isRecord) : []
  for (const file of files) {
    const slot = slots.find(slot => slot.sha256 === file.sha256)
    if (slot?.status === "present") continue
    if (slot?.status !== "upload" || !isString(slot.url) || !isRecord(slot.headers)) {
      throw emailProviderError("posthog", "PROVIDER", "PostHog did not tell where to upload an attachment.", { retryable: true })
    }
    const [failure, reply] = await requestText(provider, {
      fetch: connection.fetch,
      init: { body: file.bytes, headers: Object.fromEntries(Object.entries(slot.headers).map(([name, value]) => [name, String(value)])), method: "PUT", redirect: "manual" },
      retryable: true,
      signal: context.signal,
      unreadable: (response, cause) => responseError(response, {}, true, cause),
      url: slot.url,
    })
    if (failure) throw failure
    if (!reply.response.ok) {
      throw emailProviderError("posthog", "NETWORK", `PostHog file storage answered HTTP ${reply.response.status} to the upload of ${file.attachment.filename}. No email was sent.`, { retryable: true, status: reply.response.status })
    }
  }
  return files.map(({ attachment, sha256 }) => ({
    ...(attachment.cid ? { content_id: attachment.cid } : {}),
    ...(attachment.contentType ? { content_type: attachment.contentType } : {}),
    filename: attachment.filename,
    sha256,
  }))
}

function bareAddresses(list: EmailAddressList | undefined): string[] {
  return list === undefined ? [] : addresses(list).map(address => addressValue(address).email)
}

function payload(message: EmailMessage, templateKey: string): Record<string, unknown> {
  validateAddresses("posthog", message)
  const from = addresses(message.from)[0]
  if (!from) throw emailProviderError("posthog", "INVALID_OPTIONS", "from is required.")
  const to = bareAddresses(message.to)
  if (to.length !== 1) {
    throw emailProviderError("posthog", "INVALID_OPTIONS", "PostHog sends a message to one `to` recipient. Send one message for each recipient.")
  }
  const bcc = bareAddresses(message.bcc)
  const cc = bareAddresses(message.cc)
  const replyTo = message.replyTo === undefined ? [] : addresses(message.replyTo).map(formatAddress)
  return {
    ...(bcc.length > 0 ? { bcc } : {}),
    ...(cc.length > 0 ? { cc } : {}),
    from: formatAddress(from),
    ...(message.headers ? { headers: message.headers } : {}),
    ...(message.html !== undefined ? { html: message.html } : {}),
    ...(replyTo.length > 0 ? { reply_to: replyTo } : {}),
    ...(message.delay !== undefined
      ? { scheduled_at: new Date(Date.now() + parseDelay(message.delay, { option: "delay" })).toISOString() }
      : {}),
    subject: message.subject,
    ...(message.tags?.length ? { tags: Object.fromEntries(message.tags.map(tag => [tag.name, tag.value])) } : {}),
    template_key: templateKey,
    ...(message.text !== undefined ? { text: message.text } : {}),
    to: to[0],
  }
}

function readEndpoint(value = "https://us.posthog.com"): string {
  const url = URL.canParse(value) ? new URL(value) : undefined
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password || url.search || url.hash) {
    throw emailProviderError("posthog", "NOT_CONFIGURED", "endpoint must be a valid HTTP or HTTPS URL, such as \"https://eu.posthog.com\".")
  }
  return url.href.replace(/\/+$/, "")
}

export { posthogCapabilities as capabilities } from "../capabilities.ts"

export default function posthogEmailDriver(options: PosthogEmailDriverOptions): EmailDriver {
  requiredOption("posthog", options?.apiKey, "apiKey")
  const { apiKey, templateKey = "email" } = options
  if (!isString(apiKey) || !/^phs_[!-~]+$/.test(apiKey)) {
    throw emailProviderError("posthog", "NOT_CONFIGURED", "apiKey must be a project secret API key that starts with 'phs_'.")
  }
  if (!isString(templateKey) || !templateKeyPattern.test(templateKey)) {
    throw emailProviderError("posthog", "NOT_CONFIGURED", "templateKey must have 1 to 256 letters, digits, `-`, or `_`.")
  }
  const request = options.fetch ?? globalThis.fetch
  if (typeof request !== "function") throw emailProviderError("posthog", "NOT_CONFIGURED", "fetch is unavailable.")
  const connection: Connection = { apiKey, endpoint: readEndpoint(options.endpoint), fetch: request }
  return {
    capabilities: posthogCapabilities,
    name: "posthog",
    async send(original, context) {
      try {
        const message = applyUnsubscribe(original, "posthog")
        validateAttachments("posthog", message)
        const idempotencyKey = validateIdempotencyKey("posthog", message.idempotencyKey, 255)
        if (idempotencyKey !== undefined && message.delay !== undefined) {
          throw emailProviderError("posthog", "INVALID_OPTIONS", "PostHog rejects a reused idempotencyKey when the request changes, and delay sets a new send time on each call. Send with idempotencyKey or with delay, not both.")
        }
        const template = isString(context.meta.template) ? context.meta.template.replaceAll(/[^\w-]/g, "-") : undefined
        const body = payload(message, template && templateKeyPattern.test(template) ? template : templateKey)
        if (message.attachments?.length) body.attachments = await uploadAttachments(connection, message.attachments, context)
        const reply = await post(connection, "/api/messaging/send/email/", JSON.stringify(body), context, idempotencyKey !== undefined, idempotencyKey)
        return isString(reply.message_id) && reply.message_id.trim() !== ""
          ? [undefined, { at: new Date(), driver: "posthog", id: reply.message_id, provider: reply }]
          : [emailProviderError("posthog", "PROVIDER", "PostHog returned no message id."), undefined]
      }
      catch (cause) {
        if (isEmailProviderError(cause)) return [cause, undefined]
        return [emailProviderError("posthog", "INVALID_OPTIONS", "PostHog payload is invalid.", { cause }), undefined]
      }
    },
  }
}
