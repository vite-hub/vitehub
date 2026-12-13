/** Provider pages and browser responses accept the same field names and facet counts. */
import { isObject, isRecord } from "@vite-hub/internal/object"

import type { CollectionFacets } from "../core/collection.ts"

export function isCollectionFacets(value: unknown): value is CollectionFacets {
  return isRecord(value) && Object.values(value).every(entries =>
    Array.isArray(entries) && entries.every((entry: unknown) => isObject(entry)
      && typeof entry.value === "string"
      && typeof entry.count === "number"
      && Number.isSafeInteger(entry.count)
      && entry.count >= 0))
}
