import { Diagnostic } from 'nostics'
import { toResultError, type ViteHubError } from '@vite-hub/runtime'

import { sandboxTaskErrorDiagnostics } from '../error-diagnostics'
import type { SandboxTaskError } from '../module-types'

const readFix = 'Read `error.details` and `error.cause` for the provider message and the process output.'

function statusFor(error: ViteHubError<`SANDBOX_TASK_${string}`>) {
  const status = error.details?.httpStatus
  if (Number.isInteger(status) && Number(status) >= 400 && Number(status) <= 599)
    return Number(status)
  if (error.code === 'SANDBOX_TASK_TIMEOUT' || error.code === 'SANDBOX_TASK_PREPARATION_TIMEOUT') return 504
  if (error.code.includes('NOT_FOUND')) return 404
  if (error.code.includes('VALIDATION')) return 400
  return 500
}

function catalogEntryOf(error: ViteHubError<`SANDBOX_TASK_${string}`>) {
  if (!Object.hasOwn(sandboxTaskErrorDiagnostics, error.code))
    return undefined
  let current: unknown = error
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
    const fix: unknown = Reflect.get(current, 'fix')
    const docs: unknown = Reflect.get(current, 'docs')
    if (Reflect.get(current, 'code') === error.code && typeof fix === 'string' && fix)
      return { fix, docs: typeof docs === 'string' ? docs : undefined }
    current = Reflect.get(current, 'cause')
  }
  return undefined
}

/**
 * The error that `useSandboxTask(name).run()` returns. `code` is the real code of the failure. `toResponse(error)`
 * sends only `code`, `why`, and `fix`, so the process output in `details` and `cause` stays on the server.
 */
export function toSandboxTaskResultError(error: ViteHubError<`SANDBOX_TASK_${string}`>): SandboxTaskError {
  const entry = catalogEntryOf(error)
  const result = toResultError(new Diagnostic({ code: error.code, why: error.message, fix: entry?.fix ?? readFix, docs: entry?.docs, cause: error.cause }))
  result.stack = error.stack
  return Object.assign(result, { status: statusFor(error), details: error.details })
}
