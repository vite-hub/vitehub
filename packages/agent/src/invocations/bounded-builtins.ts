import { isNativeError } from "@vite-hub/runtime/internal/runtime-type"

import { boxedPrimitive } from "../internal/boxed-primitive.ts"
import { isAggregateErrorValue, isArray, isInstance, reflectedMapEntries, reflectedSetValues } from "../internal/intrinsic-values.ts"

const MAX_OBSERVATION_COLLECTION_ITEMS = 32
const MAX_OBSERVATION_DEPTH = 4

export interface BoundedObservationBuiltIn {
  truncated: boolean
  value: unknown
}

export async function collectBoundedObservationBuiltIns(
  value: unknown,
  builtIns: Map<object, BoundedObservationBuiltIn>,
  budget: { items: number },
  seen = new Set<object>(),
  depth = 0,
): Promise<void> {
  if (!value || typeof value !== "object" || seen.has(value) || budget.items <= 0 || depth >= MAX_OBSERVATION_DEPTH) return
  try {
    budget.items--
    seen.add(value)
    const BlobConstructor = globalThis.Blob
    if (typeof BlobConstructor === "function" && isInstance(value, BlobConstructor)) {
      // SAFETY: isInstance verified the Blob internal brand before this narrowed access.
      const blob = value as Blob
      const FileConstructor = globalThis.File
      // SAFETY: isInstance verified the File internal brand before this narrowed access.
      const file = typeof FileConstructor === "function" && isInstance(value, FileConstructor) ? value as File : undefined
      const bytes = Array.from(new Uint8Array(await blob.slice(0, MAX_OBSERVATION_COLLECTION_ITEMS).arrayBuffer()))
      const representation: {
        bytes: number[]
        mediaType: string
        size: number
        type: string
        lastModified?: number
        name?: string
      } = {
        bytes,
        mediaType: blob.type,
        size: blob.size,
        type: file ? "File" : "Blob",
      }
      if (file) {
        representation.lastModified = file.lastModified
        representation.name = file.name
      }
      builtIns.set(value, {
        truncated: true,
        value: representation,
      })
      return
    }
    const primitive = boxedPrimitive(value)
    if (primitive) {
      builtIns.set(value, { truncated: true, value: primitive })
      return
    }
    if (isArray(value)) {
      const length = Math.min(value.length, MAX_OBSERVATION_COLLECTION_ITEMS, budget.items)
      for (let index = 0; index < length; index++) {
        if (Object.hasOwn(value, index)) await collectBoundedObservationBuiltIns(value[index], builtIns, budget, seen, depth + 1)
      }
      return
    }
    const mapEntries = reflectedMapEntries(value)
    if (mapEntries) {
      let count = 0
      for (const [key, child] of mapEntries) {
        if (count++ >= MAX_OBSERVATION_COLLECTION_ITEMS) break
        await collectBoundedObservationBuiltIns(key, builtIns, budget, seen, depth + 1)
        await collectBoundedObservationBuiltIns(child, builtIns, budget, seen, depth + 1)
      }
      return
    }
    const setValues = reflectedSetValues(value)
    if (setValues) {
      let count = 0
      while (count++ < MAX_OBSERVATION_COLLECTION_ITEMS) {
        const next = setValues.next()
        if (next.done) break
        const child = next.value
        await collectBoundedObservationBuiltIns(child, builtIns, budget, seen, depth + 1)
      }
      return
    }
    if (isNativeError(value)) {
      if (isAggregateErrorValue(value)) {
        await collectBoundedObservationBuiltIns(value.errors, builtIns, budget, seen, depth + 1)
      }
      if (Object.hasOwn(value, "cause")) {
        await collectBoundedObservationBuiltIns(value.cause, builtIns, budget, seen, depth + 1)
      }
      let count = 0
      let steps = 0
      for (const key of Object.keys(value)) {
        if (steps++ >= MAX_OBSERVATION_COLLECTION_ITEMS || count >= MAX_OBSERVATION_COLLECTION_ITEMS) break
        if (key === "cause" || key === "errors") continue
        count++
        await collectBoundedObservationBuiltIns(Reflect.get(value, key), builtIns, budget, seen, depth + 1)
      }
      return
    }
    const prototype = Object.getPrototypeOf(value)
    if (prototype !== null && Object.getPrototypeOf(prototype) !== null) return
    for (const child of Object.values(value).slice(0, MAX_OBSERVATION_COLLECTION_ITEMS)) {
      await collectBoundedObservationBuiltIns(child, builtIns, budget, seen, depth + 1)
    }
  }
  catch {
    // Hostile objects such as revoked proxies are left to bounded serialization.
  }
}
