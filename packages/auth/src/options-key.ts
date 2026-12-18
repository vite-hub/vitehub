import { SecretEnv } from "@vite-hub/env"

const valueIds = new WeakMap<object, number>()
const precomputedKeys = new WeakMap<object, string>()
const accessorSentinel = Symbol("accessor")
let nextValueId = 0

type KeyMode = "callback" | "env" | "strict"

function identityKey(value: object): string {
  let id = valueIds.get(value)
  if (id === undefined) valueIds.set(value, id = nextValueId++)
  return `#${id}`
}

function isPlainData(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value)
  return Array.isArray(value) ? prototype === Array.prototype : prototype === Object.prototype || prototype === null
}

function writeKey(value: unknown, parts: string[], parents: Set<object>, mode: KeyMode): boolean {
  if (typeof value === "symbol") return false
  if (typeof value === "string") {
    parts.push(JSON.stringify(value))
    return true
  }
  if (value === null || (typeof value !== "object" && typeof value !== "function")) {
    parts.push(`${typeof value}:${String(value)}`)
    return true
  }
  const precomputed = precomputedKeys.get(value)
  if (precomputed !== undefined) {
    parts.push(precomputed)
    return true
  }
  if (typeof value === "function") {
    if (mode === "callback") {
      const source = Function.prototype.toString.call(value)
      if (!source.includes("[native code]")) {
        parts.push("fn:", JSON.stringify(source))
        return true
      }
    }
    parts.push(identityKey(value))
    return true
  }
  if (mode === "env" && value instanceof SecretEnv) {
    parts.push("secret:")
    return writeKey(value.unseal(), parts, parents, mode)
  }
  if (mode === "callback") {
    if (value instanceof Date) {
      parts.push(`date:${String(value.getTime())}`)
      return true
    }
    if (value instanceof RegExp) {
      parts.push(`regexp:${JSON.stringify(value.source)}/${value.flags}`)
      return true
    }
    if (value instanceof Set && !parents.has(value)) {
      parents.add(value)
      parts.push("set:[")
      for (const entry of value) {
        if (!writeKey(entry, parts, parents, mode)) return false
        parts.push(",")
      }
      parts.push("]")
      parents.delete(value)
      return true
    }
  }
  if (!isPlainData(value) || parents.has(value) || Object.getOwnPropertySymbols(value).length > 0) {
    parts.push(identityKey(value))
    return true
  }
  const names = Object.getOwnPropertyNames(value)
  const isEnvNamespace = mode === "env" && Object.getPrototypeOf(value) === null
  const values: unknown[] = []
  for (let index = 0; index < names.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, names[index]!)
    if (!descriptor || !("value" in descriptor)) {
      if (!isEnvNamespace) {
        parts.push(identityKey(value))
        return true
      }
      values.push(accessorSentinel)
      continue
    }
    values.push(descriptor.value)
  }
  parents.add(value)
  parts.push(Array.isArray(value) ? "[" : "{")
  for (let index = 0; index < names.length; index++) {
    parts.push(JSON.stringify(names[index]!), ":")
    const entry = values[index]
    if (entry === accessorSentinel) {
      parts.push("<accessor>,")
      continue
    }
    if (!writeKey(entry, parts, parents, mode)) return false
    parts.push(",")
  }
  parts.push(Array.isArray(value) ? "]" : "}")
  parents.delete(value)
  return true
}

/** Records a stable key for a cached object so repeated `optionsKey()` lookups skip traversing it. */
export function registerOptionsKey(value: object, key: string): void {
  precomputedKeys.set(value, key)
}

/**
 * A key that is equal only for values that Better Auth gets as equal options. Plain objects and arrays compare by
 * value. Functions, class instances, and bindings compare by identity, so a value that one request creates, such as an
 * adapter for its Cloudflare bindings, never gives its instance to another request. A symbol gives no key.
 */
export function optionsKey(value: unknown): string | undefined {
  const parts: string[] = []
  return writeKey(value, parts, new Set(), "strict") ? parts.join("") : undefined
}

/**
 * A key for options returned by a Definition callback that did not read `request`. Non-native functions compare by
 * source alongside the callback's tracked `env` key, while class instances and bindings still compare by identity.
 */
export function callbackOptionsKey(value: unknown): string | undefined {
  const parts: string[] = []
  return writeKey(value, parts, new Set(), "callback") ? parts.join("") : undefined
}

/**
 * A key for the `env` argument of a Definition callback. `SecretEnv` values compare by their unsealed value, null-prototype
 * namespaces skip async getter entries without invoking them, and bindings or class instances compare by identity.
 */
export function envOptionsKey(value: unknown): string | undefined {
  const parts: string[] = []
  return writeKey(value, parts, new Set(), "env") ? parts.join("") : undefined
}
