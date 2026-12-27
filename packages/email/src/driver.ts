import { emailErrorDiagnostics } from "./error-diagnostics.ts"

import type { EmailDriver, EmailDriverSource } from "./types.ts"

function assertEmailDriver(value: unknown): asserts value is EmailDriver {
  if (!value || typeof value !== "object") throw emailErrorDiagnostics.EMAIL_INVALID_DRIVER({ problem: "not-object" })
  // SAFETY: The object check permits field inspection; the required name and send fields are validated below before use.
  const driver = value as Partial<EmailDriver>
  if (typeof driver.name !== "string" || driver.name.trim().length === 0) throw emailErrorDiagnostics.EMAIL_INVALID_DRIVER({ problem: "name" })
  if (typeof driver.send !== "function") throw emailErrorDiagnostics.EMAIL_INVALID_DRIVER({ problem: "send" })
}

function withInitialization(driver: unknown): EmailDriver {
  assertEmailDriver(driver)
  const { batchSize } = driver
  if (batchSize !== undefined && (!Number.isInteger(batchSize) || batchSize < 1)) {
    throw emailErrorDiagnostics.EMAIL_INVALID_DRIVER({ problem: "batchSize" })
  }
  let initialization: Promise<void> | undefined
  return {
    ...(batchSize === undefined ? {} : { batchSize }),
    capabilities: driver.capabilities,
    name: driver.name,
    initialize() {
      initialization ??= Promise.resolve().then(() => driver.initialize?.()).catch((error: unknown) => {
        initialization = undefined
        throw error
      })
      return initialization
    },
    send: (message, context) => driver.send(message, context),
    ...(driver.close ? { close: () => driver.close!() } : {}),
    ...(driver.sendBatch ? { sendBatch: (messages, context) => driver.sendBatch!(messages, context) } : {}),
  }
}

/**
 * Owns driver validation and initialization for clients and delivery adapters.
 * Objects share initialization, including concurrent sends, and retry after failure.
 * Factories create a fresh lifecycle on each resolution, including request-scoped drivers.
 */
export function createEmailDriverResolver(source: EmailDriverSource): () => Promise<EmailDriver> {
  if (typeof source === "function") return async () => withInitialization(await source())
  const driver = withInitialization(source)
  return async () => driver
}
