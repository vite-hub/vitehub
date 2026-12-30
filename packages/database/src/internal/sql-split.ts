import type { DatabaseDialect } from "../types.ts"

export const statementBreakpoint = "--> statement-breakpoint"

/** Splits SQL into statements at semicolons outside of quotes, Postgres dollar quotes, and comments. Comments are removed. */
export function splitSqlStatements(sql: string, dialect: DatabaseDialect = "sqlite"): string[] {
  return scanSqlStatements(sql, dialect).statements
}

export function scanSqlStatements(sql: string, dialect: DatabaseDialect): { ends: (number | undefined)[], statements: string[], breakpoints: number[] } {
  const ends: (number | undefined)[] = []
  const statements: string[] = []
  const breakpoints: number[] = []
  const postgres = dialect === "postgresql"
  const word = /[A-Z_a-z\u0080-\uFFFF][\w$\u0080-\uFFFF]*/y
  const tag = /\$(?:[A-Z_a-z\u0080-\uFFFF][\w\u0080-\uFFFF]*)?\$/y
  const lineEnd = /[\r\n]/g
  let current = ""
  let quote: "'" | '"' | "`" | "]" | undefined
  let escapeString = false
  let standardStrings = true
  let parens = 0
  let atomicDepth = 0
  let pendingBegin = false
  const finish = (end?: number) => {
    const statement = current.trim()
    if (!statement) return
    if (postgres) {
      const setting = /^SET\s+(?:(?:LOCAL|SESSION)\s+)?standard_conforming_strings\s*(?:=|\bTO\b)\s*'?([\w]+)'?$/i.exec(statement)?.[1]
      if (setting) standardStrings = !/^(?:off|false|no|0)$/i.test(setting)
      else if (/^RESET\s+(?:standard_conforming_strings|ALL)$/i.test(statement)) standardStrings = true
    }
    statements.push(end === undefined ? statement : `${statement};`)
    ends.push(end)
  }
  for (let index = 0; index < sql.length; index++) {
    const char = sql[index]!
    const next = sql[index + 1]
    if (quote) {
      current += char
      if (escapeString && char === "\\" && next !== undefined) {
        current += next
        index++
      }
      else if (char === quote) {
        if (next === quote) {
          current += next
          index++
        }
        else {
          quote = undefined
          escapeString = false
        }
      }
      continue
    }
    if (char === "-" && next === "-") {
      lineEnd.lastIndex = index
      const end = postgres ? (lineEnd.exec(sql)?.index ?? -1) : sql.indexOf("\n", index)
      if (postgres && !atomicDepth && !parens && sql.slice(index, end === -1 ? sql.length : end).trimEnd() === statementBreakpoint) {
        breakpoints.push(index)
        finish()
        if (ends.length) ends[ends.length - 1] = undefined
        current = ""
      }
      index = end === -1 ? sql.length : end - 1
      continue
    }
    if (char === "/" && next === "*") {
      if (postgres) {
        index = postgresBlockCommentEnd(sql, index)
      }
      else {
        const end = sql.indexOf("*/", index + 2)
        index = end === -1 ? sql.length : end + 1
      }
      current += " "
      continue
    }
    word.lastIndex = index
    const token = postgres ? word.exec(sql)?.[0] : undefined
    if (token) {
      const keyword = token.toUpperCase()
      if (keyword === "ATOMIC" && pendingBegin) atomicDepth++
      if (atomicDepth && keyword === "CASE") atomicDepth++
      if (atomicDepth && keyword === "END") atomicDepth--
      pendingBegin = keyword === "BEGIN" && /^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE)\b/i.test(current)
      current += token
      index += token.length - 1
      if (keyword === "E" && sql[index + 1] === "'") {
        quote = "'"
        escapeString = true
        current += "'"
        index++
      }
      continue
    }
    if (!/\s/.test(char)) pendingBegin = false
    tag.lastIndex = index
    const dollarQuote = postgres && char === "$" && !/[\w$\u0080-\uFFFF]/.test(sql[index - 1] ?? "") ? tag.exec(sql)?.[0] : undefined
    if (dollarQuote) {
      const end = sql.indexOf(dollarQuote, index + dollarQuote.length)
      const stop = end === -1 ? sql.length : end + dollarQuote.length
      current += sql.slice(index, stop)
      index = stop - 1
      continue
    }
    if (char === "'" || char === "\"" || (!postgres && char === "`")) {
      quote = char
      escapeString = postgres && char === "'" && !standardStrings
      current += char
      continue
    }
    if (!postgres && char === "[") {
      quote = "]"
      current += char
      continue
    }
    if (postgres && char === "(") parens++
    if (postgres && char === ")") parens--
    if (char === ";" && !parens && !atomicDepth) {
      finish(index + 1)
      current = ""
      continue
    }
    current += char
  }
  finish()
  return { breakpoints, ends, statements }
}

function postgresBlockCommentEnd(sql: string, start: number): number {
  const delimiters = /\/\*|\*\//g
  delimiters.lastIndex = start + 2
  let depth = 1
  for (let match = delimiters.exec(sql); match; match = delimiters.exec(sql)) {
    depth += match[0] === "/*" ? 1 : -1
    if (!depth) return match.index + 1
  }
  return sql.length - 1
}
