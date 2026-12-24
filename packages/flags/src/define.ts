/**
 * `defineFlags()`: the flags of an app, from one `server/flags.ts`. It checks each flag when the module loads, so a
 * wrong default or name fails at build or start time, never in a request. It reads no Database and no user.
 */
import { flagsErrors } from "./errors.ts"

import type { AnyFlag, FlagsDefinition, FlagsShape } from "./types.ts"

const namePattern = /^[A-Za-z_$][\w$]*$/
const brand = Symbol.for("vitehub.flags.definition")

function invalid(message: string): never {
  throw flagsErrors.FLAGS_DEFINITION_INVALID({ message: `[vitehub] ${message}` })
}

function checkValues(name: string, values: unknown): readonly string[] {
  if (!Array.isArray(values) || values.length === 0 || !values.every((value): value is string => typeof value === "string" && value !== "")) invalid(`The \`values\` of the flag ${name} must be a list of one or more strings.`)
  if (new Set(values).size !== values.length) invalid(`The \`values\` of the flag ${name} contain a value two times.`)
  return values
}

function checkFlag(name: string, flag: unknown): void {
  if (!namePattern.test(name)) invalid(`The flag name ${JSON.stringify(name)} is not a JavaScript name. Use a name such as newEditor.`)
  if (typeof flag !== "object" || flag === null) invalid(`The flag ${name} must be an object with a \`default\`.`)
  const rawValues: unknown = Reflect.get(flag, "values")
  const values = rawValues === undefined ? undefined : checkValues(name, rawValues)
  for (const key of ["public", "userChoice"]) {
    const value: unknown = Reflect.get(flag, key)
    if (value !== undefined && typeof value !== "boolean") invalid(`The \`${key}\` of the flag ${name} must be true or false.`)
  }
  const fallback: unknown = Reflect.get(flag, "default")
  if (typeof fallback === "function") return
  if (values === undefined ? typeof fallback !== "boolean" : typeof fallback !== "string" || !values.includes(fallback)) {
    invalid(values === undefined
      ? `The \`default\` of the flag ${name} must be true, false, or a function. Add \`values\` for a flag with more than two values.`
      : `The \`default\` of the flag ${name} must be one of its values: ${values.join(", ")}.`)
  }
}

/** The flags of the app. Default-export it from `server/flags.ts`. */
export function defineFlags<const T extends FlagsShape<T>>(flags: T): FlagsDefinition<T> {
  if (typeof flags !== "object" || flags === null || Array.isArray(flags)) invalid("defineFlags() takes an object of flags, such as { newEditor: { default: false } }.")
  for (const [name, flag] of Object.entries(flags)) checkFlag(name, flag)
  return Object.freeze({ [brand]: true, flags: Object.freeze({ ...flags }) })
}

/** Whether a value is the result of `defineFlags()`. */
export function isFlagsDefinition(value: unknown): value is FlagsDefinition<Record<string, AnyFlag>> {
  return typeof value === "object" && value !== null && Reflect.get(value, brand) === true
}
