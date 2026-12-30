/** A failure that the Console returns to the editor with its status, code, and details. */
export interface ViteHubConsoleActionFailure {
  status: 400 | 403 | 404 | 409 | 413 | 422
  code: string
  message: string
  /** JSON-safe details, such as `{ issues }` for invalid fields or `{ actual }` for a conflict. */
  details?: Record<string, unknown>
}

const consoleActionFailureKey: unique symbol = Symbol.for("vitehub.console.action-failure")

/**
 * Creates an error that the Console returns as-is. Every other error thrown by an owner action becomes a `500` with a
 * fixed message, so runtime details stay on the server.
 */
export function createViteHubConsoleActionError(failure: ViteHubConsoleActionFailure): Error {
  const error = new Error(failure.message)
  Object.defineProperty(error, consoleActionFailureKey, { value: Object.freeze({ ...failure }) })
  return error
}

/** Returns the failure of an error created by {@link createViteHubConsoleActionError}. */
export function readViteHubConsoleActionFailure(error: unknown): ViteHubConsoleActionFailure | undefined {
  if (error === null || Object(error) !== error) return
  const failure: unknown = Reflect.get(Object(error), consoleActionFailureKey)
  // SAFETY: Only createViteHubConsoleActionError() defines this non-enumerable symbol property.
  return failure === undefined ? undefined : failure as ViteHubConsoleActionFailure
}
