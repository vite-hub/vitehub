import { isUnbrandedValue } from "./runtime-type.ts"

export function isDateValue(value: unknown): value is Date {
  if (isUnbrandedValue(value)) return false
  try {
    Date.prototype.getTime.call(value)
    return true
  }
  catch {
    return false
  }
}

export function arrayBufferByteLength(value: unknown): number | undefined {
  if (isUnbrandedValue(value)) return undefined
  try {
    const length = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, "byteLength")!.get!.call(value)
    // SAFETY: The intrinsic byteLength getter returns a number for a branded ArrayBuffer.
    return length as number
  }
  catch {
    const SharedArrayBufferConstructor = globalThis.SharedArrayBuffer
    if (typeof SharedArrayBufferConstructor === "function") {
      try {
        const length = Object.getOwnPropertyDescriptor(SharedArrayBufferConstructor.prototype, "byteLength")!.get!.call(value)
        // SAFETY: The intrinsic byteLength getter returns a number for a branded SharedArrayBuffer.
        return length as number
      }
      catch {
        // Not an ArrayBuffer or SharedArrayBuffer.
      }
    }
    return undefined
  }
}

export function isInstance<T>(value: unknown, constructor: Function & { prototype: T }): value is T {
  try {
    return value instanceof constructor
  }
  catch {
    return false
  }
}

export function isArray(value: unknown): value is unknown[] {
  try {
    return Array.isArray(value)
  }
  catch {
    return false
  }
}

export function isArrayBufferView(value: unknown): value is ArrayBufferView {
  try {
    return ArrayBuffer.isView(value)
  }
  catch {
    return false
  }
}

export function isAggregateErrorValue(value: Error): value is AggregateError {
  // SAFETY: Partial marks errors as optional, and isArray() checks it.
  return isInstance(value, AggregateError) || isArray((value as Partial<AggregateError>).errors)
}

export function isRegExpValue(value: unknown): value is RegExp {
  if (isUnbrandedValue(value)) return false
  try {
    Object.getOwnPropertyDescriptor(RegExp.prototype, "source")!.get!.call(value)
    return true
  }
  catch {
    return false
  }
}

export function reflectedSetValues(value: unknown): Iterator<unknown> | undefined {
  if (isUnbrandedValue(value)) return
  try {
    return Set.prototype.values.call(value)
  }
  catch {
    return
  }
}

export function reflectedMapEntries(value: unknown): IterableIterator<[unknown, unknown]> | undefined {
  if (!value || typeof value !== "object" || isUnbrandedValue(value)) return
  try {
    return Map.prototype.entries.call(value)
  }
  catch {
    return
  }
}
