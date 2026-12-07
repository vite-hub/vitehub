import { Diagnostic } from 'nostics'
import { toResultError, type ViteHubError } from '@vite-hub/runtime'

import { sandboxTaskErrorDiagnostics } from '../error-diagnostics'
import type { SandboxTaskError } from '../module-types'

const readFix = 'Read `error.details` and `error.cause` for the provider message and the process output.'

function publicWhy(code: SandboxTaskError['code']): string {
  switch (code) {
    case 'SANDBOX_TASK_HANDLER_ERROR': return 'The Sandbox Task handler failed.'
    case 'SANDBOX_TASK_TIMEOUT': return 'The Sandbox Task timed out.'
    case 'SANDBOX_TASK_PREPARATION_TIMEOUT': return 'Sandbox Task preparation timed out.'
    case 'SANDBOX_TASK_R0053': return 'The Sandbox Task was not found.'
    default: return 'The Sandbox Task operation failed.'
  }
}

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
 * sends only `code`, the public `why`, and `fix`. The original message stays in `details` on the server.
 */
export function toSandboxTaskResultError(error: ViteHubError<`SANDBOX_TASK_${string}`>): SandboxTaskError {
  const entry = catalogEntryOf(error)
  const result = toResultError(new Diagnostic({ code: error.code, why: publicWhy(error.code), fix: entry?.fix ?? readFix, docs: entry?.docs, cause: error.cause }))
  result.stack = error.stack
  return Object.assign(result, { status: statusFor(error), details: { ...error.details, message: error.message } })
}
