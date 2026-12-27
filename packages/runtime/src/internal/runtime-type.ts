import { invariantError } from "@vite-hub/internal/invariant"
import { runtimeErrorDiagnostics } from "../error-diagnostics.ts"

export { runtimeErrorDiagnostics }
type RuntimeTypeMap = {
  bigint: bigint
  boolean: boolean
  function: CallableFunction
  number: number
  object: object | null
  string: string
  symbol: symbol
  undefined: undefined
}

/** Narrows opaque inputs without reading their properties. Kept for `@vite-hub/presets`; other packages use `typeof`. */
export function hasRuntimeType<TType extends keyof RuntimeTypeMap>(
  value: unknown,
  expected: TType,
): value is RuntimeTypeMap[TType] {
  switch (expected) {
    case "bigint":
    case "boolean":
    case "function":
    case "number":
    case "object":
    case "string":
    case "symbol":
    case "undefined": {
      const representation = typeof value
      return (representation === "undefined" && value !== undefined ? "function" : representation) === expected
    }
  }
  throw invariantError(`hasRuntimeType() receives only a key of RuntimeTypeMap, not ${String(expected)}`)
}

/** Marks an intentional structural boundary that TypeScript cannot express. */
export function asUnknownBoundary(value: unknown): unknown {
  return value
}

export function isRuntimeObject(value: unknown): value is object {
  return value !== null && Object(value) === value
}

/** Recognizes an `Error` from any realm, without reading its properties. */
export function isNativeError(value: unknown): value is Error {
  if (!isRuntimeObject(value)) return false
  try {
    const nativeIsError: unknown = Reflect.get(Error, "isError")
    if (typeof nativeIsError === "function") return nativeIsError(value) === true
    const nodeIsNativeError = globalThis.process?.getBuiltinModule?.("node:util")?.types?.isNativeError
    if (nodeIsNativeError) return nodeIsNativeError(value)
    return value instanceof Error || (!(Symbol.toStringTag in value) && Object.prototype.toString.call(value) === "[object Error]")
  }
  catch {
    return false
  }
}

function brandGetter(descriptor: PropertyDescriptor | undefined): ((this: unknown) => unknown) | undefined {
  return descriptor?.get
}

const blobSizeGetter = /* @__PURE__ */ brandGetter(globalThis.Blob && Object.getOwnPropertyDescriptor(globalThis.Blob.prototype, "size"))
const arrayBufferByteLengthGetter = /* @__PURE__ */ brandGetter(Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, "byteLength"))
const typedArrayPrototype: object | undefined = /* @__PURE__ */ Object.getPrototypeOf(Uint8Array.prototype)
const typedArrayTagGetter = /* @__PURE__ */ brandGetter(typedArrayPrototype && Object.getOwnPropertyDescriptor(typedArrayPrototype, Symbol.toStringTag))

function hasCommonNonNativePrototype(value: object): boolean {
  try {
    const prototype = Object.getPrototypeOf(value)
    return prototype === Object.prototype || prototype === null || prototype === Array.prototype
  }
  catch {
    return true
  }
}

function hasBrand(getter: ((this: unknown) => unknown) | undefined, value: unknown): boolean {
  if (!getter || value === null || typeof value !== "object" || hasCommonNonNativePrototype(value)) return false
  try {
    Reflect.apply(getter, value, [])
    return true
  }
  catch {
    return false
  }
}

/** Recognizes a `Blob` from any realm, through its internal slot. */
export function isRuntimeBlob(value: unknown): value is Blob {
  return hasBrand(blobSizeGetter, value)
}

/** Recognizes an `ArrayBuffer` from any realm, through its internal slot. */
export function isRuntimeArrayBuffer(value: unknown): value is ArrayBuffer {
  return hasBrand(arrayBufferByteLengthGetter, value)
}

/** Recognizes a `Uint8Array` from any realm. A `Buffer` counts, because it is a `Uint8Array`. */
export function isRuntimeUint8Array(value: unknown): value is Uint8Array {
  if (!typedArrayTagGetter || value === null || typeof value !== "object" || hasCommonNonNativePrototype(value)) return false
  try {
    return Reflect.apply(typedArrayTagGetter, value, []) === "Uint8Array"
  }
  catch {
    return false
  }
}

function captureResponseChecks() {
  const response: unknown = globalThis.Response
  return {
    response,
    status: typeof response === "function" ? Object.getOwnPropertyDescriptor(Response.prototype, "status")?.get : undefined,
    isProxy: globalThis.process?.getBuiltinModule?.("node:util")?.types.isProxy,
  }
}

const nativeResponseChecks = /* @__PURE__ */ captureResponseChecks()

function replacedResponseStatus(): ((this: unknown) => unknown) | undefined {
  const current: unknown = globalThis.Response
  if (typeof current !== "function" || current === nativeResponseChecks.response) return undefined
  const prototype: unknown = Reflect.get(current, "prototype")
  return isRuntimeObject(prototype) ? Object.getOwnPropertyDescriptor(prototype, "status")?.get : undefined
}

/**
 * Return whether `value` is a Response of this runtime: of the native class, or of the class that the server installed
 * as the global `Response`.
 * The `status` getter checks the internal Response slot, so a copied prototype, an object tagged `Response`,
 * and a Response from another Fetch implementation all fail. A proxy fails too. The check reads no property of `value`.
 */
export function isRuntimeResponse(value: unknown): value is Response {
  if (value === null || typeof value !== "object" || nativeResponseChecks.isProxy?.(value)) return false
  if (hasCommonNonNativePrototype(value)) return false
  const nativeStatus = nativeResponseChecks.status
  if (nativeStatus) {
    try {
      Reflect.apply(nativeStatus, value, [])
      return true
    }
    catch {
      // Non-Response objects throw when invoking the native Response status getter.
    }
  }
  const replacedStatus = replacedResponseStatus()
  if (replacedStatus) {
    try {
      Reflect.apply(replacedStatus, value, [])
      return true
    }
    catch {
      // Objects without the replaced Response brand throw when invoking its status getter.
    }
  }
  return false
}
