import { smtpCapabilities } from "../capabilities.ts"
import { emailErrorDiagnostics } from "../error-diagnostics.ts"
import { emailProviderError, isEmailProviderError } from "../provider.ts"
import {
  addressList,
  addresses,
  applyUnsubscribe,
  formatAddress,
  requiredOption,
  validateAddresses,
  validateAttachments,
} from "./shared.ts"

import type { SMTPPoolSentMessageInfo, Transporter } from "nodemailer"
import type { EmailDriver, EmailDriverBatchResult, EmailDriverResult, EmailMessage, EmailProviderError, EmailProviderErrorCode } from "../types.ts"

export interface SmtpEmailDriverOptions {
  host: string
  port?: number | string
  secure?: boolean | string
  user?: string
  pass?: string
}

type Nodemailer = typeof import("nodemailer")
type SmtpTransporter = Transporter<SMTPPoolSentMessageInfo>

interface PoolResource {
  connection?: { lastServerResponse?: unknown }
  queueEntry?: { callback?: unknown } | false
}

interface PoolEntry {
  ready: Promise<SmtpTransporter>
  waiting: Set<() => void>
  inFlight: number
  retired: boolean
  transport?: SmtpTransporter
}

const DEFAULT_MAX_CONNECTIONS = 5
const DEFAULT_MAX_MESSAGES = 100
const IDLE_CLOSE_MS = 30_000

const unsupportedFields = [
  ["tags", "tags"],
  ["metadata", "metadata"],
  ["delay", "delayed delivery"],
  ["idempotencyKey", "idempotency keys"],
] as const

let nodemailer: Promise<Nodemailer> | undefined

function isModuleNotFound(error: unknown): boolean {
  for (let current = error, depth = 0; typeof current === "object" && current !== null && depth < 4; current = (current as { cause?: unknown }).cause, depth++) {
    const { code } = current as { code?: unknown }
    if (code === "ERR_MODULE_NOT_FOUND" || code === "MODULE_NOT_FOUND") return true
  }
  return false
}

function loadNodemailer(): Promise<Nodemailer> {
  nodemailer ??= import("nodemailer").catch((cause: unknown) => {
    nodemailer = undefined
    if (isModuleNotFound(cause)) throw emailErrorDiagnostics.EMAIL_SMTP_NODEMAILER_MISSING({ cause })
    throw cause
  })
  return nodemailer
}

function readPort(port: SmtpEmailDriverOptions["port"], secure: boolean): number {
  if (port === undefined || port === "") return secure ? 465 : 587
  const value = Number(port)
  if (!Number.isInteger(value) || value < 1 || value > 65_535) {
    throw emailProviderError("smtp", "NOT_CONFIGURED", "port must be an integer from 1 to 65535.")
  }
  return value
}

function readSecure(secure: SmtpEmailDriverOptions["secure"], port: SmtpEmailDriverOptions["port"]): boolean {
  if (secure === undefined || secure === "") return Number(port) === 465
  if (secure === true || secure === "true") return true
  if (secure === false || secure === "false") return false
  throw emailProviderError("smtp", "NOT_CONFIGURED", "secure must be true or false.")
}

function smtpErrorCode(error: { code?: unknown, responseCode?: unknown }): EmailProviderErrorCode {
  if (error.responseCode === 421 || error.responseCode === 450 || error.responseCode === 451 || error.responseCode === 452) return "RATE_LIMIT"
  switch (error.code) {
    case "EAUTH":
    case "ENOAUTH":
      return "AUTH"
    case "ETIMEDOUT":
      return "TIMEOUT"
    case "ECONNECTION":
    case "EDNS":
    case "ESOCKET":
    case "ETLS":
      return "NETWORK"
    case "EENVELOPE":
      return "INVALID_OPTIONS"
  }
  return "PROVIDER"
}

function sendFailure(cause: unknown): EmailProviderError {
  if (isEmailProviderError(cause)) return cause
  const details = typeof cause === "object" && cause !== null ? cause as { code?: unknown, responseCode?: unknown } : {}
  const code = smtpErrorCode(details)
  const status = typeof details.responseCode === "number" ? details.responseCode : undefined
  return emailProviderError("smtp", code, "The SMTP server did not accept the message.", {
    cause,
    retryable: code === "RATE_LIMIT" || (status !== undefined && status >= 400 && status < 500),
    status,
  })
}

function shouldResetTransport(error: EmailProviderError): boolean {
  if (error.code === "AUTH" || error.code === "NETWORK" || error.code === "TIMEOUT") return true
  if (error.code === "RATE_LIMIT" && error.status === 421) return true
  return error.code === "PROVIDER" && error.status === undefined
}

function readProperty(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined
}

function preserveRateLimitOnPoolClose(transport: SmtpTransporter): SmtpTransporter {
  const pool = transport.transporter
  const fail = readProperty(pool, "_failDeliveryOnConnectionClose")
  if (typeof fail === "function") {
    Reflect.set(pool, "_failDeliveryOnConnectionClose", (resource: PoolResource) => {
      const response = resource.connection?.lastServerResponse
      const entry = resource.queueEntry
      const callback = entry && entry.callback
      if (typeof response === "string" && /^421[ -]/.test(response) && typeof callback === "function") {
        resource.queueEntry = false
        Reflect.apply(callback, entry, [Object.assign(new Error(response), { responseCode: 421 })])
        return
      }
      Reflect.apply(fail, pool, [resource])
    })
  }
  return transport
}

function setPoolSocketsRef(transport: unknown, ref: boolean): void {
  const connections = readProperty(readProperty(transport, "transporter"), "_connections")
  if (!Array.isArray(connections)) return
  for (const resource of connections) {
    const socket = readProperty(readProperty(resource, "connection"), "_socket")
    const toggle = readProperty(socket, ref ? "ref" : "unref")
    if (typeof toggle === "function") Reflect.apply(toggle, socket, [])
  }
}

function mailOptions(message: EmailMessage) {
  return {
    from: formatAddress(addresses(message.from)[0] ?? ""),
    to: addressList(message.to),
    cc: addressList(message.cc),
    bcc: addressList(message.bcc),
    replyTo: addressList(message.replyTo),
    subject: message.subject,
    text: message.text,
    html: message.html,
    headers: message.headers,
    attachments: message.attachments?.map(attachment => ({
      filename: attachment.filename,
      content: typeof attachment.content === "string" ? attachment.content : Buffer.from(attachment.content),
      contentType: attachment.contentType,
      contentDisposition: attachment.disposition,
      cid: attachment.cid,
    })),
  }
}

function prepareMail(message: EmailMessage): [EmailProviderError, undefined] | [undefined, ReturnType<typeof mailOptions>] {
  try {
    validateAttachments("smtp", message)
    validateAddresses("smtp", message)
    const unsupported = unsupportedFields.find(([field]) => message[field] !== undefined)
    if (unsupported) {
      return [emailProviderError("smtp", "UNSUPPORTED", `The smtp driver does not support ${unsupported[1]}.`), undefined]
    }
    return [undefined, mailOptions(applyUnsubscribe(message, "smtp"))]
  }
  catch (error) {
    return [sendFailure(error), undefined]
  }
}

function cancelledResult(): EmailDriverResult {
  return [emailProviderError("smtp", "CANCELLED", "SMTP send was cancelled.", { retryable: false }), undefined]
}

export { smtpCapabilities as capabilities } from "../capabilities.ts"

export default function smtpEmailDriver(options: SmtpEmailDriverOptions): EmailDriver {
  requiredOption("smtp", options?.host, "host")
  if (Boolean(options.user) !== Boolean(options.pass)) {
    throw emailProviderError("smtp", "NOT_CONFIGURED", "user and pass must be set together.")
  }
  const host = options.host
  const user = options.user
  const pass = options.pass
  const secure = readSecure(options.secure, options.port)
  const port = readPort(options.port, secure)
  let active: PoolEntry | undefined
  let idleTimer: ReturnType<typeof setTimeout> | undefined

  function clearIdleTimer(): void {
    if (idleTimer === undefined) return
    clearTimeout(idleTimer)
    idleTimer = undefined
  }

  function retireEntry(entry: PoolEntry): void {
    entry.retired = true
    if (active === entry) {
      active = undefined
      clearIdleTimer()
    }
    if (entry.inFlight === 0) entry.transport?.close()
  }

  function scheduleIdleClose(entry: PoolEntry): void {
    clearIdleTimer()
    idleTimer = setTimeout(() => {
      idleTimer = undefined
      if (active !== entry || entry.inFlight > 0) return
      retireEntry(entry)
    }, IDLE_CLOSE_MS)
    idleTimer.unref?.()
  }

  function createEntry(): PoolEntry {
    const ready = loadNodemailer().then(({ createTransport }) => createTransport({
      host,
      maxConnections: DEFAULT_MAX_CONNECTIONS,
      maxMessages: DEFAULT_MAX_MESSAGES,
      maxRequeues: 0,
      pool: true,
      port,
      secure,
      ...(user ? { auth: { pass, user }, requireTLS: !secure } : {}),
    })).then(preserveRateLimitOnPoolClose)
    return { inFlight: 0, ready, retired: false, waiting: new Set() }
  }

  function reserve(entry: PoolEntry, signal?: AbortSignal): Promise<boolean> {
    if (entry.inFlight < DEFAULT_MAX_CONNECTIONS) {
      entry.inFlight++
      return Promise.resolve(true)
    }
    return new Promise((resolve) => {
      function cancel() {
        entry.waiting.delete(resume)
        resolve(false)
      }
      function resume() {
        entry.waiting.delete(resume)
        signal?.removeEventListener("abort", cancel)
        resolve(true)
      }
      entry.waiting.add(resume)
      signal?.addEventListener("abort", cancel, { once: true })
    })
  }

  function release(entry: PoolEntry): void {
    const next = entry.waiting.values().next()
    if (!next.done) {
      next.value()
      return
    }
    entry.inFlight--
    if (entry.inFlight > 0) return
    if (entry.retired) entry.transport?.close()
    else {
      setPoolSocketsRef(entry.transport, false)
      scheduleIdleClose(entry)
    }
  }

  async function sendPrepared(
    mail: ReturnType<typeof mailOptions>,
    signal?: AbortSignal,
  ): Promise<EmailDriverResult> {
    try {
      const entry = active ??= createEntry()
      clearIdleTimer()
      if (entry.inFlight === 0) setPoolSocketsRef(entry.transport, true)
      if (!await reserve(entry, signal)) return cancelledResult()
      try {
        entry.transport = await entry.ready
        if (signal?.aborted) return cancelledResult()
        const { accepted, rejected, messageId } = await entry.transport.sendMail({ ...mail, signal })
        if (rejected?.length) {
          return [emailProviderError("smtp", "PROVIDER", "The SMTP server accepted the message for only some recipients. Do not retry the entire message.", {
            cause: { accepted, rejected, messageId },
            retryable: false,
          }), undefined]
        }
        return [undefined, { at: new Date(), driver: "smtp", id: messageId }]
      }
      catch (error) {
        if (!entry.transport) {
          retireEntry(entry)
          throw error
        }
        if (readProperty(error, "code") === "EABORT") return cancelledResult()
        const failure = sendFailure(error)
        if (shouldResetTransport(failure)) retireEntry(entry)
        return [failure, undefined]
      }
      finally {
        release(entry)
      }
    }
    catch (error) {
      if (emailErrorDiagnostics.EMAIL_SMTP_NODEMAILER_MISSING.is(error)) throw error
      return [sendFailure(error), undefined]
    }
  }

  return {
    capabilities: smtpCapabilities,
    name: "smtp",
    close() {
      if (active) retireEntry(active)
    },
    async initialize() {
      await loadNodemailer()
    },
    async send(message, context) {
      const [invalid, mail] = prepareMail(message)
      if (invalid) return [invalid, undefined]
      if (context.signal?.aborted) return cancelledResult()
      return await sendPrepared(mail, context.signal)
    },
    async sendBatch(messages, context) {
      const result: EmailDriverBatchResult = { created: [], errors: [] }
      if (!messages.length) return result
      const settled = Array.from<EmailDriverResult | undefined>({ length: messages.length })
      const record = (index: number, outcome: EmailDriverResult) => {
        settled[index] = outcome
        context.onSettled?.(index, outcome)
      }
      const prepared: Array<{ index: number, mail: ReturnType<typeof mailOptions> }> = []
      for (const [index, message] of messages.entries()) {
        const [invalid, mail] = prepareMail(message)
        if (invalid) record(index, [invalid, undefined])
        else prepared.push({ index, mail })
      }
      if (prepared.length) {
        if (context.signal?.aborted) {
          for (const item of prepared) record(item.index, cancelledResult())
        }
        else {
          let next = 0
          const worker = async () => {
            while (next < prepared.length) {
              const item = prepared[next++]!
              if (context.signal?.aborted) {
                record(item.index, cancelledResult())
                continue
              }
              const outcome = await sendPrepared(item.mail, context.signal)
              record(item.index, context.signal?.aborted && outcome[0] ? cancelledResult() : outcome)
            }
          }
          await Promise.all(Array.from({ length: Math.min(DEFAULT_MAX_CONNECTIONS, prepared.length) }, worker))
        }
      }
      for (let index = 0; index < settled.length; index += 1) {
        const outcome = settled[index]
        if (!outcome) continue
        if (outcome[0]) result.errors.push({ error: outcome[0], index })
        else result.created.push({ index, result: outcome[1] })
      }
      return result
    },
  }
}
