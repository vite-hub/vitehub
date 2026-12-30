/** A non-null object that is not an array. Functions do not pass. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** A non-null object. Arrays pass. Functions do not. */
export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

/** A non-null object or a function that is not an array. */
export function isRecordOrFunction(value: unknown): value is Record<string, unknown> {
  return Object(value) === value && !Array.isArray(value)
}

export { isRecord as isPlainObject }

function isIntrinsicPrototype(prototype: unknown, intrinsic: ArrayConstructor | ObjectConstructor): boolean {
  if (prototype === intrinsic.prototype) return true
  if (!isObject(prototype)) return false
  const constructor: unknown = Reflect.getOwnPropertyDescriptor(prototype, "constructor")?.value
  return typeof constructor === "function"
    && Reflect.getOwnPropertyDescriptor(constructor, "prototype")?.value === prototype
    && Function.prototype.toString.call(constructor) === Function.prototype.toString.call(intrinsic)
}

/** An object literal from any realm or a null-prototype object. */
export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false
  const prototype = Reflect.getPrototypeOf(value)
  return prototype === null || (Reflect.getPrototypeOf(prototype) === null && isIntrinsicPrototype(prototype, Object))
}

/** A plain array from any realm. Array subclasses do not pass. */
export function isPlainArray(value: unknown): value is unknown[] {
  if (!Array.isArray(value)) return false
  const prototype = Reflect.getPrototypeOf(value)
  return Array.isArray(prototype) && isIntrinsicPrototype(prototype, Array)
}

/** A shallow copy of a non-array object, or an empty object for any other value. */
export function cloneRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? { ...value } : {}
}

const sourceOrigin = Symbol.for("vitehub.source.origin")

interface SourceReaders {
  prepare?: unknown
  getKeys: unknown
  getItem: unknown
  getItems?: unknown
}

/** Workspace binding copies preserve the origin only while all plugin readers match. */
export function markSourceOrigin<T extends SourceReaders>(source: T, kind: string, ref?: string): T {
  const { prepare, getKeys, getItem, getItems } = source
  return Object.assign(source, { [sourceOrigin]: Object.freeze({ kind, ref, prepare, getKeys, getItem, getItems }) })
}

export function readSourceOrigin(source: SourceReaders): Record<string, unknown> | undefined {
  if (!(sourceOrigin in source) || !Object.hasOwn(source, sourceOrigin)) return
  const origin = source[sourceOrigin]
  if (isRecord(origin) && origin.prepare === source.prepare && origin.getKeys === source.getKeys
    && origin.getItem === source.getItem && origin.getItems === source.getItems) return origin
}
