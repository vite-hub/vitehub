import type { Duration, Result, ResultError, RetryableError } from "@vite-hub/runtime"
import type { EmailCapabilities } from "./capabilities.ts"

export type MaybePromise<T> = T | Promise<T>

export interface EmailAddressValue {
  email: string
  name?: string
}

export type EmailAddress = string | EmailAddressValue
export type EmailAddressList = EmailAddress | readonly EmailAddress[]

export interface EmailAttachment {
  filename: string
  content: string | Uint8Array
  contentType?: string
  disposition?: "attachment" | "inline"
  cid?: string
}

export interface EmailTag {
  name: string
  value: string
}

export interface EmailUnsubscribeOptions {
  url?: string
  mailto?: string
  oneClick?: boolean
}

/** The body of a message. Each message has `text`, `html`, or both. Render templates to these strings before you send. */
export type EmailBody =
  | { text: string, html?: string }
  | { html: string, text?: string }

/** The fields of a message other than its body. */
export interface EmailEnvelope {
  from: EmailAddress
  to: EmailAddressList
  cc?: EmailAddressList
  bcc?: EmailAddressList
  replyTo?: EmailAddressList
  subject: string
  headers?: Record<string, string>
  attachments?: readonly EmailAttachment[]
  tags?: readonly EmailTag[]
  /** Sends one message for each key. Native on Resend. With a Database, other drivers keep the key for one day. */
  idempotencyKey?: string
  /** Sends the message after this time, such as `"1h"`. Native on Resend, which accepts up to 30 days. */
  delay?: Duration
  unsubscribe?: EmailUnsubscribeOptions
  metadata?: Record<string, string>
}

/**
 * A message that ViteHub Email sends. The Resend and PostHog drivers send `tags` and `delay`, and only the Resend driver sends `metadata`.
 * `idempotencyKey` works on every driver when the app has a Database. Read `email.capabilities` to see what the driver
 * accepts.
 */
export type EmailMessage = EmailBody & EmailEnvelope

/**
 * What every Email template returns. `subject` is set when the template has one, such as `subject:` frontmatter in
 * Markdown.
 */
export interface RenderedEmail {
  subject?: string
  html: string
  text: string
}

/**
 * The templates under `server/emails`, by name. `.vitehub/types/email-templates.d.ts` adds each template with the
 * `data` type that it reads, and `subject: true` when the template sets its own subject.
 */
export interface EmailTemplateRegistry {}

/** The name of a template under `server/emails`, for example `welcome` or `monthly/recap`. */
export type EmailTemplateName = Extract<keyof EmailTemplateRegistry, string>

interface EmailTemplateEntry {
  data: unknown
  subject: boolean
}

type EmailTemplateEntryOf<TName extends EmailTemplateName> = EmailTemplateRegistry[TName] extends EmailTemplateEntry
  ? EmailTemplateRegistry[TName]
  : never

type EmailTemplateData<TData> = {} extends TData
  ? { data?: TData }
  : { data: TData }

type EmailTemplateSubject<TSubject extends boolean> = TSubject extends true
  ? { subject?: string }
  : { subject: string }

/**
 * A message whose body `email.send()` renders from a template under `server/emails`. `subject` overrides the subject
 * of the template, and is required when the template has none.
 */
export type EmailTemplateMessage<TName extends EmailTemplateName = EmailTemplateName> = {
  [TTemplate in TName]: Omit<EmailEnvelope, "subject">
    & EmailTemplateData<EmailTemplateEntryOf<TTemplate>["data"]>
    & EmailTemplateSubject<EmailTemplateEntryOf<TTemplate>["subject"]>
    & {
      template: TTemplate
      html?: never
      text?: never
    }
}[TName]

/** What `email.send()` takes: a message with a body, or a template name and its `data`. */
export type EmailSendMessage = (EmailMessage & { template?: undefined }) | EmailTemplateMessage

/**
 * `NOT_CONFIGURED` marks invalid driver options, for example a missing API key. `INVALID_OPTIONS` marks a message
 * that the driver cannot send.
 */
export type EmailProviderErrorCode =
  | "INVALID_OPTIONS"
  | "NOT_CONFIGURED"
  | "NETWORK"
  | "AUTH"
  | "RATE_LIMIT"
  | "TIMEOUT"
  | "PROVIDER"
  | "UNSUPPORTED"
  | "CANCELLED"

export interface EmailProviderError extends Error {
  code: EmailProviderErrorCode
  driver: string
  quota?: "daily" | "monthly"
  retryable?: boolean
  status?: number
}

export interface EmailProviderResult {
  at: Date
  driver: string
  id: string
  provider?: Record<string, unknown>
}

/** What `EmailDriver.send()` returns: `[error, data]`, the same order as `email.send()`. */
export type EmailDriverResult =
  | [error: undefined, data: EmailProviderResult]
  | [error: EmailProviderError, data: undefined]

export interface EmailDriverContext {
  attempt: number
  driver: string
  /** `meta.template` is the name of the template when `email.send({ template })` sends the message on its own. */
  meta: Record<string, unknown>
  signal?: AbortSignal
}

export interface EmailDriverBatchContext extends EmailDriverContext {
  /** Report an item as soon as its outcome is known, even if the driver must send more requests. */
  onSettled?: (index: number, outcome: EmailDriverResult) => void
}

export interface EmailDriver {
  readonly name: string
  /** What the driver can do. A driver without it is treated as one that supports every option. */
  readonly capabilities?: EmailCapabilities
  initialize?: () => MaybePromise<void>
  close?: () => MaybePromise<void>
  send: (message: EmailMessage, context: EmailDriverContext) => MaybePromise<EmailDriverResult>
  /** Maximum number of messages per `sendBatch()` call. Set a positive integer or omit it for one batch. */
  readonly batchSize?: number
  /** Sends many messages in one request. Without it, `email.sendBatch()` sends them one by one. */
  sendBatch?: (messages: readonly EmailMessage[], context: EmailDriverBatchContext) => MaybePromise<EmailDriverBatchResult>
}

export type EmailDriverFactory = () => MaybePromise<EmailDriver>
export type EmailDriverSource = EmailDriver | EmailDriverFactory

/** The result of `driver.sendBatch()`. `index` is the position of the message in the list that the driver got. */
export interface EmailDriverBatchResult {
  created: { index: number, result: EmailProviderResult }[]
  errors: { index: number, error: EmailProviderError }[]
}

/** Runs `fn` once for `key`. `withIdempotency()` of `vite-hub/database` has this contract. */
export type EmailIdempotencyStore = <T>(key: string, fn: () => Promise<T>, options: { ttl: Duration }) => Promise<Result<T>>

export interface EmailSendResult {
  driver: string
  id: string
}

export interface EmailDefinition {
  driver: EmailDriverSource
  /** What a driver factory can do. Set it when `driver` is a function, because `email.capabilities` cannot call the factory. */
  capabilities?: EmailCapabilities
  /** Lets `idempotencyKey` work on drivers that have no native key. `vitehub()` sets it when the app has a Database. */
  idempotency?: EmailIdempotencyStore
}

/** Codes that `send()` returns in the `[error, data]` tuple. Config errors throw instead. */
export type EmailErrorCode =
  | "EMAIL_AUTHENTICATION"
  | "EMAIL_INVALID_MESSAGE"
  | "EMAIL_NETWORK"
  | "EMAIL_OPERATION_UNSUPPORTED"
  | "EMAIL_PROVIDER_FAILED"
  | "EMAIL_RATE_LIMITED"
  | "EMAIL_TEMPLATE_RENDER_FAILED"
  | "EMAIL_TIMEOUT"

/**
 * The error of `send()`. `retryable` is `true` when the same send can work later without a duplicate: a rate limit, a
 * timeout before the driver started to send, or a failure the driver knows is safe to retry. If retrying relies on
 * provider deduplication, reuse the same key and payload within the provider's window (24 hours for Resend). An expired
 * client deadline after delivery starts is not safe to retry automatically, even if the message has a key.
 */
export type EmailError = RetryableError<ResultError<EmailErrorCode>>

/** What `send()` returns: `[error, data]`. */
export type EmailResult<TData> =
  | [error: EmailError, data: undefined]
  | [error: undefined, data: TData]

/** What `sendBatch()` returns. `index` is the position of the message in the list that you passed. */
export interface EmailBatchResult {
  created: (EmailSendResult & { index: number })[]
  errors: { index: number, error: EmailError }[]
}

/** The options of `send()`. */
export interface EmailSendOptions {
  /** Stops the send when it aborts. `send()` returns `EMAIL_PROVIDER_FAILED`, and the provider can have accepted the message. */
  signal?: AbortSignal
  /** The longest time to wait for the provider, such as `"10s"`. `send()` returns `EMAIL_TIMEOUT` when it passes. */
  timeout?: Duration
}

/** `createEmail()` clients take an `EmailMessage`. The `email` helper also takes an `EmailTemplateMessage`. */
export interface EmailClient<TMessage = EmailMessage> {
  /** What the driver can do. For a factory without declared capabilities, the flags are unknown until a send resolves it. */
  readonly capabilities: EmailCapabilities
  /**
   * Sends one message and returns `[error, data]`. `data` tells that the provider accepted the message.
   * `EMAIL_NOT_CONFIGURED` and an invalid driver throw, because the config must change. A `timeout` that is not a
   * duration throws `RUNTIME_DURATION_INVALID`.
   */
  send: (message: TMessage, options?: EmailSendOptions) => Promise<EmailResult<EmailSendResult>>
  /**
   * Sends many messages and returns `{ created, errors }`, one entry for each message. Resend sends up to 100 messages in
   * one request. Other drivers send them one by one. A message with an `idempotencyKey` is sent on its own. When the
   * `signal` aborts or the `timeout` passes, the messages that were not sent get the error, and the provider can have
   * accepted one that was in flight.
   */
  sendBatch: (messages: readonly TMessage[], options?: EmailSendOptions) => Promise<EmailBatchResult>
}
