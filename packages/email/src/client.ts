import { emailProviderError, isEmailProviderError } from "./provider.ts"
import { createEmailDriverResolver } from "./driver.ts"
import { applyUnsubscribe } from "./drivers/shared.ts"
import { emailErrorDiagnostics } from "./error-diagnostics.ts"

import type { ResultError } from "@vite-hub/runtime"
import type { EmailClient, EmailDefinition, EmailErrorCode, EmailProviderError, EmailProviderErrorCode } from "./types.ts"

const errorCodes: Record<Exclude<EmailProviderErrorCode, "NOT_CONFIGURED">, Exclude<EmailErrorCode, "EMAIL_TEMPLATE_RENDER_FAILED">> = {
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

function sendError(error: unknown, driver: string): ResultError<EmailErrorCode> {
  if (emailErrorDiagnostics.EMAIL_INVALID_DRIVER.is(error) || emailErrorDiagnostics.EMAIL_NOT_CONFIGURED.is(error) || emailErrorDiagnostics.EMAIL_SMTP_NODEMAILER_MISSING.is(error)) throw error
  if (!isEmailProviderError(error)) return emailErrorDiagnostics.EMAIL_PROVIDER_FAILED({ cause: error, driver })
  if (error.code === "NOT_CONFIGURED") throw emailErrorDiagnostics.EMAIL_NOT_CONFIGURED({ cause: error, detail: missingEnvDetail(error), driver: error.driver })
  return emailErrorDiagnostics[errorCodes[error.code]]({ cause: error, driver: error.driver })
}

export function createEmail(options: EmailDefinition): EmailClient {
  if (!options || typeof options !== "object" || !Object.hasOwn(options, "driver")) throw emailErrorDiagnostics.EMAIL_INVALID_DRIVER({ problem: "definition" })
  const resolveDriver = createEmailDriverResolver(options.driver)

  return {
    async send(message) {
      let driverName = "unknown"
      try {
        const driver = await resolveDriver()
        driverName = driver.name
        const invalid = invalidMessage(message, driver.name)
        if (invalid) return [sendError(invalid, driverName), undefined]
        await driver.initialize?.()
        const preparedMessage = applyUnsubscribe(message, driver.name)
        const [failure, sent] = await driver.send(preparedMessage, { attempt: 1, driver: driver.name, meta: {}, signal: undefined })
        if (failure) return [sendError(failure, driverName), undefined]
        if (typeof sent.id !== "string" || sent.id.trim().length === 0) {
          const cause = new Error(`The ${driverName} Email driver returned an invalid message id.`)
          return [emailErrorDiagnostics.EMAIL_PROVIDER_FAILED({ cause, driver: driverName }), undefined]
        }
        return [undefined, { driver: driverName, id: sent.id }]
      }
      catch (error) {
        return [sendError(error, driverName), undefined]
      }
    },
  }
}
