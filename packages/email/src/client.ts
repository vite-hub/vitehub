import { unsupportedOperation } from "@vite-hub/runtime/capabilities"
import { parseDelay } from "@vite-hub/runtime/duration"
import { withRetryable } from "@vite-hub/runtime"

import { posthogCapabilities } from "./capabilities.ts"
import { emailProviderError, isEmailProviderError } from "./provider.ts"
import { createEmailDriverResolver } from "./driver.ts"
import { customEmailCapabilities, unresolvedEmailCapabilities } from "./driver-capabilities.ts"
import { withStoredIdempotency } from "./derived-capabilities.ts"
import { readTimeout, runWithSendOptions } from "./send-options.ts"
import { applyUnsubscribe } from "./drivers/shared.ts"
import { emailErrorDiagnostics } from "./error-diagnostics.ts"

import type { Duration } from "@vite-hub/runtime"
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

function invalidMessage(message: unknown, driver: string): EmailProviderError | undefined {
  if (!message || typeof message !== "object") return emailProviderError(driver, "INVALID_OPTIONS", "The message must be an object.")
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

const optionFlags = ["idempotencyKey", "metadata", "delay", "tags"] as const

function listLength(list: EmailMessage["cc"]): number {
  return list === undefined ? 0 : Array.isArray(list) ? list.length : 1
}

function unsupportedOption(message: EmailMessage, capabilities: EmailCapabilities): keyof EmailCapabilities | undefined {
  const option = optionFlags.find(flag => message[flag] !== undefined && !capabilities[flag])
  if (option) return option
  if (capabilities.multipleRecipients) return undefined
  const copies = capabilities === posthogCapabilities ? 0 : listLength(message.cc) + listLength(message.bcc)
  return listLength(message.to) + copies > 1 ? "multipleRecipients" : undefined
}

export function sendError(error: unknown, driver: string): EmailError {
  if (emailErrorDiagnostics.EMAIL_INVALID_DRIVER.is(error) || emailErrorDiagnostics.EMAIL_NOT_CONFIGURED.is(error) || emailErrorDiagnostics.EMAIL_SMTP_NODEMAILER_MISSING.is(error)) throw error
  if (!isEmailProviderError(error)) return withRetryable(emailErrorDiagnostics.EMAIL_PROVIDER_FAILED({ cause: error, driver }), false)
  if (error.code === "NOT_CONFIGURED") throw emailErrorDiagnostics.EMAIL_NOT_CONFIGURED({ cause: error, detail: missingEnvDetail(error), driver: error.driver })
  const retryable = error.retryable === true
  const diagnostic = emailErrorDiagnostics[errorCodes[error.code]]({
    cause: error, driver: error.driver, providerStatus: error.status, quota: error.quota, canRetry: retryable,
  })
  return withRetryable(diagnostic, retryable)
}

const storedTtl = "1d"
const defaultSingleBatchConcurrency = 8
const driverSingleBatchConcurrency = new Map<string, number>([
  ["resend", 5],
  ["smtp", 5],
])

/** The template that `email.send({ template })` rendered a message from. The driver gets it as `context.meta.template`. */
export const messageTemplates: WeakMap<EmailMessage, string> = new WeakMap()

function toOutcome(driverName: string, result: EmailDriverResult): EmailResult<EmailSendResult> {
  const [failure, sent] = result
  if (failure) return [sendError(failure, driverName), undefined]
  if (typeof sent.id !== "string" || sent.id.trim().length === 0) {
    const cause = new Error(`The ${driverName} Email driver returned an invalid message id.`)
    return [withRetryable(emailErrorDiagnostics.EMAIL_PROVIDER_FAILED({ cause, driver: driverName }), false), undefined]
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

  async function resolve(checkDeadline: () => void): Promise<{ driver: EmailDriver, native: EmailCapabilities }> {
    const capture = testDriver?.()
    const configured = capture && declared ? capture : await resolveDriver()
    checkDeadline()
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
    return unsupported ? withRetryable(unsupportedOperation("EMAIL", capabilities, unsupported), false) : undefined
  }

  async function deliver(driver: EmailDriver, native: EmailCapabilities, message: EmailMessage, signal: AbortSignal | undefined): Promise<EmailDriverResult> {
    const key = message.idempotencyKey
    const store = options.idempotency
    const stored = key !== undefined && !native.idempotencyKey && store !== undefined
    const outgoing = { ...message }
    if (stored) delete outgoing.idempotencyKey
    const template = messageTemplates.get(message)
    const run = async () => {
      signal?.throwIfAborted()
      return await driver.send(applyUnsubscribe(outgoing, driver.name), { attempt: 1, driver: driver.name, meta: template === undefined ? {} : { template }, signal })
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
          async (signal, checkDeadline): Promise<{ early: EmailError } | { result: EmailDriverResult }> => {
            const { driver, native } = await resolve(checkDeadline)
            driverName = driver.name
            const early = precheck(message, driver.name, native)
            if (early) return { early }
            await driver.initialize?.()
            checkDeadline()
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
      const outcomes: EmailResult<EmailSendResult>[] = []
      let driverName = "unknown"
      let delivering = false
      try {
        await runWithSendOptions(sendOptions, timeout, () => driverName, () => !delivering, async (signal, checkDeadline) => {
          const { driver, native } = await resolve(checkDeadline)
          driverName = driver.name
          const batched: number[] = []
          const single: number[] = []
          messages.forEach((message, index) => {
            const early = precheck(message, driver.name, native)
            if (early) outcomes[index] = [early, undefined]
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
              outcomes[index] = [sendError(error, driver.name), undefined]
            }
          }
          if (driver.sendBatch) {
            const size = driver.batchSize ?? Math.max(1, prepared.length)
            for (let start = 0; start < prepared.length; start += size) {
              const chunk = prepared.slice(start, start + size)
              checkDeadline()
              delivering = true
              const onSettled = (index: number, outcome: EmailDriverResult) => {
                const original = chunk[index]?.index
                if (original !== undefined && !signal?.aborted) outcomes[original] ??= toOutcome(driver.name, outcome)
              }
              const result = await driver.sendBatch(chunk.map(item => item.message), {
                attempt: 1,
                driver: driver.name,
                meta: {},
                onSettled,
                signal,
              })
              signal?.throwIfAborted()
              for (const item of result.created) onSettled(item.index, [undefined, item.result])
              for (const item of result.errors) onSettled(item.index, [item.error, undefined])
              for (const { index } of chunk) {
                outcomes[index] ??= [sendError(new Error(`The ${driver.name} Email driver returned no result for message ${index}.`), driver.name), undefined]
              }
            }
          }
          if (single.length > 0) {
            const limit = driverSingleBatchConcurrency.get(driver.name) ?? defaultSingleBatchConcurrency
            const groups: number[][] = []
            const keyed = new Map<string, number[]>()
            for (const index of single) {
              const key = messages[index]!.idempotencyKey
              const group = key === undefined ? undefined : keyed.get(key)
              if (group) group.push(index)
              else {
                const indices = [index]
                groups.push(indices)
                if (key !== undefined) keyed.set(key, indices)
              }
            }
            let next = 0
            let abortedError: unknown
            const worker = async () => {
              while (!abortedError && next < groups.length) {
                for (const index of groups[next++]!) {
                  try {
                    checkDeadline()
                    delivering = true
                    outcomes[index] = toOutcome(driver.name, await deliver(driver, native, messages[index]!, signal))
                  }
                  catch (error) {
                    if (signal?.aborted) {
                      abortedError ??= error
                      return
                    }
                    outcomes[index] = [sendError(error, driver.name), undefined]
                  }
                }
              }
            }
            await Promise.all(Array.from({ length: Math.min(limit, groups.length) }, worker))
            if (abortedError) throw abortedError
          }
        })
      }
      catch (error) {
        const failure = sendError(error, driverName)
        for (const index of messages.keys()) outcomes[index] ??= [failure, undefined]
      }
      const result: EmailBatchResult = { created: [], errors: [] }
      outcomes.forEach(([error, data], index) => {
        if (error) result.errors.push({ error, index })
        else result.created.push({ ...data, index })
      })
      return result
    },
  }
}
