import { runInNewContext } from "node:vm"

import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { formatSqlJson, formatSqlResult } from "../src/internal/sql.ts"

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

describe("BLOB values in vitehub database sql", () => {
  it("prints an ArrayBuffer from another realm and the bytes of a view as hex in the table and in --json", () => {
    const foreign = runInNewContext("({ buffer: new Uint8Array([0, 31, 255]).buffer, view: new Uint8Array([9, 0, 31, 255, 9]).subarray(1, 4) })")
    const row = { buffer: foreign.buffer, count: 2n, local: new Uint8Array([0, 31, 255]).buffer, name: "Ada", nested: { ids: [1n] }, view: foreign.view }
    const result = { columns: Object.keys(row), rows: [row], rowsAffected: null }

    expect(formatSqlResult(result)).toBe([
      "buffer    | count | local     | name | nested        | view",
      "----------+-------+-----------+------+---------------+----------",
      "x'001fff' | 2     | x'001fff' | Ada  | {\"ids\":[\"1\"]} | x'001fff'",
      "(1 row)",
      "",
    ].join("\n"))
    expect(JSON.parse(formatSqlJson([result]))).toEqual([{
      columns: ["buffer", "count", "local", "name", "nested", "view"],
      rows: [{ buffer: "001fff", count: "2", local: "001fff", name: "Ada", nested: { ids: ["1"] }, view: "001fff" }],
      rowsAffected: null,
    }])
  })
})
