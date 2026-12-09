import { isRecord } from "@vite-hub/internal/object"

export function maybeString(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined
}

export function maybeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

export function maybeStrings(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return
  const strings = value.filter((item): item is string => typeof item === "string" && Boolean(item))
  return strings.length ? strings : undefined
}

export function unseal(value: unknown): unknown {
  return isRecord(value) && typeof value.unseal === "function" ? value.unseal() : value
}

export function cleanSecret(value: unknown): string | undefined {
  const secret = unseal(value)
  return typeof secret === "string" && secret.trim() ? secret.trim() : undefined
}
