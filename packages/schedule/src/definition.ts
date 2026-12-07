import { isIanaTimeZone } from "@vite-hub/internal/runtime/time-zone"
import { isRecord as isPlainObject } from "@vite-hub/internal/object"
import { isStandardSchema } from "@vite-hub/internal/standard-schema"

import type { ScheduleDefinition, ScheduleDefinitionInput } from "./types.ts"
import { assertScheduleCronFields } from "./cron.ts"
import { scheduleErrorDiagnostics } from "./error-diagnostics.ts"
import { resolveAttemptPolicy } from "./runtime/attempts.ts"

const scheduleDefinitionKeys = new Set(["manual", "cron", "retries", "run", "schema", "timeZone", "timeout"])

function isCronString(value: unknown): value is string {
  return value !== null && value !== undefined && String(value) === value
}

function assertOwnDefinitionFields(input: Record<string, unknown>, keys: ReadonlySet<string>, message: string, diagnostic: (options: { message: string }) => Error): void {
  const inheritedKey = [...keys].find(key => key in input && !Object.hasOwn(input, key))
  if (inheritedKey) {
    throw diagnostic({ message: `${message} The "${inheritedKey}" option must be an own property.` })
  }
}

function validateCron(cron: unknown): asserts cron is string {
  if (typeof cron !== "string" || cron.trim() !== cron || cron.length === 0) {
    throw scheduleErrorDiagnostics.SCHEDULE_C0001({ message: "`defineSchedule()` requires a cron string." })
  }

  assertScheduleCronFields(cron, "`defineSchedule()`")
}

const positionalFormMessage = "`defineSchedule(cron, handler)` was removed. Pass one object: `defineSchedule({ cron: \"0 9 * * *\", run })`, with `manual` and `timeZone` in the same object."

export function defineSchedule<TResult = unknown>(input: Omit<ScheduleDefinitionInput<undefined, TResult>, "schema"> & { cron: string, schema?: never }): ScheduleDefinition<undefined, TResult> & { cron: string }
export function defineSchedule<TPayload = unknown, TResult = unknown, TInput = TPayload>(input: ScheduleDefinitionInput<TPayload, TResult, TInput>): ScheduleDefinition<TPayload, TResult, TInput>
export function defineSchedule<TPayload = unknown, TResult = unknown, TInput = TPayload>(input: ScheduleDefinitionInput<TPayload, TResult, TInput>, ...removed: unknown[]): ScheduleDefinition<TPayload, TResult, TInput> {
  if (isCronString(input) || removed.length) {
    throw scheduleErrorDiagnostics.SCHEDULE_C0007({ message: positionalFormMessage })
  }
  if (!isPlainObject(input)) {
    throw scheduleErrorDiagnostics.SCHEDULE_C0003({ message: "`defineSchedule()` expects an object with `cron` and `run`." })
  }

  if (Object.hasOwn(input, "handler")) {
    throw scheduleErrorDiagnostics.SCHEDULE_C0003({ message: "`defineSchedule()` no longer reads `handler`. Rename `handler` to `run`." })
  }
  if (!Object.hasOwn(input, "run")) {
    throw scheduleErrorDiagnostics.SCHEDULE_C0003({ message: "`defineSchedule()` expects an object with `run`, and `cron` unless code starts the Schedule with `useSchedule(name).start()`." })
  }
  assertOwnDefinitionFields(input, scheduleDefinitionKeys, "`defineSchedule()` does not accept inherited options.", scheduleErrorDiagnostics.SCHEDULE_C0004)

  const unknownKey = Object.keys(input).find(key => !scheduleDefinitionKeys.has(key))
  if (unknownKey) {
    throw scheduleErrorDiagnostics.SCHEDULE_C0004({ message: `\`defineSchedule()\` does not support the "${unknownKey}" option.` })
  }

  const hasCron = Object.hasOwn(input, "cron")
  if (hasCron) validateCron(input.cron)
  else if (input.timeZone !== undefined) {
    throw scheduleErrorDiagnostics.SCHEDULE_C0006({ message: "`defineSchedule()` timeZone needs a cron. A Schedule without cron takes its time zone from `useSchedule(name).start()`." })
  }

  if (typeof input.run !== "function") {
    throw scheduleErrorDiagnostics.SCHEDULE_C0005({ message: "`defineSchedule()` requires a `run` function." })
  }

  if (input.schema !== undefined) {
    if (!isStandardSchema(input.schema)) {
      throw scheduleErrorDiagnostics.SCHEDULE_C0006({ message: "`defineSchedule()` schema must be a Standard Schema, such as a Zod or Valibot schema." })
    }
    if (hasCron) {
      throw scheduleErrorDiagnostics.SCHEDULE_C0006({ message: "`defineSchedule()` schema needs a Schedule without cron. A run on cron has no payload." })
    }
  }

  if (input.manual !== undefined && input.manual !== true && input.manual !== false) {
    throw scheduleErrorDiagnostics.SCHEDULE_C0006({ message: "`defineSchedule()` manual must be a boolean." })
  }

  if (input.timeZone !== undefined && !isIanaTimeZone(input.timeZone)) {
    throw scheduleErrorDiagnostics.SCHEDULE_C0006({ message: "`defineSchedule()` timeZone must be an IANA time zone, such as \"Europe/Madrid\"." })
  }

  const policy = resolveAttemptPolicy(input)
  if (policy.timeoutMs !== undefined && policy.timeoutMs <= 0) {
    throw scheduleErrorDiagnostics.SCHEDULE_C0006({ message: "`defineSchedule()` timeout must be longer than 0, such as \"5m\"." })
  }

  const definition: ScheduleDefinition<TPayload, TResult, TInput> = hasCron
    ? { cron: input.cron, run: input.run }
    : { run: input.run, ...(input.schema === undefined ? {} : { schema: input.schema }) }
  if (input.timeZone !== undefined) {
    definition.timeZone = input.timeZone
  }
  if (input.retries !== undefined) definition.retries = input.retries
  if (input.timeout !== undefined) definition.timeout = input.timeout
  if (input.manual !== undefined) {
    definition.options = { manual: input.manual }
  }
  return definition
}
