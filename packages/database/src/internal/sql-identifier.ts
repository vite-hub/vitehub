/** Quotes a SQL identifier for SQLite and Postgres. Double quotes inside the name double. */
export function quoteIdentifier(name: string): string {
  return `"${name.replaceAll("\"", "\"\"")}"`
}
