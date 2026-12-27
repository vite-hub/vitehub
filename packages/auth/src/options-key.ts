const valueIds = new WeakMap<object, number>()
let nextValueId = 0

function identityKey(value: object): string {
  let id = valueIds.get(value)
  if (id === undefined) valueIds.set(value, id = nextValueId++)
  return `#${id}`
}

export function isPlainData(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false
  const prototype: unknown = Object.getPrototypeOf(value)
  return Array.isArray(value) ? prototype === Array.prototype : prototype === Object.prototype || prototype === null
}

function writeKey(value: unknown, parts: string[], parents: Set<object>): boolean {
  if (typeof value === "symbol") return false
  if (typeof value === "string") {
    parts.push(JSON.stringify(value))
    return true
  }
  if (value === null || (typeof value !== "object" && typeof value !== "function")) {
    parts.push(`${typeof value}:${String(value)}`)
    return true
  }
  if (!isPlainData(value) || parents.has(value) || Object.getOwnPropertySymbols(value).length > 0) {
    parts.push(identityKey(value))
    return true
  }
  const names = Object.getOwnPropertyNames(value)
  const values: unknown[] = []
  for (let index = 0; index < names.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, names[index]!)
    if (!descriptor || !("value" in descriptor)) {
      parts.push(identityKey(value))
      return true
    }
    values.push(descriptor.value)
  }
  parents.add(value)
  parts.push(Array.isArray(value) ? "[" : "{")
  for (let index = 0; index < names.length; index++) {
    parts.push(JSON.stringify(names[index]!), ":")
    if (!writeKey(values[index], parts, parents)) {
      parents.delete(value)
      return false
    }
    parts.push(",")
  }
  parts.push(Array.isArray(value) ? "]" : "}")
  parents.delete(value)
  return true
}

/**
 * A key that is equal only for values that Better Auth gets as equal options. Plain objects and arrays compare by
 * value. Functions, class instances, and bindings compare by identity, so a value that one request creates, such as an
 * adapter for its Cloudflare bindings, never gives its instance to another request. A symbol gives no key.
 */
export function optionsKey(value: unknown): string | undefined {
  if (typeof value === "symbol") return undefined
  if (typeof value === "string") return JSON.stringify(value)
  if (value === null || (typeof value !== "object" && typeof value !== "function")) {
    return `${typeof value}:${String(value)}`
  }
  const parts: string[] = []
  return writeKey(value, parts, new Set()) ? parts.join("") : undefined
}

/**
 * Canonical key for an environment/bindings record (plain object, Cloudflare Worker env wrapper, Proxy, or getter
 * object). Compares enumerable string properties in sorted key order so fresh per-request wrapper objects with
 * identical values and binding references share one key, while differing secrets, URLs, or per-request binding
 * instances stay strictly isolated.
 */
export function envRecordKey(record: Record<string, unknown> | undefined): string | undefined {
  if (record === undefined || record === null) return "null"
  const symbols = Object.getOwnPropertySymbols(record)
  for (let index = 0; index < symbols.length; index++) {
    if (Object.prototype.propertyIsEnumerable.call(record, symbols[index]!)) return identityKey(record)
  }
  const plain = isPlainData(record)
  let keys: string[]
  if (plain) {
    keys = Object.keys(record)
  }
  else {
    keys = []
    for (const key in record) keys.push(key)
    if (keys.length === 0) return identityKey(record)
  }
  if (keys.length > 1) keys.sort()
  let result = "{"
  let parents: Set<object> | undefined
  for (let index = 0; index < keys.length; index++) {
    const key = keys[index]!
    const value: unknown = Reflect.get(record, key)
    if (typeof value === "symbol") return undefined
    if (typeof value === "string") {
      result += `${key.length}:${key}=s:${value.length}:${value},`
    }
    else if (value === null || (typeof value !== "object" && typeof value !== "function")) {
      result += `${key.length}:${key}=${typeof value}:${String(value)},`
    }
    else if (!isPlainData(value)) {
      result += `${key.length}:${key}=i:${identityKey(value)},`
    }
    else {
      parents ??= new Set<object>([record])
      const parts: string[] = []
      if (!writeKey(value, parts, parents)) return undefined
      const serialized = parts.join("")
      result += `${key.length}:${key}=o:${serialized.length}:${serialized},`
    }
  }
  return `${result}}`
}
