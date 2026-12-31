/*
 * Owns trace activity and trace payload normalization for runtime trace events.
 *
 * Callers rely on these invariants:
 * - Public payloads are deep-cloned (via a single-pass plain-value fast path or structuredClone fallback) only when
 *   cloning preserves enumerable fields and drops no unsupported state (CryptoKey, WebAssembly.Module,
 *   SharedArrayBuffer, modified RegExp, symbol keys, or accessors).
 * - Unsafe, hostile, or non-clonable payloads downgrade to `{ visibility: "private" }` without invoking getters.
 * - Plain objects (`Object.prototype` or `null` prototype) and arrays bypass native brand checks without throwing.
 *
 * This module does not project trace attributes, assign sequence numbers, or store trace log entries.
 */
import { isNativeError } from "./runtime-type.ts"
import type { TraceActivityContext, TraceEventPayload } from "../core.ts"

export function normalizedTraceActivity(activity: TraceActivityContext | undefined): TraceActivityContext | undefined {
  if (!activity || typeof activity !== "object") return
  try {
    if (Array.isArray(activity)) return
    const owner = Object.getOwnPropertyDescriptor(activity, "owner")
    const phase = Object.getOwnPropertyDescriptor(activity, "phase")
    if (!owner || !("value" in owner) || !phase || !("value" in phase)) return
    if (owner.value !== "agent" && owner.value !== "vitehub") return
    if (!["delivery", "execution", "setup", "teardown"].includes(phase.value)) return
    return { owner: owner.value, phase: phase.value }
  }
  catch {
    return
  }
}

function isPlainTraceObject(value: object): boolean {
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function reflectedMapEntries(value: unknown): Array<[unknown, unknown]> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return
  try {
    return Array.from(Map.prototype.entries.call(value))
  }
  catch {
    return
  }
}

function reflectedSetValues(value: unknown): unknown[] | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return
  try {
    return Array.from(Set.prototype.values.call(value))
  }
  catch {
    return
  }
}

function isCryptoKey(value: unknown): boolean {
  if (!value || typeof value !== "object") return false
  const CryptoKeyConstructor = Object.getOwnPropertyDescriptor(globalThis, "CryptoKey")?.value
  return typeof CryptoKeyConstructor === "function" && value instanceof CryptoKeyConstructor
}

interface WebAssemblyIntrinsics {
  Memory?: new (descriptor: { initial: number, maximum: number, shared: boolean }) => { buffer: ArrayBufferLike }
  Module?: (abstract new (...args: never[]) => object) & { exports: (module: unknown) => unknown }
}

function webAssembly(): WebAssemblyIntrinsics | undefined {
  // SAFETY: Node, Bun, Deno, workerd, and browsers define this standard global with the declared members.
  return (globalThis as { WebAssembly?: WebAssemblyIntrinsics }).WebAssembly
}

function isWebAssemblyModule(value: unknown): boolean {
  const Module = webAssembly()?.Module
  if (!value || typeof value !== "object" || !Module) return false
  if (value instanceof Module) return true
  if (Array.isArray(value)) return false
  try {
    Module.exports(value)
    return true
  }
  catch {
    return false
  }
}

function captureSharedBufferByteLength(): (() => unknown) | undefined {
  try {
    const Memory = webAssembly()?.Memory
    const sample = typeof SharedArrayBuffer === "function"
      ? new SharedArrayBuffer(0)
      : Memory && new Memory({ initial: 0, maximum: 1, shared: true }).buffer
    return sample ? Object.getOwnPropertyDescriptor(Object.getPrototypeOf(sample), "byteLength")?.get : undefined
  }
  catch {
    return
  }
}

const sharedBufferByteLength = /* @__PURE__ */ captureSharedBufferByteLength()

function isSharedArrayBuffer(value: unknown): boolean {
  if (!sharedBufferByteLength || !value || typeof value !== "object" || Array.isArray(value)) return false
  try {
    sharedBufferByteLength.call(value)
    return true
  }
  catch {
    return false
  }
}

function containsSharedArrayBuffer(value: unknown, seen?: Set<object>): boolean {
  if (!value || typeof value !== "object") return false
  const plain = isPlainTraceObject(value)
  const array = !plain && Array.isArray(value)
  if (!plain && !array) {
    if (isBareDate(value)) return false
    if (isSharedArrayBuffer(value)) return true
    const WebAssemblyMemory = webAssembly()?.Memory
    if (WebAssemblyMemory && value instanceof WebAssemblyMemory) {
      return isSharedArrayBuffer(value.buffer)
    }
  }
  const visited = seen ?? new Set<object>()
  if (visited.has(value)) return false
  visited.add(value)
  if (!plain && !array) {
    if (ArrayBuffer.isView(value)) return containsSharedArrayBuffer(value.buffer, visited)
    const mapEntries = reflectedMapEntries(value)
    if (mapEntries) {
      return mapEntries.some(([key, entry]) => containsSharedArrayBuffer(key, visited) || containsSharedArrayBuffer(entry, visited))
    }
    const setValues = reflectedSetValues(value)
    if (setValues) return setValues.some(entry => containsSharedArrayBuffer(entry, visited))
  }
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (descriptor !== undefined && "value" in descriptor && containsSharedArrayBuffer(descriptor.value, visited)) return true
  }
  return false
}

const regExpSourceGetter = /* @__PURE__ */ Object.getOwnPropertyDescriptor(RegExp.prototype, "source")?.get
const regExpFlagsGetter = /* @__PURE__ */ Object.getOwnPropertyDescriptor(RegExp.prototype, "flags")?.get

function reflectedRegExpState(value: unknown): { flags: string, lastIndex: number, source: string } | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return
  try {
    const source = regExpSourceGetter?.call(value)
    const flags = regExpFlagsGetter?.call(value)
    const lastIndex = Reflect.get(value, "lastIndex")
    if (typeof source !== "string" || typeof flags !== "string" || typeof lastIndex !== "number") return
    return { flags, lastIndex, source }
  }
  catch {
    return
  }
}

function reflectedArrayBufferViewState(value: unknown): { byteLength: number, kind: string } | undefined {
  if (!ArrayBuffer.isView(value)) return
  try {
    const bufferConstructor = Object.getOwnPropertyDescriptor(globalThis, "Buffer")?.value ?? globalThis.Buffer
    const isBuffer = typeof bufferConstructor === "function"
      ? Object.getOwnPropertyDescriptor(bufferConstructor, "isBuffer")?.value
      : undefined
    const isNodeBuffer = typeof isBuffer === "function"
      && Reflect.apply(isBuffer, bufferConstructor, [value]) === true
    const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype)
    if (isNodeBuffer) {
      const byteLength = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), "byteLength")?.get?.call(value)
      return typeof byteLength === "number" ? { byteLength, kind: "Buffer" } : undefined
    }
    const typedArrayTag = Object.getOwnPropertyDescriptor(typedArrayPrototype, Symbol.toStringTag)?.get?.call(value)
    if (typeof typedArrayTag === "string") {
      const byteLength = Object.getOwnPropertyDescriptor(typedArrayPrototype, "byteLength")?.get?.call(value)
      return typeof byteLength === "number" ? { byteLength, kind: typedArrayTag } : undefined
    }
    const dataViewByteLength = Object.getOwnPropertyDescriptor(DataView.prototype, "byteLength")?.get?.call(value)
    return typeof dataViewByteLength === "number" ? { byteLength: dataViewByteLength, kind: "DataView" } : undefined
  }
  catch {
    return
  }
}

interface ReflectedBlobState {
  intrinsicSymbols: ReadonlySet<symbol>
  lastModified?: number
  name?: string
  size: number
  type: string
}

function reflectedBlobState(value: unknown): ReflectedBlobState | undefined {
  const BlobConstructor = globalThis.Blob
  if (typeof BlobConstructor !== "function" || !(value instanceof BlobConstructor)) return
  try {
    const FileConstructor = globalThis.File
    const file = typeof FileConstructor === "function" && value instanceof FileConstructor ? value : undefined
    const intrinsic = file ? new FileConstructor([], "") : new BlobConstructor([])
    const size = Object.getOwnPropertyDescriptor(BlobConstructor.prototype, "size")?.get?.call(value)
    const type = Object.getOwnPropertyDescriptor(BlobConstructor.prototype, "type")?.get?.call(value)
    if (typeof size !== "number" || typeof type !== "string") return
    const state: ReflectedBlobState = {
      intrinsicSymbols: new Set(Reflect.ownKeys(intrinsic).filter((key): key is symbol =>
        typeof key === "symbol" && Object.getOwnPropertyDescriptor(intrinsic, key)?.enumerable === true
      )),
      size,
      type,
    }
    if (file) {
      const lastModified = Object.getOwnPropertyDescriptor(FileConstructor.prototype, "lastModified")?.get?.call(file)
      const name = Object.getOwnPropertyDescriptor(FileConstructor.prototype, "name")?.get?.call(file)
      if (typeof lastModified !== "number" || typeof name !== "string") return
      state.lastModified = lastModified
      state.name = name
    }
    return state
  }
  catch {
    return
  }
}

function containsUnsafeStructuredCloneState(value: unknown, seen?: Set<object>): boolean {
  if (!value || typeof value !== "object") return false
  const visited = seen ?? new Set<object>()
  if (visited.has(value)) return false
  const plain = isPlainTraceObject(value)
  const array = !plain && Array.isArray(value)
  if (!plain && !array) {
    if (isBareDate(value)) return false
    if (isCryptoKey(value) || isWebAssemblyModule(value)) return true
  }
  visited.add(value)
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (!descriptor?.enumerable) continue
    if (!("value" in descriptor) || containsUnsafeStructuredCloneState(descriptor.value, visited)) return true
  }
  for (const key of ["cause", "errors"] as const) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (descriptor && (!("value" in descriptor) || containsUnsafeStructuredCloneState(descriptor.value, visited))) return true
  }
  if (!plain && !array) {
    const mapEntries = reflectedMapEntries(value)
    if (mapEntries) {
      for (const [key, entry] of mapEntries) {
        if (containsUnsafeStructuredCloneState(key, visited) || containsUnsafeStructuredCloneState(entry, visited)) return true
      }
    }
    else {
      const setValues = reflectedSetValues(value)
      if (setValues) {
        for (const entry of setValues) {
          if (containsUnsafeStructuredCloneState(entry, visited)) return true
        }
      }
    }
  }
  return false
}

const dateGetTime = Date.prototype.getTime

function reflectedDateTime(value: unknown): number | undefined {
  try {
    return Reflect.apply(dateGetTime, value, [])
  }
  catch {
    return undefined
  }
}

function isBareDate(value: unknown): boolean {
  if (!value || typeof value !== "object") return false
  // doctor-disable-next-line typescript/boundaries/no-cross-realm-prototype-identity -- Only local Dates take this shortcut. Other realms use the full clone checks.
  return Object.getPrototypeOf(value) === Date.prototype && reflectedDateTime(value) !== undefined && Reflect.ownKeys(value).length === 0
}

const domExceptionNameGetter = /* @__PURE__ */ Object.getOwnPropertyDescriptor(globalThis.DOMException?.prototype ?? {}, "name")?.get
const domExceptionMessageGetter = /* @__PURE__ */ Object.getOwnPropertyDescriptor(globalThis.DOMException?.prototype ?? {}, "message")?.get
const domExceptionCodeGetter = /* @__PURE__ */ Object.getOwnPropertyDescriptor(globalThis.DOMException?.prototype ?? {}, "code")?.get

function reflectedDOMExceptionState(value: unknown): { code: number, message: string, name: string } | undefined {
  if (!domExceptionNameGetter || !domExceptionMessageGetter || !domExceptionCodeGetter) return undefined
  try {
    const name = Reflect.apply(domExceptionNameGetter, value, [])
    const message = Reflect.apply(domExceptionMessageGetter, value, [])
    const code = Reflect.apply(domExceptionCodeGetter, value, [])
    return typeof name === "string" && typeof message === "string" && typeof code === "number"
      ? { code, message, name }
      : undefined
  }
  catch {
    return undefined
  }
}

function isAggregateErrorValue(value: unknown): value is AggregateError {
  if (!isNativeError(value) || value.name !== "AggregateError") return false
  return Array.isArray(Reflect.get(value, "errors"))
}

function preservesEnumerableFields(source: unknown, snapshot: unknown, seen?: Map<object, object>): boolean {
  if (!source || typeof source !== "object") return true
  if (!snapshot || typeof snapshot !== "object") return false
  const visited = seen ?? new Map<object, object>()
  if (visited.has(source)) return visited.get(source) === snapshot
  visited.set(source, snapshot)

  const plain = isPlainTraceObject(source)
  const array = !plain && Array.isArray(source)
  let sourceBlob: ReflectedBlobState | undefined
  if (!plain && !array) {
    const sourceView = reflectedArrayBufferViewState(source)
    if (sourceView) {
      const snapshotView = reflectedArrayBufferViewState(snapshot)
      if (!snapshotView || sourceView.kind !== snapshotView.kind || sourceView.byteLength !== snapshotView.byteLength) return false
    }
    const sourceDateTime = reflectedDateTime(source)
    if (sourceDateTime !== undefined) {
      const snapshotDateTime = reflectedDateTime(snapshot)
      if (snapshotDateTime === undefined || !Object.is(sourceDateTime, snapshotDateTime)) return false
      if (isBareDate(source)) return true
    }
    const sourceRegExp = reflectedRegExpState(source)
    if (sourceRegExp) {
      const snapshotRegExp = reflectedRegExpState(snapshot)
      if (!snapshotRegExp
        || sourceRegExp.source !== snapshotRegExp.source
        || sourceRegExp.flags !== snapshotRegExp.flags
        || sourceRegExp.lastIndex !== snapshotRegExp.lastIndex) return false
    }
    sourceBlob = reflectedBlobState(source)
    if (sourceBlob) {
      const snapshotBlob = reflectedBlobState(snapshot)
      if (!snapshotBlob
        || sourceBlob.size !== snapshotBlob.size
        || sourceBlob.type !== snapshotBlob.type
        || sourceBlob.name !== snapshotBlob.name
        || sourceBlob.lastModified !== snapshotBlob.lastModified) return false
    }
  }
  const sourceAggregateErrors = Object.getOwnPropertyDescriptor(source, "errors")
  if (sourceAggregateErrors && "value" in sourceAggregateErrors) {
    const snapshotAggregateErrors = Object.getOwnPropertyDescriptor(snapshot, "errors")
    if (!snapshotAggregateErrors
      || !("value" in snapshotAggregateErrors)
      || !preservesEnumerableFields(sourceAggregateErrors.value, snapshotAggregateErrors.value, visited)) return false
  }
  if (!plain && !array) {
    if (isAggregateErrorValue(source)) {
      if (!isAggregateErrorValue(snapshot)
        || source.name !== snapshot.name
        || source.message !== snapshot.message
        || !preservesEnumerableFields(source.errors, snapshot.errors, visited)
        || !preservesEnumerableFields(source.cause, snapshot.cause, visited)) return false
    }
    else {
      const sourceDOMException = reflectedDOMExceptionState(source)
      if (sourceDOMException) {
        const snapshotDOMException = reflectedDOMExceptionState(snapshot)
        if (!snapshotDOMException
          || sourceDOMException.name !== snapshotDOMException.name
          || sourceDOMException.message !== snapshotDOMException.message
          || sourceDOMException.code !== snapshotDOMException.code) return false
      }
      else if (isNativeError(source)) {
        if (!isNativeError(snapshot)
          || source.name !== snapshot.name
          || source.message !== snapshot.message
          || !preservesEnumerableFields(source.cause, snapshot.cause, visited)) return false
      }
    }
  }

  for (const key of Reflect.ownKeys(source)) {
    const sourceDescriptor = Object.getOwnPropertyDescriptor(source, key)
    if (!sourceDescriptor?.enumerable) continue
    if (typeof key === "symbol") {
      if (sourceBlob?.intrinsicSymbols.has(key)) continue
      return false
    }
    if (!("value" in sourceDescriptor)) return false
    const snapshotDescriptor = Object.getOwnPropertyDescriptor(snapshot, key)
    if (!snapshotDescriptor || !("value" in snapshotDescriptor)) return false
    if (!preservesEnumerableFields(sourceDescriptor.value, snapshotDescriptor.value, visited)) return false
  }
  if (!plain && !array) {
    const sourceMapEntries = reflectedMapEntries(source)
    if (sourceMapEntries) {
      const snapshotEntries = reflectedMapEntries(snapshot)
      if (!snapshotEntries || sourceMapEntries.length !== snapshotEntries.length) return false
      return sourceMapEntries.every(([key, value], index) => {
        const snapshotEntry = snapshotEntries[index]
        return snapshotEntry !== undefined
          && preservesEnumerableFields(key, snapshotEntry[0], visited)
          && preservesEnumerableFields(value, snapshotEntry[1], visited)
      })
    }
    const sourceSetValues = reflectedSetValues(source)
    if (sourceSetValues) {
      const snapshotValues = reflectedSetValues(snapshot)
      if (!snapshotValues || sourceSetValues.length !== snapshotValues.length) return false
      return sourceSetValues.every((value, index) => preservesEnumerableFields(value, snapshotValues[index], visited))
    }
  }
  return true
}

const fastCloneBail: unique symbol = /* @__PURE__ */ Symbol("fast-clone-bail")
const fastCloneUnsafe: unique symbol = /* @__PURE__ */ Symbol("fast-clone-unsafe")
const maxFastCloneDepth = 32

function captureIsProxy(): ((value: unknown) => boolean) | undefined {
  return globalThis.process?.getBuiltinModule?.("node:util")?.types?.isProxy
}

const isProxyValue = /* @__PURE__ */ captureIsProxy()

function tryFastClonePlainTraceValue(value: unknown, seen?: Set<object>, depth = 0): unknown {
  if (value === null || typeof value !== "object") {
    if (typeof value === "function" || typeof value === "symbol") return fastCloneUnsafe
    if (typeof value === "undefined" && value !== undefined) return fastCloneBail
    return value
  }
  if (!isProxyValue) return fastCloneBail
  if (isProxyValue(value)) return fastCloneUnsafe
  if (depth > maxFastCloneDepth) return fastCloneBail
  if (seen) {
    if (seen.has(value)) return fastCloneBail
    seen.add(value)
  }

  if (Array.isArray(value)) {
    // doctor-disable-next-line typescript/boundaries/no-cross-realm-prototype-identity -- Only local arrays take this shortcut. Other realms use the full clone checks.
    if (Object.getPrototypeOf(value) !== Array.prototype) return fastCloneBail
    const length = value.length
    const keys = Reflect.ownKeys(value)
    if (keys.length !== length + 1) return fastCloneBail
    const out: unknown[] = Array<unknown>(length)
    let visited = seen
    for (let index = 0; index < length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, index)
      if (!descriptor || !descriptor.enumerable) return fastCloneBail
      if (!("value" in descriptor)) return fastCloneUnsafe
      const item = descriptor.value
      if (item === null || typeof item !== "object") {
        if (typeof item === "function" || typeof item === "symbol") return fastCloneUnsafe
        if (typeof item === "undefined" && item !== undefined) return fastCloneBail
        out[index] = item
        continue
      }
      if (!visited) {
        visited = new Set<object>()
        visited.add(value)
      }
      const cloned = tryFastClonePlainTraceValue(item, visited, depth + 1)
      if (cloned === fastCloneBail || cloned === fastCloneUnsafe) return cloned
      out[index] = cloned
    }
    return out
  }

  const prototype: unknown = Object.getPrototypeOf(value)
  // doctor-disable-next-line typescript/boundaries/no-cross-realm-prototype-identity -- Only local plain objects take this shortcut. Other realms use the full clone checks.
  if (prototype === Object.prototype || prototype === null) {
    const out: Record<string, unknown> = {}
    const keys = Reflect.ownKeys(value)
    let visited = seen
    for (let index = 0; index < keys.length; index += 1) {
      const key = keys[index]!
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      if (!descriptor) continue
      if (!descriptor.enumerable) {
        if (key === "cause" || key === "errors") return fastCloneBail
        continue
      }
      if (typeof key === "symbol") return fastCloneUnsafe
      if (!("value" in descriptor)) return fastCloneUnsafe
      const item = descriptor.value
      let cloned: unknown
      if (item === null || typeof item !== "object") {
        if (typeof item === "function" || typeof item === "symbol") return fastCloneUnsafe
        if (typeof item === "undefined" && item !== undefined) return fastCloneBail
        cloned = item
      }
      else {
        if (!visited) {
          visited = new Set<object>()
          visited.add(value)
        }
        cloned = tryFastClonePlainTraceValue(item, visited, depth + 1)
        if (cloned === fastCloneBail || cloned === fastCloneUnsafe) return cloned
      }
      if (key === "__proto__") {
        Object.defineProperty(out, key, { configurable: true, enumerable: true, value: cloned, writable: true })
      }
      else {
        out[key] = cloned
      }
    }
    return out
  }

  // doctor-disable-next-line typescript/boundaries/no-cross-realm-prototype-identity -- Only local Dates take this shortcut. Other realms use the full clone checks.
  if (prototype === Date.prototype) {
    const time = reflectedDateTime(value)
    if (time === undefined || Reflect.ownKeys(value).length !== 0) return fastCloneBail
    return new Date(time)
  }

  return fastCloneBail
}

export function normalizedTracePayload(payload: TraceEventPayload | undefined): TraceEventPayload | undefined {
  if (payload === undefined) return
  if (!payload || typeof payload !== "object") return { visibility: "private" }
  try {
    if (Array.isArray(payload)) return { visibility: "private" }
    const visibility = Object.getOwnPropertyDescriptor(payload, "visibility")
    if (!visibility || !("value" in visibility)) return { visibility: "private" }
    if (visibility.value === "public") {
      const value = Object.getOwnPropertyDescriptor(payload, "value")
      if (value && "value" in value) {
        const fast = tryFastClonePlainTraceValue(value.value)
        if (fast === fastCloneUnsafe) return { visibility: "private" }
        if (fast !== fastCloneBail) return { value: fast, visibility: "public" }
        if (!containsUnsafeStructuredCloneState(value.value)) {
          const snapshot = structuredClone(value.value)
          if (preservesEnumerableFields(value.value, snapshot) && !containsSharedArrayBuffer(snapshot)) {
            return { value: snapshot, visibility: "public" }
          }
        }
      }
    }
    if (visibility.value === "summary") {
      const summary = Object.getOwnPropertyDescriptor(payload, "summary")
      if (summary && "value" in summary && typeof summary.value === "string") {
        return { summary: summary.value, visibility: "summary" }
      }
    }
    if (visibility.value === "redacted") return { visibility: "redacted" }
  }
  catch {
    return { visibility: "private" }
  }
  return { visibility: "private" }
}
