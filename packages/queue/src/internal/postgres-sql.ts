/**
 * Parameterized SQL fragment builder and identifier/cursor validation helpers shared by the Postgres Queue engine.
 */
export const identifier = /^[a-z_][a-z\d_]{0,62}$/
export const uuidPattern = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i
const cursorTimestampPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-](?:0\d|1[0-5]):[0-5]\d)$/

export function uuidArrayText(ids: readonly string[]): string {
  return `{${ids.join(",")}}`
}

export function isCursorTimestamp(timestamp: string): boolean {
  if (!cursorTimestampPattern.test(timestamp) || timestamp.startsWith("0000-")) return false
  const wallTime = timestamp.slice(0, 19)
  const date = new Date(`${wallTime}Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 19) === wallTime
}

export class SqlFragment {
  readonly strings: readonly string[]
  readonly values: readonly unknown[]
  constructor(strings: readonly string[], values: readonly unknown[]) {
    this.strings = strings
    this.values = values
  }
}

export const sql = (strings: TemplateStringsArray, ...values: unknown[]) => new SqlFragment(strings, values)

export const raw = (text: string) => new SqlFragment([text], [])

export function compile(fragment: SqlFragment, params: unknown[]): string {
  return fragment.strings.reduce((text, part, index) => {
    const value = fragment.values[index - 1]
    return `${text}${value instanceof SqlFragment ? compile(value, params) : `$${params.push(value)}`}${part}`
  })
}
