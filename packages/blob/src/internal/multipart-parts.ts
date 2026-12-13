import type { BlobMultipartPart } from "../types.ts"

export function orderedMultipartParts(parts: readonly BlobMultipartPart[]): BlobMultipartPart[] {
  return [...parts].sort((a, b) => a.partNumber - b.partNumber)
}
