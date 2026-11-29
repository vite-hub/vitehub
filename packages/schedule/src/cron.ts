import { parseCronExpression } from "cron-schedule"

import { scheduleErrorDiagnostics } from "./error-diagnostics.ts"

const cronFieldPattern = /^[^\s]+$/

/**
 * Throws when the Schedule runtime cannot run `cron`: `SCHEDULE_C0002` when it is not five fields,
 * `SCHEDULE_CRON_UNSUPPORTED` when the runtime cron parser rejects it.
 */
export function assertScheduleCron(cron: string, where: string): void {
  const fields = cron.split(/\s+/)
  if (fields.length !== 5 || !fields.every(field => cronFieldPattern.test(field))) {
    throw scheduleErrorDiagnostics.SCHEDULE_C0002({ message: `${where} cron must be a five-field cron expression.` })
  }
  try {
    parseCronExpression(cron)
  }
  catch (cause) {
    throw scheduleErrorDiagnostics.SCHEDULE_CRON_UNSUPPORTED({ cause, cron, reason: cause instanceof Error ? cause.message : String(cause), where })
  }
}
