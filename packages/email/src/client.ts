import { unsupportedOperation } from "@vite-hub/runtime/capabilities"

import { emailProviderError, isEmailProviderError } from "./provider.ts"
import { createEmailDriverResolver } from "./driver.ts"
import { customEmailCapabilities, unresolvedEmailCapabilities } from "./driver-capabilities.ts"
import { readTimeout, runWithSendOptions } from "./send-options.ts"
import { applyUnsubscribe } from "./drivers/shared.ts"
import { emailErrorDiagnostics } from "./error-diagnostics.ts"

import type { ResultError } from "@vite-hub/runtime"
import type { EmailCapabilities } from "./capabilities.ts"
import type { EmailClient, EmailDefinition, EmailDriver, EmailDriverResult, EmailError, EmailErrorCode, EmailMessage, EmailProviderError, EmailProviderErrorCode } from "./types.ts"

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

const optionFlags = ["idempotencyKey", "metadata", "scheduledAt", "tags"] as const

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

export function createEmail(options: EmailDefinition): EmailClient {
  return createEmailClient(options)
}

export function createEmailClient(options: EmailDefinition, testDriver?: () => EmailDriver | undefined): EmailClient {
  if (!options || typeof options !== "object" || !Object.hasOwn(options, "driver")) throw emailErrorDiagnostics.EMAIL_INVALID_DRIVER({ problem: "definition" })
  const resolveDriver = createEmailDriverResolver(options.driver)
  const declared = options.capabilities ?? (typeof options.driver === "function" ? undefined : options.driver.capabilities ?? customEmailCapabilities)
  let resolved: EmailCapabilities | undefined

  return {
    get capabilities() {
      return declared ?? resolved ?? unresolvedEmailCapabilities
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
            const capture = testDriver?.()
            const configured = capture && declared ? capture : await resolveDriver()
            signal?.throwIfAborted()
            const driver = capture ?? configured
            driverName = driver.name
            const capabilities = declared ?? configured.capabilities ?? customEmailCapabilities
            resolved = capabilities
            const invalid = invalidMessage(message, driver.name)
            if (invalid) return { early: sendError(invalid, driverName) }
            const unsupported = unsupportedOption(message, capabilities)
            if (unsupported) return { early: markRetryable(unsupportedOperation("EMAIL", capabilities, unsupported), false) }
            await driver.initialize?.()
            signal?.throwIfAborted()
            const preparedMessage = applyUnsubscribe(message, driver.name)
            delivering = true
            return { result: await driver.send(preparedMessage, { attempt: 1, driver: driver.name, meta: {}, signal }) }
          },
        )
        if ("early" in outcome) return [outcome.early, undefined]
        const [failure, sent] = outcome.result
        if (failure) return [sendError(failure, driverName), undefined]
        if (typeof sent.id !== "string" || sent.id.trim().length === 0) {
          const cause = new Error(`The ${driverName} Email driver returned an invalid message id.`)
          return [markRetryable(emailErrorDiagnostics.EMAIL_PROVIDER_FAILED({ cause, driver: driverName }), false), undefined]
        }
        return [undefined, { driver: driverName, id: sent.id }]
      }
      catch (error) {
        return [sendError(error, driverName), undefined]
      }
    },
  }
}
