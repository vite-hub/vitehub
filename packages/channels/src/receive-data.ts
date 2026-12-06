/*
 * Checks that receive data keeps its values through JSON transport. Both inline
 * and queued dispatch use this contract. The check does not run JSON hooks.
 */

import { isObject, isPlainRecord } from "@vite-hub/internal/object"

export function isReceiveData(value: unknown, ancestors = new Set<object>()): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true
  if (typeof value === "number") return Number.isFinite(value) && !Object.is(value, -0)
  if (!isObject(value) || ancestors.has(value)) return false

  const array = Array.isArray(value)
  if (!array && !isPlainRecord(value)) return false
  const keys = Reflect.ownKeys(value)
  if (array && keys.length !== value.length + 1) return false

  ancestors.add(value)
  try {
    for (const [index, key] of keys.entries()) {
      if (array && key === "length" && index === value.length) continue
      if (typeof key !== "string" || (array && key !== String(index))) return false
      const property = Object.getOwnPropertyDescriptor(value, key)
      if (!property?.enumerable || !("value" in property) || !isReceiveData(property.value, ancestors)) return false
    }
    return true
  }
  finally {
    ancestors.delete(value)
  }
}
