import { Diagnostic } from "nostics"

import { toResultError } from "./result.ts"

import type { ResultError } from "./result.ts"

/** A capability with a limit, such as `{ max: "12h" }` for the longest delay that a host keeps. */
export interface CapabilityLimit {
  readonly [key: string]: string | number | boolean | readonly string[]
}

/** One capability: a flag, the names of the kinds that a host supports, or a limit. */
export type CapabilityValue = boolean | readonly string[] | CapabilityLimit

/** The capabilities of one driver as a flat object, such as `{ delay: { max: "12h" }, batch: true, pause: false }`. */
export type CapabilityFlags = Readonly<Record<string, CapabilityValue>>

/** The keys of `TFlags` whose value can be `false`. Each one needs a reason. */
export type CapabilityReasonKey<TFlags> = { [TKey in keyof TFlags]-?: false extends TFlags[TKey] ? TKey : never }[keyof TFlags] & string

/** Why a driver cannot do something: one reason for each `false` flag, and an optional reason for the other keys. */
export type CapabilityReasons<TFlags extends CapabilityFlags> =
  & { readonly [TKey in CapabilityReasonKey<TFlags>]: string }
  & { readonly [TKey in Exclude<keyof TFlags & string, CapabilityReasonKey<TFlags>>]?: string }

/** What {@link inspectCapabilities} returns: the driver, its flags, and the reason of each flag that has one. */
export interface CapabilityReport {
  driver: string
  flags: Record<string, CapabilityValue>
  reasons: Record<string, string>
}

/** The data of a `<PRIMITIVE>_OPERATION_UNSUPPORTED` error. */
export interface OperationUnsupportedData {
  driver: string
  operation: string
  reason: string
}

/** The code of the error that a primitive returns for an operation that its driver cannot run. */
export type OperationUnsupportedCode<TPrimitive extends string> = `${TPrimitive}_OPERATION_UNSUPPORTED`

const capabilityInfo = Symbol.for("vitehub.runtime.capabilities")

interface CapabilityInfo {
  driver: string
  reasons: Readonly<Record<string, string>>
}

function readInfo(capabilities: object): CapabilityInfo | undefined {
  const info: unknown = Reflect.get(capabilities, capabilityInfo)
  if (typeof info !== "object" || info === null) return undefined
  const driver: unknown = Reflect.get(info, "driver")
  const reasons: unknown = Reflect.get(info, "reasons")
  if (typeof driver !== "string" || typeof reasons !== "object" || reasons === null) return undefined
  return { driver, reasons: Object.fromEntries(Object.entries(reasons).filter((entry): entry is [string, string] => typeof entry[1] === "string")) }
}

/**
 * Declares what one driver can do. `flags` is the flat object that `handle.capabilities` returns. `reasons` gives the
 * reason of each `false` flag, and TypeScript fails when one is missing. The reason shows in the error `why`, in
 * `vitehub inspect capabilities`, and in the docs matrix. The result is frozen, and `JSON.stringify()` gives the flags.
 *
 * ```ts
 * const capabilities = defineDriverCapabilities("vercel", { pause: false, list: true }, {
 *   pause: "Vercel Workflow DevKit has no pause.",
 * })
 * ```
 */
export function defineDriverCapabilities<const TFlags extends CapabilityFlags>(
  driver: string,
  flags: TFlags,
  ...reasons: [CapabilityReasonKey<TFlags>] extends [never] ? [reasons?: CapabilityReasons<TFlags>] : [reasons: CapabilityReasons<TFlags>]
): TFlags {
  return freezeCapabilities(driver, flags, { ...reasons[0] })
}

function freezeCapabilities<TFlags extends CapabilityFlags>(driver: string, flags: TFlags, reasons: Record<string, string>): TFlags {
  const capabilities = { ...flags }
  for (const value of Object.values(capabilities)) if (typeof value === "object") Object.freeze(value)
  Object.defineProperty(capabilities, capabilityInfo, { value: Object.freeze({ driver, reasons: Object.freeze(reasons) }) })
  return Object.freeze(capabilities)
}

/** The value of a flag in an unavailable placeholder: `false`, an empty list, or a limit that is `false`. */
export type UnavailableCapabilityValue = false | readonly [] | { readonly [key: string]: false }

/**
 * The placeholder that `handle.capabilities` returns when the handle cannot read its driver: the primitive is off, or
 * the build does not know the driver. Pass every flag as `false` (an empty list for a list flag). Each flag gets the same
 * `reason`, and `unsupportedOperation()` shows it. `capabilities` never throws, so read it before a call.
 *
 * ```ts
 * const unavailable = unavailableCapabilities({ cancel: false, list: false }, "Workflow is disabled.")
 * ```
 */
export function unavailableCapabilities<const TFlags extends Readonly<Record<string, UnavailableCapabilityValue>>>(flags: TFlags, reason: string): TFlags {
  return freezeCapabilities("unavailable", flags, Object.fromEntries(Object.keys(flags).map(key => [key, reason])))
}

/** The driver, the flags and the reasons of an object from {@link defineDriverCapabilities}, or `undefined` for another object. */
export function inspectCapabilities(capabilities: unknown): CapabilityReport | undefined {
  if (typeof capabilities !== "object" || capabilities === null) return undefined
  const info = readInfo(capabilities)
  if (!info) return undefined
  const flags: Record<string, CapabilityValue> = {}
  for (const [key, value] of Object.entries(capabilities)) flags[key] = value
  return { driver: info.driver, flags, reasons: { ...info.reasons } }
}

/**
 * The error of an operation that the driver cannot run, with the code `<PRIMITIVE>_OPERATION_UNSUPPORTED` and the data
 * `{ operation, driver, reason }`. `operation` is the key of its flag. The reason comes from {@link defineDriverCapabilities},
 * or from `reason` when a call goes past a limit. Return it in the `[error, data]` tuple.
 *
 * ```ts
 * if (!capabilities.pause) return [unsupportedOperation("WORKFLOW", capabilities, "pause"), undefined]
 * ```
 */
export function unsupportedOperation<const TPrimitive extends Uppercase<string>, TFlags extends CapabilityFlags>(
  primitive: TPrimitive,
  capabilities: TFlags,
  operation: keyof TFlags & string,
  reason?: string,
): ResultError<OperationUnsupportedCode<TPrimitive>, OperationUnsupportedData> {
  const info = readInfo(capabilities)
  const driver = info?.driver ?? "unknown"
  const data: OperationUnsupportedData = { driver, operation, reason: reason ?? info?.reasons[operation] ?? `The ${driver} driver does not support it.` }
  const code: OperationUnsupportedCode<TPrimitive> = `${primitive}_OPERATION_UNSUPPORTED`
  const error = toResultError(new Diagnostic<OperationUnsupportedData, OperationUnsupportedCode<TPrimitive>>({
    code,
    data,
    docs: "https://vitehub.dev/docs/reference/grammar#capabilities",
    fix: `Read \`capabilities.${operation}\` before you call it, or use a driver that supports it. The hosts page of the primitive lists each driver.`,
    why: `The ${driver} driver cannot run \`${operation}\`. ${data.reason}`,
  }))
  Object.defineProperty(error, "status", { configurable: true, enumerable: false, value: 501 })
  return error
}
