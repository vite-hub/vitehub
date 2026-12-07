import { parseDuration, type Duration } from '@vite-hub/runtime/duration'
import { sandboxTaskErrorDiagnostics } from './error-diagnostics.ts'

const maxTimeout = 2_147_483_647

export function readSandboxTaskTimeout(timeout: Duration, option: 'timeout' | 'vitehub.sandboxTask.timeout' = 'timeout'): number {
  const milliseconds = parseDuration(timeout, option, 'ceil')
  if (milliseconds > 0 && milliseconds <= maxTimeout) return milliseconds

  const range = `must be longer than 0 and no longer than ${maxTimeout} milliseconds.`
  if (option === 'vitehub.sandboxTask.timeout')
    throw sandboxTaskErrorDiagnostics.SANDBOX_TASK_R0060({ message: `[vitehub] Sandbox package manifest "${option}" ${range}` })
  throw sandboxTaskErrorDiagnostics.SANDBOX_TASK_R0070({ message: `[vitehub] Sandbox Task timeout ${range}` })
}
