import { markdownTemplateErrorDiagnostics as diagnostics } from "./error-diagnostics.ts"
import { resolveAttributes } from "comark/render"
import type { NodeRenderData } from "comark/render"

const NOT_FOUND = Symbol("notFound")
const SNAP_STATE = Symbol("snapState")
const SMALL_LAZY_OBJECT_LIMIT = 4

function isObjectLike(value: unknown): value is object {
  return Boolean(value) && (typeof value === "object" || typeof value === "function")
}

function pathValueAt(value: unknown, parts: string[], start: number): unknown {
  if (start === parts.length) return value
  if (!isObjectLike(value)) return NOT_FOUND
  const remaining = parts.length - start
  if (remaining === 1) {
    const key = parts[start]!
    return Object.hasOwn(value, key) ? Reflect.get(value, key) : NOT_FOUND
  }
  for (let length = remaining; length > 0; length--) {
    let key: string
    if (length === 1) key = parts[start]!
    else if (length === 2) key = `${parts[start]!}.${parts[start + 1]!}`
    else key = parts.slice(start, start + length).join(".")
    if (!Object.hasOwn(value, key)) continue
    const resolved = pathValueAt(Reflect.get(value, key), parts, start + length)
    if (resolved !== NOT_FOUND) return resolved
  }
  return NOT_FOUND
}

export function resolvePathValue(value: unknown, path: string): unknown {
  if (!isObjectLike(value)) return NOT_FOUND
  const firstDot = path.indexOf(".")
  if (firstDot === -1) {
    return Object.hasOwn(value, path) ? Reflect.get(value, path) : NOT_FOUND
  }
  const secondDot = path.indexOf(".", firstDot + 1)
  if (secondDot === -1) {
    if (Object.hasOwn(value, path)) return Reflect.get(value, path)
    const head = path.slice(0, firstDot)
    if (!Object.hasOwn(value, head)) return NOT_FOUND
    const next = Reflect.get(value, head)
    if (!isObjectLike(next)) return NOT_FOUND
    const tail = path.slice(firstDot + 1)
    return Object.hasOwn(next, tail) ? Reflect.get(next, tail) : NOT_FOUND
  }
  return pathValueAt(value, path.split("."), 0)
}

const jsonLiteralStartPattern = /^\s*(?:["[{\d-]|(?:true|false|null)(?:\s|$))/

export function isJsonLiteral(value: string): boolean {
  if (value === "true" || value === "false" || value === "null") return true
  if (value.length === 0) return false
  const first = value.charCodeAt(0)
  if (((first >= 65 && first <= 90) || (first >= 97 && first <= 122) || first === 95)
    && first !== 116 && first !== 102 && first !== 110) {
    return false
  }
  if (!jsonLiteralStartPattern.test(value)) return false
  try {
    JSON.parse(value)
    return true
  }
  catch {
    return false
  }
}

function bindingRoot(value: string): string | undefined {
  if (isJsonLiteral(value)) return undefined
  const dot = value.indexOf(".")
  return dot === -1 ? value : value.slice(0, dot)
}

const bindingRoots: ReadonlySet<string> = new Set(["data", "frontmatter", "meta", "props"])

/** Rejects a bound path that starts with no known name, such as `{{ name }}` from templates before `data.` paths. `inScope` accepts the item names of the enclosing `::each` blocks. */
export function assertBindingRoot(value: string, inScope: (root: string) => boolean = () => false): void {
  const root = bindingRoot(value)
  if (root !== undefined && !bindingRoots.has(root) && !inScope(root)) throw diagnostics.MARKDOWN_TEMPLATE_BINDING_OUTSIDE_DATA({ path: value })
}

export function isBindingRoot(name: string): boolean {
  return bindingRoots.has(name)
}

export function renderDataScope(renderData: NodeRenderData): (root: string) => boolean {
  return root => Object.hasOwn(renderData, root)
}

export function resolveBoundValue(
  value: unknown,
  renderData: NodeRenderData,
  inScope: (root: string) => boolean = renderDataScope(renderData),
): unknown {
  if (typeof value !== "string") return value
  if (isJsonLiteral(value)) return JSON.parse(value)
  assertBindingRoot(value, inScope)
  const resolved = resolvePathValue(renderData, value)
  return resolved === NOT_FOUND ? undefined : resolved
}

export function resolveTemplateAttributes(
  attributes: Record<string, unknown>,
  renderData: NodeRenderData,
): Record<string, unknown> {
  const rewritten: Record<string, unknown> = {}
  const inScope = renderDataScope(renderData)
  for (const [key, value] of Object.entries(attributes)) {
    if (!key.startsWith(":") || typeof value !== "string") {
      rewritten[key] = value
      continue
    }
    if (isJsonLiteral(value)) {
      rewritten[key] = value
      continue
    }
    assertBindingRoot(value, inScope)
    const raw = resolvePathValue(renderData, value)
    const resolved = raw === NOT_FOUND ? undefined : raw
    rewritten[key] = typeof resolved === "string" ? JSON.stringify(resolved) : resolved
  }
  return resolveAttributes(rewritten, renderData, { parseJson: true })
}

export function resolveTemplateBinding(attributes: Record<string, unknown>, renderData: NodeRenderData, prop = "value"): unknown {
  const boundKey = `:${prop}`
  const raw = attributes[boundKey]
  if ((prop === "value" || prop === "markdown") && typeof raw === "string" && !isJsonLiteral(raw)) {
    let hasOtherBinding = false
    for (const key in attributes) {
      if (key !== boundKey && key.charCodeAt(0) === 58) {
        hasOtherBinding = true
        break
      }
    }
    if (!hasOtherBinding) {
      const dot = raw.indexOf(".")
      const root = dot === -1 ? raw : raw.slice(0, dot)
      if (!bindingRoots.has(root) && !Object.hasOwn(renderData, root)) {
        throw diagnostics.MARKDOWN_TEMPLATE_BINDING_OUTSIDE_DATA({ path: raw })
      }
      const resolved = resolvePathValue(renderData, raw)
      if (resolved === NOT_FOUND || resolved === undefined || resolved === null) {
        throw diagnostics.MARKDOWN_TEMPLATE_R0017({ message: `[vitehub] Markdown template binding "${raw}" is not defined.` })
      }
      if (!isObjectLike(resolved)) return resolved
    }
  }
  const props = resolveTemplateAttributes(attributes, renderData)
  if (props[prop] === undefined || props[prop] === null) {
    throw diagnostics.MARKDOWN_TEMPLATE_R0017({ message: `[vitehub] Markdown template binding "${String(attributes[boundKey] ?? prop)}" is not defined.` })
  }
  return props[prop]
}

export function resolveScalarTemplateBinding(attributes: Record<string, unknown>, renderData: NodeRenderData, prop = "value"): string {
  return requireScalar(resolveTemplateBinding(attributes, renderData, prop), String(attributes[`:${prop}`] ?? prop))
}

export function requireScalar(value: unknown, path: string): string {
  if (value === undefined || value === null || value === NOT_FOUND) {
    throw diagnostics.MARKDOWN_TEMPLATE_R0017({ message: `[vitehub] Markdown template binding "${path}" is not defined.` })
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value)
  throw diagnostics.MARKDOWN_TEMPLATE_R0018({ message: `[vitehub] Markdown template binding "${path}" must resolve to a scalar value.` })
}

/** Resolves and validates bound scalar attributes before Comark serializes a tag. */
export function resolveScalarTemplateAttributes(attributes: Record<string, unknown>, renderData: NodeRenderData): Record<string, unknown> {
  const props = resolveTemplateAttributes(attributes, renderData)
  for (const key of Object.keys(attributes)) {
    if (key.startsWith(":")) requireScalar(props[key.slice(1)], String(attributes[key]))
  }
  return props
}

function parseArrayIndex(prop: string, len: number): number {
  const size = prop.length
  if (size === 0) return -1
  const c0 = prop.charCodeAt(0)
  if (c0 < 48 || c0 > 57) return -1
  if (size === 1) {
    const idx = c0 - 48
    return idx < len ? idx : -1
  }
  if (c0 === 48) return -1
  let idx = c0 - 48
  for (let i = 1; i < size; i++) {
    const c = prop.charCodeAt(i)
    if (c < 48 || c > 57) return -1
    idx = idx * 10 + (c - 48)
  }
  return idx < len ? idx : -1
}

class DenseArrayState {
  source: readonly unknown[]
  seen: WeakMap<object, object>
  len: number
  entries: unknown[]
  flags: Uint8Array | undefined

  constructor(source: readonly unknown[], seen: WeakMap<object, object>, len: number, entries: unknown[], flags: Uint8Array | undefined) {
    this.source = source
    this.seen = seen
    this.len = len
    this.entries = entries
    this.flags = flags
  }

  resolve(idx: number): unknown {
    const flags = this.flags
    if (flags === undefined) return this.entries[idx]
    const flag = flags[idx]
    if (flag === 0) return this.entries[idx]
    const val = flag === 2 ? Reflect.get(this.source, idx) : this.entries[idx]
    const snap = isObjectLike(val) ? snapshotTemplateData(val, this.seen) : val
    this.entries[idx] = snap
    flags[idx] = 0
    return snap
  }
}

class KeyedState<S extends object = object> {
  source: S
  seen: WeakMap<object, object>
  values: Record<string, unknown>
  pending: Record<string, 1 | 2> | undefined
  len: number

  constructor(source: S, seen: WeakMap<object, object>, values: Record<string, unknown>, pending: Record<string, 1 | 2> | undefined, len: number) {
    this.source = source
    this.seen = seen
    this.values = values
    this.pending = pending
    this.len = len
  }

  resolve(key: string): unknown {
    const pending = this.pending
    if (pending === undefined) return this.values[key]
    const flag = pending[key]
    if (flag === undefined) return this.values[key]
    const val = flag === 2 ? Reflect.get(this.source, key) : this.values[key]
    const snap = isObjectLike(val) ? snapshotTemplateData(val, this.seen) : val
    setOwnKey(this.values, key, snap)
    delete pending[key]
    return snap
  }
}

interface ArrayTarget<S> extends Array<unknown> {
  [SNAP_STATE]?: S
}

const denseArrayHandler: ProxyHandler<ArrayTarget<DenseArrayState>> = {
  getPrototypeOf() {
    return null
  },
  get(target, prop) {
    const state = target[SNAP_STATE]!
    if (prop === "length") return state.len
    if (typeof prop === "string") {
      const idx = parseArrayIndex(prop, state.len)
      if (idx !== -1) {
        const flags = state.flags
        if (flags === undefined || flags[idx] === 0) return state.entries[idx]
        return state.resolve(idx)
      }
    }
    return undefined
  },
  has(target, prop) {
    const state = target[SNAP_STATE]!
    if (prop === "length") return true
    return typeof prop === "string" && parseArrayIndex(prop, state.len) !== -1
  },
  getOwnPropertyDescriptor(target, prop) {
    const state = target[SNAP_STATE]!
    if (prop === "length") return { value: state.len, writable: true, enumerable: false, configurable: false }
    if (typeof prop === "string") {
      const idx = parseArrayIndex(prop, state.len)
      if (idx !== -1) {
        const flags = state.flags
        if (flags !== undefined && flags[idx] !== 0) {
          return { enumerable: true, configurable: true, get: () => state.resolve(idx) }
        }
        return { value: state.entries[idx], writable: true, enumerable: true, configurable: true }
      }
    }
    return undefined
  },
  ownKeys(target) {
    const state = target[SNAP_STATE]!
    const out: string[] = []
    out.length = state.len + 1
    for (let i = 0; i < state.len; i++) out[i] = String(i)
    out[state.len] = "length"
    return out
  },
}

const sparseArrayHandler: ProxyHandler<ArrayTarget<KeyedState>> = {
  getPrototypeOf() {
    return null
  },
  get(target, prop) {
    const state = target[SNAP_STATE]!
    if (prop === "length") return state.len
    if (typeof prop === "string" && Object.hasOwn(state.values, prop)) {
      if (state.pending !== undefined && state.pending[prop] !== undefined) return state.resolve(prop)
      return state.values[prop]
    }
    return undefined
  },
  has(target, prop) {
    const state = target[SNAP_STATE]!
    if (prop === "length") return true
    return typeof prop === "string" && Object.hasOwn(state.values, prop)
  },
  getOwnPropertyDescriptor(target, prop) {
    const state = target[SNAP_STATE]!
    if (prop === "length") return { value: state.len, writable: true, enumerable: false, configurable: false }
    if (typeof prop === "string" && Object.hasOwn(state.values, prop)) {
      if (state.pending !== undefined && state.pending[prop] !== undefined) {
        return { enumerable: true, configurable: true, get: () => state.resolve(prop) }
      }
      return { value: state.values[prop], writable: true, enumerable: true, configurable: true }
    }
    return undefined
  },
  ownKeys(target) {
    const state = target[SNAP_STATE]!
    const out = Object.keys(state.values)
    out.push("length")
    return out
  },
}

const objectHandler: ProxyHandler<KeyedState> = {
  getPrototypeOf() {
    return null
  },
  get(state, prop) {
    if (typeof prop === "string" && Object.hasOwn(state.values, prop)) {
      if (state.pending !== undefined && state.pending[prop] !== undefined) return state.resolve(prop)
      return state.values[prop]
    }
    return undefined
  },
  has(state, prop) {
    return typeof prop === "string" && Object.hasOwn(state.values, prop)
  },
  getOwnPropertyDescriptor(state, prop) {
    if (typeof prop === "string" && Object.hasOwn(state.values, prop)) {
      if (state.pending !== undefined && state.pending[prop] !== undefined) {
        return { enumerable: true, configurable: true, get: () => state.resolve(prop) }
      }
      return { value: state.values[prop], writable: true, enumerable: true, configurable: true }
    }
    return undefined
  },
  ownKeys(state) {
    return Object.keys(state.values)
  },
}

function setOwnKey(target: Record<string, unknown>, key: string, value: unknown): void {
  if (key === "__proto__") {
    Object.defineProperty(target, key, { value, writable: true, enumerable: true, configurable: true })
  }
  else {
    target[key] = value
  }
}

function defineLazyProperty<S extends object>(
  copy: Record<string, unknown>,
  key: string,
  source: S,
  seen: WeakMap<object, object>,
  isAccessor: boolean,
  entry: unknown,
): void {
  let loaded = false
  let resolved: unknown
  Object.defineProperty(copy, key, {
    configurable: true,
    enumerable: true,
    get() {
      if (!loaded) {
        const val = isAccessor ? Reflect.get(source, key) : entry
        resolved = isObjectLike(val) ? snapshotTemplateData(val, seen) : val
        loaded = true
        Object.defineProperty(copy, key, { value: resolved, writable: true, enumerable: true, configurable: true })
      }
      return resolved
    },
  })
}

function snapshotSparseArray(value: unknown[], seen: WeakMap<object, object>, len: number, keys: string[]): object {
  const values: Record<string, unknown> = {}
  let pending: Record<string, 1 | 2> | undefined
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (descriptor && "value" in descriptor) {
      const entry = descriptor.value
      setOwnKey(values, key, entry)
      if (isObjectLike(entry)) {
        pending ??= Object.create(null)
        pending![key] = 1
      }
    }
    else {
      setOwnKey(values, key, undefined)
      pending ??= Object.create(null)
      pending![key] = 2
    }
  }
  const target: ArrayTarget<KeyedState> = []
  target.length = len
  target[SNAP_STATE] = new KeyedState(value, seen, values, pending, len)
  const proxy = new Proxy(target, sparseArrayHandler)
  seen.set(value, proxy)
  return proxy
}

function snapshotArray(value: unknown[], seen: WeakMap<object, object>): object {
  const len = value.length
  const keys = Object.keys(value)
  if (keys.length === len && (len === 0 || keys[len - 1] === String(len - 1))) {
    // eslint-disable-next-line unicorn/no-new-array -- Pre-sizing avoids V8 dictionary elements transition on large dense arrays.
    const entries: unknown[] = new Array(len)
    let flags: Uint8Array | undefined
    let validDense = true
    for (let i = 0; i < len; i++) {
      if (parseArrayIndex(keys[i]!, len) !== i) {
        validDense = false
        break
      }
      const descriptor = Object.getOwnPropertyDescriptor(value, i)
      if (descriptor && "value" in descriptor) {
        const entry = descriptor.value
        entries[i] = entry
        if (isObjectLike(entry)) {
          flags ??= new Uint8Array(len)
          flags[i] = 1
        }
      }
      else {
        flags ??= new Uint8Array(len)
        flags[i] = 2
      }
    }
    if (validDense) {
      const target: ArrayTarget<DenseArrayState> = []
      target.length = len
      target[SNAP_STATE] = new DenseArrayState(value, seen, len, entries, flags)
      const proxy = new Proxy(target, denseArrayHandler)
      seen.set(value, proxy)
      return proxy
    }
  }
  return snapshotSparseArray(value, seen, len, keys)
}

function snapshotObject<S extends object>(value: S, seen: WeakMap<object, object>): object {
  const keys = Object.keys(value)
  const values: Record<string, unknown> = Object.create(null)
  let pending: Record<string, 1 | 2> | undefined
  let lazyCount = 0
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (descriptor && "value" in descriptor) {
      const entry = descriptor.value
      values[key] = entry
      if (isObjectLike(entry)) {
        pending ??= Object.create(null)
        pending![key] = 1
        lazyCount++
      }
    }
    else {
      values[key] = undefined
      pending ??= Object.create(null)
      pending![key] = 2
      lazyCount++
    }
  }
  if (lazyCount === 0) {
    seen.set(value, values)
    return values
  }
  if (lazyCount <= SMALL_LAZY_OBJECT_LIMIT) {
    seen.set(value, values)
    for (const key in pending!) {
      defineLazyProperty(values, key, value, seen, pending![key] === 2, values[key])
    }
    return values
  }
  const state = new KeyedState(value, seen, values, pending, 0)
  const proxy = new Proxy(state, objectHandler)
  seen.set(value, proxy)
  return proxy
}

export function snapshotTemplateData<T>(value: T, seen = new WeakMap<object, object>()): T {
  if (!isObjectLike(value)) return value
  const existing = seen.get(value)
  // SAFETY: every value inserted into `seen` is the snapshot of the corresponding input object.
  if (existing !== undefined) return existing as T
  const copy = Array.isArray(value) ? snapshotArray(value, seen) : snapshotObject(value, seen)
  // SAFETY: `copy` mirrors the input's enumerable data shape and is returned as the same generic type.
  return copy as T
}
