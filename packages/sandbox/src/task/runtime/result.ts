import { defineErrors, type ViteHubError } from '@vite-hub/runtime'

import { sandboxTaskErrorDiagnostics } from '../error-diagnostics'

export const sandboxTaskRunErrors = /*#__PURE__*/ defineErrors({
  docs: 'https://vitehub.dev/docs/sandbox/diagnostics',
  codes: {
    // Runtime error.
    SANDBOX_TASK_RUN_FAILED: {
      why: ({ name, code }: { name: string, code: string }) => `Sandbox Task ${JSON.stringify(name)} failed with ${code}.`,
      fix: ({ failureFix }: { failureFix?: string }) => failureFix ?? 'Read `error.cause` for the message, `details`, and process output of the failure. `error.data.code` is its code, such as `SANDBOX_TASK_TIMEOUT`.',
      data: ({ name, code }: { name: string, code: string }) => ({ name, code }),
    },
  },
})

function statusFor(error: ViteHubError<`SANDBOX_TASK_${string}`>) {
  const status = error.details?.httpStatus
  if (Number.isInteger(status) && Number(status) >= 400 && Number(status) <= 599)
    return Number(status)
  if (error.code === 'SANDBOX_TASK_TIMEOUT' || error.code === 'SANDBOX_TASK_PREPARATION_TIMEOUT') return 504
  if (error.code.includes('NOT_FOUND')) return 404
  if (error.code.includes('VALIDATION')) return 400
  return 500
}

function catalogFixOf(error: ViteHubError<`SANDBOX_TASK_${string}`>) {
  if (!Object.hasOwn(sandboxTaskErrorDiagnostics, error.code))
    return undefined
  let current: unknown = error
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
    const fix: unknown = Reflect.get(current, 'fix')
    if (Reflect.get(current, 'code') === error.code && typeof fix === 'string' && fix)
      return fix
    current = Reflect.get(current, 'cause')
  }
  return undefined
}

/**
 * The error that `runSandboxTask()` returns. The failure stays in `cause`, so `toResponse(error)` sends no process
 * output. When the failure has a named catalog code, its fix becomes the fix of this error.
 */
export function runFailed(name: string, error: ViteHubError<`SANDBOX_TASK_${string}`>) {
  const failure = sandboxTaskRunErrors.SANDBOX_TASK_RUN_FAILED({ name, code: error.code, failureFix: catalogFixOf(error), cause: error })
  return Object.defineProperty(failure, 'status', { configurable: true, value: statusFor(error) })
}
