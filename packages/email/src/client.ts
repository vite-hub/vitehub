import { unsupportedOperation } from "@vite-hub/runtime/capabilities"
import { parseDelay } from "@vite-hub/runtime/duration"

import { emailProviderError, isEmailProviderError } from "./provider.ts"
import { createEmailDriverResolver } from "./driver.ts"
import { customEmailCapabilities, unresolvedEmailCapabilities } from "./driver-capabilities.ts"
import { withStoredIdempotency } from "./derived-capabilities.ts"
import { readTimeout, runWithSendOptions } from "./send-options.ts"
import { applyUnsubscribe } from "./drivers/shared.ts"
import { emailErrorDiagnostics } from "./error-diagnostics.ts"

import type { Duration, ResultError } from "@vite-hub/runtime"
import type { EmailCapabilities } from "./capabilities.ts"
import type { EmailBatchResult, EmailClient, EmailDefinition, EmailDriver, EmailDriverResult, EmailError, EmailErrorCode, EmailMessage, EmailProviderError, EmailProviderErrorCode, EmailResult, EmailSendResult } from "./types.ts"

const errorCodes: Record<Exclude<EmailProviderErrorCode, "NOT_CONFIGURED">, Exclude<EmailErrorCode, "EMAIL_OPERATION_UNSUPPORTED" | "EMAIL_TEMPLATE_RENDER_FAILED">> = {
  AUTH: "EMAIL_AUTHENTICATION",
  CANCELLED: "EMAIL_PROVIDER_FAILED",
  INVALID_OPTIONS: "EMAIL_INVALID_MESSAGE",
  NETWORK: "EMAIL_NETWORK",
  PROVIDER: "EMAIL_PROVIDER_FAILED",
  RATE_LIMIT: "EMAIL_RATE_LIMITED",
  TIMEOUT: "EMAIL_TIMEOUT",
  UNSUPPORTED: "EMAIL_PROVIDER_FAILED",
}

const renderFirst = "Render it yourself and pass the result as `html` or `text`."
const removedFields: Record<string, string> = {
  amp: "Send the HTML version as `html`.",
  dsn: "Remove it.",
  handlebars: renderFirst,
  handlebarsVars: renderFirst,
  jsx: renderFirst,
  liquid: renderFirst,
  liquidVars: renderFirst,
  locale: "Render the message in that locale, and remove `locale`.",
  mjml: renderFirst,
  personalizations: "Send one message per recipient with `to`, `cc`, `bcc`, and `subject`.",
  preheader: "Put the preview text at the start of `html`.",
  raw: "Pass `text`, `html`, `headers`, and `attachments`.",
  scheduledAt: "Use `delay`, a duration such as `\"1h\"`.",
  react: renderFirst,
  sandbox: "Use a test recipient or a test account of the provider.",
  stream: "Remove it.",
  template: "`createEmail()` clients do not render templates. Send it with `email.send({ template })`, or render it and pass `html` or `text`.",
  tracking: "Set tracking in the provider dashboard.",
}

function invalidMessage(message: unknown, driver: string): EmailProviderError | undefined {
  if (!message || typeof message !== "object") return emailProviderError(driver, "INVALID_OPTIONS", "The message must be an object.")
  const removed = Object.entries(message).find(([field, value]) => value !== undefined && Object.hasOwn(removedFields, field))?.[0]
  if (removed) return emailProviderError(driver, "INVALID_OPTIONS", `ViteHub Email does not send \`${removed}\`. ${removedFields[removed]}`)
  const delay = "delay" in message ? message.delay : undefined
  if (delay !== undefined) {
    const invalidDelay = (cause?: unknown) => emailProviderError(driver, "INVALID_OPTIONS", "`delay` must be a duration such as \"1h\".", { cause })
    if (typeof delay !== "string") return invalidDelay()
    try {
      // SAFETY: parseDelay rejects any string that is not a duration, and the catch returns INVALID_OPTIONS.
      parseDelay(delay as Duration, { option: "delay" })
    }
    catch (cause) {
      return invalidDelay(cause)
    }
  }
  const html = "html" in message ? message.html : undefined
  const text = "text" in message ? message.text : undefined
  if (typeof html !== "string" && typeof text !== "string") return emailProviderError(driver, "INVALID_OPTIONS", "The message has no body. Set `text`, `html`, or both.")
  return undefined
}

function missingEnvDetail(error: EmailProviderError): string | undefined {
  const cause: unknown = error.cause
  if (!cause || typeof cause !== "object" || !("code" in cause) || cause.code !== "ENV_REQUIRED_MISSING" || !("message" in cause) || typeof cause.message !== "string") return undefined
  return cause.message.replace(/^\[vitehub\] /, "")
}

export function markRetryable(error: ResultError<EmailErrorCode>, retryable: boolean): EmailError {
  return Object.assign(error, { retryable })
}

const optionFlags = ["idempotencyKey", "metadata", "delay", "tags"] as const

function recipientCount(message: EmailMessage): number {
  return [message.to, message.cc, message.bcc].reduce((count, list) => count + (list === undefined ? 0 : Array.isArray(list) ? list.length : 1), 0)
}

function unsupportedOption(message: EmailMessage, capabilities: EmailCapabilities): keyof EmailCapabilities | undefined {
  const option = optionFlags.find(flag => message[flag] !== undefined && !capabilities[flag])
  if (option) return option
  return !capabilities.multipleRecipients && recipientCount(message) > 1 ? "multipleRecipients" : undefined
}

export function sendError(error: unknown, driver: string): EmailError {
  if (emailErrorDiagnostics.EMAIL_INVALID_DRIVER.is(error) || emailErrorDiagnostics.EMAIL_NOT_CONFIGURED.is(error) || emailErrorDiagnostics.EMAIL_SMTP_NODEMAILER_MISSING.is(error)) throw error
  if (!isEmailProviderError(error)) return markRetryable(emailErrorDiagnostics.EMAIL_PROVIDER_FAILED({ cause: error, driver }), false)
  if (error.code === "NOT_CONFIGURED") throw emailErrorDiagnostics.EMAIL_NOT_CONFIGURED({ cause: error, detail: missingEnvDetail(error), driver: error.driver })
  return markRetryable(emailErrorDiagnostics[errorCodes[error.code]]({ cause: error, driver: error.driver }), error.retryable === true)
}

const storedTtl = "1d"

function toOutcome(driverName: string, result: EmailDriverResult): EmailResult<EmailSendResult> {
  const [failure, sent] = result
  if (failure) return [sendError(failure, driverName), undefined]
  if (typeof sent.id !== "string" || sent.id.trim().length === 0) {
    const cause = new Error(`The ${driverName} Email driver returned an invalid message id.`)
    return [markRetryable(emailErrorDiagnostics.EMAIL_PROVIDER_FAILED({ cause, driver: driverName }), false), undefined]
  }
  return [undefined, { driver: driverName, id: sent.id }]
}

export function createEmail(options: EmailDefinition): EmailClient {
  return createEmailClient(options)
}

export function createEmailClient(options: EmailDefinition, testDriver?: () => EmailDriver | undefined): EmailClient {
  if (!options || typeof options !== "object" || !Object.hasOwn(options, "driver")) throw emailErrorDiagnostics.EMAIL_INVALID_DRIVER({ problem: "definition" })
  const resolveDriver = createEmailDriverResolver(options.driver)
  const declared = options.capabilities ?? (typeof options.driver === "function" ? undefined : options.driver.capabilities ?? customEmailCapabilities)
  const derived = new WeakMap<EmailCapabilities, EmailCapabilities>()
  const withStore = (capabilities: EmailCapabilities): EmailCapabilities => {
    if (!options.idempotency || capabilities === unresolvedEmailCapabilities) return capabilities
    const stored = derived.get(capabilities) ?? withStoredIdempotency(capabilities)
    derived.set(capabilities, stored)
    return stored
  }
  let resolved: EmailCapabilities | undefined

  async function resolve(signal: AbortSignal | undefined): Promise<{ driver: EmailDriver, native: EmailCapabilities }> {
    const capture = testDriver?.()
    const configured = capture && declared ? capture : await resolveDriver()
    signal?.throwIfAborted()
    const driver = capture ?? configured
    const native = declared ?? configured.capabilities ?? customEmailCapabilities
    resolved = native
    return { driver, native }
  }

  function precheck(message: EmailMessage, driver: string, native: EmailCapabilities): EmailError | undefined {
    const invalid = invalidMessage(message, driver)
    if (invalid) return sendError(invalid, driver)
    const capabilities = withStore(native)
    const unsupported = unsupportedOption(message, capabilities)
    return unsupported ? markRetryable(unsupportedOperation("EMAIL", capabilities, unsupported), false) : undefined
  }

  async function deliver(driver: EmailDriver, native: EmailCapabilities, message: EmailMessage, signal: AbortSignal | undefined): Promise<EmailDriverResult> {
    const key = message.idempotencyKey
    const store = options.idempotency
    const stored = key !== undefined && !native.idempotencyKey && store !== undefined
    const outgoing = { ...message }
    if (stored) delete outgoing.idempotencyKey
    const run = async () => {
      signal?.throwIfAborted()
      return await driver.send(applyUnsubscribe(outgoing, driver.name), { attempt: 1, driver: driver.name, meta: {}, signal })
    }
    if (!stored) return await run()
    let failure: EmailProviderError | undefined
    try {
      const [storeError, sent] = await store(`email:${key}`, async () => {
        const [error, data] = await run()
        if (error) {
          failure = error
          throw error
        }
        return { at: data.at.toISOString(), driver: data.driver, id: data.id }
      }, { ttl: storedTtl })
      if (storeError) return [emailProviderError(driver.name, "PROVIDER", "The idempotency key is in use or the Database failed.", { cause: storeError, retryable: true }), undefined]
      return [undefined, { at: new Date(sent.at), driver: sent.driver, id: sent.id }]
    }
    catch (error) {
      if (failure && error === failure) return [failure, undefined]
      throw error
    }
  }

  return {
    get capabilities() {
      return withStore(declared ?? resolved ?? unresolvedEmailCapabilities)
    },
    async send(message, sendOptions) {
      const timeout = readTimeout(sendOptions)
      let driverName = "unknown"
      let delivering = false
      try {
        const outcome = await runWithSendOptions(
          sendOptions,
          timeout,
          () => driverName,
          () => !delivering,
          async (signal): Promise<{ early: EmailError } | { result: EmailDriverResult }> => {
            const { driver, native } = await resolve(signal)
            driverName = driver.name
            const early = precheck(message, driver.name, native)
            if (early) return { early }
            await driver.initialize?.()
            signal?.throwIfAborted()
            delivering = true
            return { result: await deliver(driver, native, message, signal) }
          },
        )
        if ("early" in outcome) return [outcome.early, undefined]
        return toOutcome(driverName, outcome.result)
      }
      catch (error) {
        return [sendError(error, driverName), undefined]
      }
    },
    async sendBatch(messages, sendOptions) {
      const timeout = readTimeout(sendOptions)
      const created: EmailBatchResult["created"] = []
      const errors: EmailBatchResult["errors"] = []
      const settled = new Set<number>()
      let closed = false
      const settle = (index: number, outcome: EmailResult<EmailSendResult>) => {
        if (closed || settled.has(index)) return
        settled.add(index)
        const [error, data] = outcome
        if (error) errors.push({ error, index })
        else created.push({ ...data, index })
      }
      let driverName = "unknown"
      let delivering = false
      try {
        await runWithSendOptions(sendOptions, timeout, () => driverName, () => !delivering, async (signal, checkDeadline) => {
          const { driver, native } = await resolve(signal)
          driverName = driver.name
          const batched: number[] = []
          const single: number[] = []
          messages.forEach((message, index) => {
            const early = precheck(message, driver.name, native)
            if (early) settle(index, [early, undefined])
            else if (message.idempotencyKey === undefined && driver.sendBatch) batched.push(index)
            else single.push(index)
          })
          await driver.initialize?.()
          checkDeadline()
          const prepared: { index: number, message: EmailMessage }[] = []
          for (const index of batched) {
            try {
              prepared.push({ index, message: applyUnsubscribe(messages[index]!, driver.name) })
            }
            catch (error) {
              settle(index, [sendError(error, driver.name), undefined])
            }
          }
          if (driver.sendBatch) {
            const size = driver.batchSize ?? Math.max(1, prepared.length)
            for (let start = 0; start < prepared.length; start += size) {
              const chunk = prepared.slice(start, start + size)
              checkDeadline()
              delivering = true
              const onSettled = (index: number, outcome: EmailDriverResult) => {
                const original = chunk[index]!.index
                if (!signal?.aborted && !settled.has(original)) settle(original, toOutcome(driver.name, outcome))
              }
              const result = await driver.sendBatch(chunk.map(item => item.message), {
                attempt: 1,
                driver: driver.name,
                meta: {},
                onSettled,
                signal,
              })
              for (const item of result.created) onSettled(item.index, [undefined, item.result])
              for (const item of result.errors) onSettled(item.index, [item.error, undefined])
            }
          }
          for (const index of single) {
            checkDeadline()
            delivering = true
            try {
              settle(index, toOutcome(driver.name, await deliver(driver, native, messages[index]!, signal)))
            }
            catch (error) {
              if (signal?.aborted) throw error
              settle(index, [sendError(error, driver.name), undefined])
            }
          }
        })
      }
      catch (error) {
        const failure = sendError(error, driverName)
        messages.forEach((_message, index) => settle(index, [failure, undefined]))
      }
      closed = true
      return { created: created.sort((a, b) => a.index - b.index), errors: errors.sort((a, b) => a.index - b.index) }
    },
  }
}
