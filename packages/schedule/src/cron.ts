import { parseCronExpression } from "cron-schedule"

import { scheduleErrorDiagnostics } from "./error-diagnostics.ts"

const cronFieldPattern = /^[^\s]+$/

export function assertScheduleCronFields(cron: string, where: string): void {
  const fields = cron.split(/\s+/)
  if (fields.length !== 5 || !fields.every(field => cronFieldPattern.test(field))) {
    throw scheduleErrorDiagnostics.SCHEDULE_C0002({ message: `${where} cron must be a five-field cron expression.` })
  }
}

export function parseScheduleCronExpression(cron: string, where: string) {
  assertScheduleCronFields(cron, where)
  try {
    return parseCronExpression(cron)
  }
  catch (cause) {
    throw scheduleErrorDiagnostics.SCHEDULE_CRON_UNSUPPORTED({ cause, cron, reason: cause instanceof Error ? cause.message : String(cause), where })
  }
}
