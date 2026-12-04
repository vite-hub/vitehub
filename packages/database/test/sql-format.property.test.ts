import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { formatSqlResult } from "../src/internal/sql.ts"

const rowCount = fc.oneof({ weight: 200, arbitrary: fc.nat({ max: 6 }) }, { weight: 1, arbitrary: fc.constant(130_000) })

const columns = fc.uniqueArray(fc.constantFrom("id", "name", "created_at", "x"), { minLength: 1, maxLength: 3 })

function expectedTable(columnNames: string[], cells: string[][]): string {
  const widths = columnNames.map((column, index) => {
    let width = column.length
    for (const row of cells) if (row[index]!.length > width) width = row[index]!.length
    return width
  })
  const render = (values: string[]) => values.map((value, index) => value + " ".repeat(widths[index]! - value.length)).join(" | ").trimEnd()
  const lines = [render(columnNames), widths.map(width => "-".repeat(width)).join("-+-"), ...cells.map(render), `(${cells.length} ${cells.length === 1 ? "row" : "rows"})`, ""]
  return lines.join("\n")
}

describe("formatSqlResult (#5271)", () => {
  it("prints any number of rows as an aligned table", () => {
    const check = ([count, columnNames, width]: [number, string[], number]) => {
      const cells = Array.from({ length: count }, (_, row) => columnNames.map((_column, column) => String((row * 31 + column) % 10 ** width)))
      const rows = cells.map(row => Object.fromEntries(columnNames.map((column, index) => [column, row[index]!])))
      expect(formatSqlResult({ columns: columnNames, rows, rowsAffected: null })).toBe(expectedTable(columnNames, cells))
    }
    fc.assert(fc.property(fc.tuple(rowCount, columns, fc.integer({ min: 1, max: 6 })), check), { ...propertyRuns(), examples: [[[200_000, ["id"], 3]]] })
  }, 120_000)
})
