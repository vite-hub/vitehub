import { isMediaCropName } from "./variant.ts"

import type { BlobImageVariant, MediaRecord } from "./types.ts"

export const defaultMediaScreens: Readonly<Record<string, number>> = Object.freeze({ mobile: 640, tablet: 1080, desktop: 1920 })

export function isMediaScreens(value: unknown): value is Record<string, number> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const entries = Object.entries(value)
  return entries.length > 0 && entries.length <= 8 && new Set(Object.values(value)).size === entries.length
    && entries.every(([name, width]) => isMediaCropName(name) && Number.isInteger(width) && width > 0 && width <= 10_000)
}

export function screenVariants(record: Pick<MediaRecord, "screens" | "optimizedScreens" | "quality" | "crops">): Array<{ width: number, variant: BlobImageVariant | undefined }> {
  return Object.entries(record.screens ?? defaultMediaScreens)
    .sort(([, left], [, right]) => left - right)
    .map(([name, width]) => {
      const crop = record.crops?.[name]
      const variant = record.optimizedScreens?.includes(name)
        ? { width, quality: record.quality, ...(crop ? { crop: name } : {}) }
        : crop?.replacement ? { crop: name } : undefined
      return { width, variant }
    })
}
