/**
 * Format payloads for the Console and standalone registry components.
 * Mark cycles on the current path only. Shared values in sibling branches still render.
 */
export function payloadText(value: unknown): string {
  if (typeof value === "string") return value
  const ancestors: object[] = []
  try {
    return JSON.stringify(value, function (this: unknown, _key, item: unknown) {
      if (typeof item === "bigint") return `${item}n`
      if (typeof item !== "object" || item === null) return item
      while (ancestors.length && ancestors.at(-1) !== this) ancestors.pop()
      if (ancestors.includes(item)) return "[Circular]"
      ancestors.push(item)
      return item
    }, 2) ?? String(value)
  }
  catch (error) {
    const message = errorMessage(error)
    return message === undefined ? "[Unable to display payload]" : `[Unable to display payload: ${message}]`
  }
}

function errorMessage(error: unknown): string | undefined {
  try {
    if ((typeof error !== "object" || error === null) && typeof error !== "function") return
    const message: unknown = Reflect.get(error, "message")
    return message === undefined ? undefined : String(message)
  }
  catch {
    return undefined
  }
}
