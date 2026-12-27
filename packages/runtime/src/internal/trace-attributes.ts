import type { TraceEventContentPolicy } from "../index.ts"
import { isRuntimeObject } from "./runtime-type.ts"

const contentAttributeKeys = new Set([
  "gen_ai.completion", "gen_ai.system_instructions", "gen_ai.tool.definitions", "gen_ai.tool.call.arguments",
  "args", "body", "content", "data", "input", "message", "messages", "output",
  "payload", "progress", "prompt", "raw", "request", "response", "result", "stack", "stacktrace", "text", "title",
])

const errorMessageKeys = new Set(["error.message", "tool.error"])
const errorMessageLimit = 500

const metadataAttributeKeys = new Set([
  "error.message", "gen_ai.request.model", "gen_ai.response.finish_reasons", "gen_ai.response.id", "gen_ai.response.model",
])

const canonicalAttributeKeys = new Set([
  "vitehub.activity.owner", "vitehub.activity.phase", "vitehub.payload.summary",
  "vitehub.payload.value", "vitehub.payload.visibility",
])

export function isTraceContentAttributeKey(key: string): boolean {
  if (metadataAttributeKeys.has(key)) return false
  if (contentAttributeKeys.has(key)) return true
  let dot = key.indexOf(".")
  while (dot !== -1) {
    const nextDot = key.indexOf(".", dot + 1)
    const part = nextDot === -1 ? key.slice(dot + 1) : key.slice(dot + 1, nextDot)
    if (contentAttributeKeys.has(part)) return true
    dot = nextDot
  }
  return false
}

function ownProperties(value: unknown): Array<[string, PropertyDescriptor]> {
  if (!isRuntimeObject(value)) return []
  const result: Array<[string, PropertyDescriptor]> = []
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") continue
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (descriptor?.enumerable) result.push([key, descriptor])
  }
  return result
}

function mapArray(value: unknown[], map: (value: unknown) => unknown): unknown[] {
  const length: number = Object.getOwnPropertyDescriptor(value, "length")!.value
  const next: unknown[] = []
  next.length = length
  for (let index = 0; index < length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, index)
    if (descriptor && "value" in descriptor) next[index] = map(descriptor.value)
  }
  return next
}

function metadataValue(value: unknown, seen: WeakSet<object>): unknown {
  if (!value || typeof value !== "object") return value
  if (seen.has(value)) return "[Circular]"
  seen.add(value)
  try {
    if (Array.isArray(value)) return mapArray(value, child => metadataValue(child, seen))
    return projectProperties(ownProperties(value), "metadata", seen)
  }
  catch {
    return undefined
  }
  finally {
    seen.delete(value)
  }
}

function metadataAttributeValue(key: string, value: unknown, seen: WeakSet<object>): unknown {
  if (!errorMessageKeys.has(key) || typeof value !== "string") return metadataValue(value, seen)
  const prefix = value.length > errorMessageLimit ? structuredClone({ text: value.slice(0, errorMessageLimit + 1) }).text : value
  for (let newline = prefix.indexOf("\n"); newline >= 0; newline = prefix.indexOf("\n", newline + 1)) {
    let start = newline + 1
    while (value[start] === " " || value[start] === "\t") start++
    if (value.startsWith("at", start) && (value[start + 2] === " " || value[start + 2] === "\t")) {
      return prefix.slice(0, prefix[newline - 1] === "\r" ? newline - 1 : newline)
    }
  }
  return prefix.slice(0, errorMessageLimit)
}

function setOwnProperty(target: Record<string, unknown>, key: string, value: unknown): void {
  if (key === "__proto__") {
    Object.defineProperty(target, key, { configurable: true, enumerable: true, value, writable: true })
    return
  }
  target[key] = value
}

function projectProperties(
  properties: Array<[string, PropertyDescriptor]>,
  content: TraceEventContentPolicy,
  seen: WeakSet<object>,
): Record<string, unknown> {
  const omitted: string[] = []
  const next: Record<string, unknown> = {}
  for (const [key, descriptor] of properties) {
    if (content === "metadata" && isTraceContentAttributeKey(key)) {
      omitted.push(key)
      continue
    }
    if (!("value" in descriptor)) continue
    setOwnProperty(next, key, content === "metadata" ? metadataAttributeValue(key, descriptor.value, seen) : descriptor.value)
  }
  if (omitted.length) next["content.omitted"] = omitted
  return next
}

function cleanOmittedList(value: unknown[]): string[] | undefined {
  const omitted = mapArray(value, entry => entry)
    .filter((key): key is string => typeof key === "string" && !canonicalAttributeKeys.has(key))
  return omitted.length ? omitted : undefined
}

/** Project ordinary attributes; canonical activity and payload fields belong to the event. */
export function normalizeTraceAttributes(
  attributes: Record<string, unknown> | undefined,
  content: TraceEventContentPolicy,
): Record<string, unknown> | undefined {
  if (!attributes) return undefined
  let properties: Array<[string, PropertyDescriptor]>
  try {
    properties = ownProperties(attributes)
  }
  catch {
    return undefined
  }
  if (!properties.length) return undefined

  const next: Record<string, unknown> = {}
  let hasKeys = false
  if (content === "content") {
    for (const [key, descriptor] of properties) {
      if (canonicalAttributeKeys.has(key) || !("value" in descriptor)) continue
      if (key === "content.omitted") {
        let isArray = false
        try {
          isArray = Array.isArray(descriptor.value)
        }
        catch {
          continue
        }
        if (isArray) {
          let cleaned: string[] | undefined
          try {
            cleaned = cleanOmittedList(descriptor.value)
          }
          catch {
            continue
          }
          if (cleaned) {
            next[key] = cleaned
            hasKeys = true
          }
          continue
        }
      }
      setOwnProperty(next, key, descriptor.value)
      hasKeys = true
    }
    return hasKeys ? next : undefined
  }

  const omitted: string[] = []
  let existingOmitted: string[] | undefined
  let seen: WeakSet<object> | undefined
  for (const [key, descriptor] of properties) {
    if (canonicalAttributeKeys.has(key)) continue
    if (isTraceContentAttributeKey(key)) {
      omitted.push(key)
      continue
    }
    if (!("value" in descriptor)) continue
    if (key === "content.omitted") {
      let isArray = false
      try {
        isArray = Array.isArray(descriptor.value)
      }
      catch {
        continue
      }
      if (isArray) {
        try {
          existingOmitted = cleanOmittedList(descriptor.value)
        }
        catch {
          existingOmitted = undefined
        }
        continue
      }
    }
    const rawValue = descriptor.value
    setOwnProperty(
      next,
      key,
      (rawValue && typeof rawValue === "object") || (errorMessageKeys.has(key) && typeof rawValue === "string")
        ? metadataAttributeValue(key, rawValue, seen ??= new WeakSet())
        : rawValue,
    )
    hasKeys = true
  }
  if (omitted.length) {
    if (existingOmitted) {
      const merged = new Set(existingOmitted)
      for (const key of omitted) merged.add(key)
      next["content.omitted"] = [...merged]
    }
    else {
      next["content.omitted"] = omitted
    }
    hasKeys = true
  }
  else if (existingOmitted) {
    next["content.omitted"] = existingOmitted
    hasKeys = true
  }
  return hasKeys ? next : undefined
}
