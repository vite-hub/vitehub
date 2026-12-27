import { isUnbrandedValue } from "./runtime-type.ts"

const builtinTags = [
  "[object Date]",
  "[object RegExp]",
  "[object URL]",
  "[object URLSearchParams]",
  "[object ArrayBuffer]",
  "[object SharedArrayBuffer]",
  "[object Map]",
  "[object Set]",
  "[object Number]",
  "[object String]",
  "[object Boolean]",
  "[object BigInt]",
  "[object Symbol]",
] as const

const regExpSourceGetter = Object.getOwnPropertyDescriptor(RegExp.prototype, "source")!.get!
const regExpFlagsGetter = Object.getOwnPropertyDescriptor(RegExp.prototype, "flags")!.get!
function resolveUrlHrefGetter() {
  for (let prototype: object | null = URL.prototype; prototype; prototype = Object.getPrototypeOf(prototype)) {
    const getter = Object.getOwnPropertyDescriptor(prototype, "href")?.get
    if (getter) return getter
  }
  return URL.prototype.toString
}

const urlHrefGetter = resolveUrlHrefGetter()
const arrayBufferByteLengthGetter = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, "byteLength")!.get!
const sharedArrayBufferByteLengthGetter = typeof SharedArrayBuffer === "undefined"
  ? undefined
  : Object.getOwnPropertyDescriptor(SharedArrayBuffer.prototype, "byteLength")!.get!
const mapSizeGetter = Object.getOwnPropertyDescriptor(Map.prototype, "size")!.get!
const setSizeGetter = Object.getOwnPropertyDescriptor(Set.prototype, "size")!.get!
const objectConstructorString = Function.prototype.toString.call(Object)

const prototypeBuiltinTags = new Map<object, string>([
  [Object.prototype, ""],
  [Date.prototype, "[object Date]"],
  [RegExp.prototype, "[object RegExp]"],
  [URL.prototype, "[object URL]"],
  [URLSearchParams.prototype, "[object URLSearchParams]"],
  [ArrayBuffer.prototype, "[object ArrayBuffer]"],
  ...(typeof SharedArrayBuffer === "undefined" ? [] : [[SharedArrayBuffer.prototype, "[object SharedArrayBuffer]"] as const]),
  [Map.prototype, "[object Map]"],
  [Set.prototype, "[object Set]"],
  [Number.prototype, "[object Number]"],
  [String.prototype, "[object String]"],
  [Boolean.prototype, "[object Boolean]"],
  [BigInt.prototype, "[object BigInt]"],
  [Symbol.prototype, "[object Symbol]"],
])

function hasBuiltinSlot(value: unknown, tag: string): boolean {
  try {
    switch (tag) {
      case "[object Date]": Date.prototype.getTime.call(value); return true
      case "[object RegExp]": regExpSourceGetter.call(value); return true
      case "[object URL]": urlHrefGetter.call(value); return true
      case "[object URLSearchParams]": URLSearchParams.prototype.toString.call(value); return true
      case "[object ArrayBuffer]": arrayBufferByteLengthGetter.call(value); return true
      case "[object SharedArrayBuffer]":
        if (!sharedArrayBufferByteLengthGetter) return false
        sharedArrayBufferByteLengthGetter.call(value)
        return true
      case "[object Map]": mapSizeGetter.call(value); return true
      case "[object Set]": setSizeGetter.call(value); return true
      case "[object Number]": Number.prototype.valueOf.call(value); return true
      case "[object String]": String.prototype.valueOf.call(value); return true
      case "[object Boolean]": Boolean.prototype.valueOf.call(value); return true
      case "[object BigInt]": BigInt.prototype.valueOf.call(value); return true
      case "[object Symbol]": Symbol.prototype.valueOf.call(value); return true
      default: return false
    }
  }
  catch {
    return false
  }
}

/** Recognizes a built-in object from any realm through its internal slot. */
export function isBuiltinObject(value: unknown, tag: string): boolean {
  if (isUnbrandedValue(value)) return false
  try {
    if (Array.isArray(value)) return false
  }
  catch {
    return false
  }
  return hasBuiltinSlot(value, tag)
}

function builtinObjectTag(value: unknown): string {
  if (isUnbrandedValue(value)) return ""
  try {
    if (Array.isArray(value)) return ""
    for (let current: unknown = Object.getPrototypeOf(value); typeof current === "object" && current !== null; current = Object.getPrototypeOf(current)) {
      const candidate = prototypeBuiltinTags.get(current)
      if (candidate !== undefined) return candidate && hasBuiltinSlot(value, candidate) ? candidate : ""
    }
  }
  catch {
    return ""
  }
  for (const tag of builtinTags) {
    if (hasBuiltinSlot(value, tag)) return tag
  }
  return ""
}

function isPlainObjectPrototype(prototype: unknown): boolean {
  if (prototype === Object.prototype || prototype === null) return true
  try {
    const constructor = Object.getOwnPropertyDescriptor(prototype, "constructor")?.value
    return typeof constructor === "function"
      && Object.getOwnPropertyDescriptor(constructor, "prototype")?.value === prototype
      && Function.prototype.toString.call(constructor) === objectConstructorString
  }
  catch {
    return false
  }
}

function copySnapshotProperties(source: object, target: object, seen: WeakMap<object, unknown>, skip?: PropertyKey): void {
  for (const key of Reflect.ownKeys(source)) {
    if (key === skip) continue
    const descriptor = Object.getOwnPropertyDescriptor(source, key)
    if (!descriptor) continue
    if ("value" in descriptor) descriptor.value = snapshotCapabilityData(descriptor.value, seen)
    Object.defineProperty(target, key, descriptor)
  }
}

function snapshotBoxedValue(value: object, tag: string, seen: WeakMap<object, unknown>): object | undefined {
  let snapshot: object
  try {
    switch (tag) {
      case "[object Number]": snapshot = Object(Number.prototype.valueOf.call(value)); break
      case "[object String]": snapshot = Object(String.prototype.valueOf.call(value)); break
      case "[object Boolean]": snapshot = Object(Boolean.prototype.valueOf.call(value)); break
      case "[object BigInt]": snapshot = Object(BigInt.prototype.valueOf.call(value)); break
      case "[object Symbol]": snapshot = Object(Symbol.prototype.valueOf.call(value)); break
      default: return undefined
    }
  }
  catch {
    return undefined
  }
  seen.set(value, snapshot)
  copySnapshotProperties(value, snapshot, seen)
  return snapshot
}

function viewBytes(view: ArrayBufferView): Uint8Array | undefined {
  try {
    return new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
  }
  catch (error) {
    if (!(error instanceof TypeError)) throw error
    return undefined
  }
}

class ViewSnapshot {
  readonly prototype: unknown
  readonly bytes: Uint8Array | undefined

  constructor(view: ArrayBufferView) {
    this.prototype = Object.getPrototypeOf(view)
    const bytes = viewBytes(view)
    this.bytes = bytes && new Uint8Array(bytes)
  }
}

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((byte, index) => byte === right[index])
}

function bufferBytes(value: object): Uint8Array {
  // SAFETY: The caller has verified the buffer internal slot with the intrinsic byteLength getter.
  return new Uint8Array(value as ArrayBufferLike)
}

function mapEntries(value: object): Iterable<readonly [unknown, unknown]> {
  // SAFETY: The intrinsic Map iterator validates its receiver and yields key/value pairs.
  return Map.prototype.entries.call(value) as Iterable<readonly [unknown, unknown]>
}

function setEntries(value: object): Iterable<unknown> {
  // SAFETY: The intrinsic Set iterator validates its receiver and yields unknown values.
  return Set.prototype.values.call(value) as Iterable<unknown>
}

/** Copy supported mutable data for comparison. Keep functions and opaque objects by reference. */
export function snapshotCapabilityData(value: unknown, seen: WeakMap<object, unknown> = new WeakMap()): unknown {
  if (!value || typeof value !== "object") return value
  const existing = seen.get(value)
  if (existing) return existing
  if (ArrayBuffer.isView(value)) {
    const snapshot = new ViewSnapshot(value)
    seen.set(value, snapshot)
    return snapshot
  }
  const tag = builtinObjectTag(value)
  if (tag) {
    if (tag === "[object Date]") {
      try { return new Date(Date.prototype.getTime.call(value)) }
      catch { return value }
    }
    if (tag === "[object RegExp]") {
      try {
        // SAFETY: The intrinsic RegExp source getter returns a string after validating the receiver.
        const source = regExpSourceGetter.call(value) as string
        // SAFETY: The intrinsic RegExp flags getter returns a string.
        const flags = regExpFlagsGetter.call(value) as string
        const snapshot = new RegExp(source, flags)
        // SAFETY: Preserve the branded RegExp lastIndex slot verbatim, including user-assigned values outside its declared number type.
        snapshot.lastIndex = Reflect.get(value, "lastIndex") as number
        return snapshot
      }
      catch { return value }
    }
    if (tag === "[object URL]") {
      try {
        // SAFETY: The intrinsic URL href getter validates the receiver and returns a string.
        const href = urlHrefGetter.call(value) as string
        return new URL(href)
      }
      catch { return value }
    }
    if (tag === "[object URLSearchParams]") {
      try { return new URLSearchParams(URLSearchParams.prototype.toString.call(value)) }
      catch { return value }
    }
    if (tag === "[object ArrayBuffer]") {
      try {
        // SAFETY: The intrinsic ArrayBuffer byteLength getter validates the receiver and returns a number.
        const byteLength = arrayBufferByteLengthGetter.call(value) as number
        const snapshot = new ArrayBuffer(byteLength)
        new Uint8Array(snapshot).set(bufferBytes(value))
        return snapshot
      }
      catch { return value }
    }
    if (tag === "[object SharedArrayBuffer]" && sharedArrayBufferByteLengthGetter && typeof SharedArrayBuffer !== "undefined") {
      try {
        // SAFETY: The intrinsic SharedArrayBuffer byteLength getter validates the receiver and returns a number.
        const byteLength = sharedArrayBufferByteLengthGetter.call(value) as number
        const snapshot = new SharedArrayBuffer(byteLength)
        new Uint8Array(snapshot).set(bufferBytes(value))
        return snapshot
      }
      catch { return value }
    }
    const boxed = snapshotBoxedValue(value, tag, seen)
    if (boxed) return boxed
    if (tag === "[object Map]") {
      const snapshot = new Map<unknown, unknown>()
      seen.set(value, snapshot)
      try {
        for (const [key, entry] of mapEntries(value)) snapshot.set(snapshotCapabilityData(key, seen), snapshotCapabilityData(entry, seen))
        return snapshot
      }
      catch {
        seen.delete(value)
        return value
      }
    }
    if (tag === "[object Set]") {
      const snapshot = new Set<unknown>()
      seen.set(value, snapshot)
      try {
        for (const entry of setEntries(value)) snapshot.add(snapshotCapabilityData(entry, seen))
        return snapshot
      }
      catch {
        seen.delete(value)
        return value
      }
    }
  }
  const prototype = Object.getPrototypeOf(value)
  if (!Array.isArray(value) && !isPlainObjectPrototype(prototype)) return value
  const snapshot = Array.isArray(value) ? Object.setPrototypeOf([], prototype) : Object.create(prototype)
  seen.set(value, snapshot)
  copySnapshotProperties(value, snapshot, seen)
  return snapshot
}

function compareCapabilityProperties(left: object, right: object, seen: WeakMap<object, object>): boolean {
  const leftKeys = Reflect.ownKeys(left)
  const rightKeys = Reflect.ownKeys(right)
  if (leftKeys.length !== rightKeys.length || leftKeys.some((key, index) => key !== rightKeys[index])) return false
  return leftKeys.every(key => {
    const leftDescriptor = Object.getOwnPropertyDescriptor(left, key)
    const rightDescriptor = Object.getOwnPropertyDescriptor(right, key)
    if (!leftDescriptor || !rightDescriptor) return false
    if ("value" in leftDescriptor || "value" in rightDescriptor) {
      return "value" in leftDescriptor && "value" in rightDescriptor && capabilityDataEqual(leftDescriptor.value, rightDescriptor.value, seen)
    }
    return leftDescriptor.get === rightDescriptor.get && leftDescriptor.set === rightDescriptor.set
  })
}

export function capabilityDataEqual(left: unknown, right: unknown, seen = new WeakMap<object, object>()): boolean {
  if (Object.is(left, right)) return true
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false
  if (right instanceof ViewSnapshot) {
    if (!ArrayBuffer.isView(left) || Object.getPrototypeOf(left) !== right.prototype) return false
    const bytes = viewBytes(left)
    if (!bytes || !right.bytes) return bytes === right.bytes
    return equalBytes(bytes, right.bytes)
  }
  if (ArrayBuffer.isView(left)) return false
  const matched = seen.get(left)
  if (matched === right) return true
  seen.set(left, right)
  const leftTag = builtinObjectTag(left)
  const rightTag = builtinObjectTag(right)
  if (leftTag !== rightTag) return false
  if (leftTag) {
    if (leftTag === "[object Date]") {
      try {
        const getTime = Date.prototype.getTime
        return Object.is(getTime.call(left), getTime.call(right))
      }
      catch { return false }
    }
    if (leftTag === "[object RegExp]") {
      try {
        return regExpSourceGetter.call(left) === regExpSourceGetter.call(right)
          && regExpFlagsGetter.call(left) === regExpFlagsGetter.call(right)
          && Object.is(Reflect.get(left, "lastIndex"), Reflect.get(right, "lastIndex"))
      }
      catch { return false }
    }
    if (leftTag === "[object URL]") {
      try {
        return urlHrefGetter.call(left) === urlHrefGetter.call(right)
      }
      catch { return false }
    }
    if (leftTag === "[object URLSearchParams]") {
      try { return URLSearchParams.prototype.toString.call(left) === URLSearchParams.prototype.toString.call(right) }
      catch { return false }
    }
    if (leftTag === "[object ArrayBuffer]" || leftTag === "[object SharedArrayBuffer]") {
      try {
        const byteLengthGetter = leftTag === "[object ArrayBuffer]"
          ? arrayBufferByteLengthGetter
          : sharedArrayBufferByteLengthGetter!
        byteLengthGetter.call(left)
        byteLengthGetter.call(right)
        return equalBytes(bufferBytes(left), bufferBytes(right))
      }
      catch { return false }
    }
    if (leftTag === "[object Map]") {
      try {
        if (mapSizeGetter.call(left) !== mapSizeGetter.call(right)) return false
        const leftEntries = [...mapEntries(left)]
        const rightEntries = [...mapEntries(right)]
        return leftEntries.every(([key, value], index) => capabilityDataEqual(key, rightEntries[index]?.[0], seen) && capabilityDataEqual(value, rightEntries[index]?.[1], seen))
      }
      catch { return false }
    }
    if (leftTag === "[object Set]") {
      try {
        if (setSizeGetter.call(left) !== setSizeGetter.call(right)) return false
        const rightEntries = [...setEntries(right)]
        return [...setEntries(left)].every((value, index) => capabilityDataEqual(value, rightEntries[index], seen))
      }
      catch { return false }
    }
    if (leftTag === "[object Number]" || leftTag === "[object String]" || leftTag === "[object Boolean]" || leftTag === "[object BigInt]" || leftTag === "[object Symbol]") {
      try {
        // SAFETY: Each selected intrinsic valueOf validates its receiver and returns the corresponding primitive; comparison only needs unknown.
        const valueOf = (leftTag === "[object Number]" ? Number.prototype.valueOf
          : leftTag === "[object String]" ? String.prototype.valueOf
            : leftTag === "[object Boolean]" ? Boolean.prototype.valueOf
              : leftTag === "[object BigInt]" ? BigInt.prototype.valueOf
                : Symbol.prototype.valueOf) as (this: unknown) => unknown
        if (!Object.is(valueOf.call(left), valueOf.call(right))) return false
      }
      catch { return false }
      return compareCapabilityProperties(left, right, seen)
    }
  }
  const leftPrototype = Object.getPrototypeOf(left)
  const rightPrototype = Object.getPrototypeOf(right)
  if (Array.isArray(left) !== Array.isArray(right) || leftPrototype !== rightPrototype) return false
  if (!Array.isArray(left) && !isPlainObjectPrototype(leftPrototype)) return Object.is(left, right)
  return compareCapabilityProperties(left, right, seen)
}
