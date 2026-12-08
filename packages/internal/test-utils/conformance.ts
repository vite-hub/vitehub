import { readFile } from "node:fs/promises"

import { describe, expect, it } from "vitest"

import { inspectCapabilities } from "../../runtime/src/capabilities.ts"

import type { CapabilityFlags, CapabilityValue } from "../../runtime/src/capabilities.ts"

export type CapabilityCall = () => Promise<readonly [error: unknown, data: unknown]>

export interface CapabilityConformance<TFlags extends CapabilityFlags> {
  primitive: Uppercase<string>
  capabilities: TFlags
  operations: { readonly [TKey in keyof TFlags]?: CapabilityCall }
  facts?: readonly (keyof TFlags & string)[]
}

export interface CapabilityCase {
  name: string
  run: () => Promise<void>
}

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined
}

export function capabilityCases<TFlags extends CapabilityFlags>(options: CapabilityConformance<TFlags>): CapabilityCase[] {
  const { capabilities, facts = [], operations, primitive } = options
  const code = `${primitive}_OPERATION_UNSUPPORTED`
  const report = inspectCapabilities(capabilities)
  const flags = Object.entries(capabilities)
  const cases: CapabilityCase[] = [{
    name: "declares the capabilities with defineDriverCapabilities()",
    run: async () => {
      expect(report, "handle.capabilities does not come from defineDriverCapabilities()").toBeDefined()
    },
  }, {
    name: "has an operation or a fact for each boolean flag",
    run: async () => {
      const missing = flags.filter(([key, value]) => typeof value === "boolean" && !operations[key] && !facts.includes(key)).map(([key]) => key)
      expect(missing).toEqual([])
    },
  }]
  for (const [key, value] of flags) {
    const call = operations[key]
    if (value === false) {
      cases.push({
        name: `gives a reason for the false flag ${key}`,
        run: async () => {
          expect(report?.reasons[key]?.trim(), `capabilities.${key} is false without a reason`).toBeTruthy()
        },
      })
    }
    if (!call) continue
    cases.push({
      name: value === false ? `returns ${code} for ${key}` : `does not return ${code} for ${key}`,
      run: async () => {
        const [error] = await call()
        if (value !== false) {
          expect(field(error, "code"), `${key} is supported`).not.toBe(code)
          return
        }
        expect(field(error, "code")).toBe(code)
        expect(field(error, "data")).toEqual({ driver: report?.driver, operation: key, reason: report?.reasons[key] })
      },
    })
  }
  return cases
}

export function defineCapabilityConformance<TFlags extends CapabilityFlags>(options: CapabilityConformance<TFlags>): void {
  describe(`${options.primitive.toLowerCase()} capabilities`, () => {
    for (const { name, run } of capabilityCases(options)) it(name, run)
  })
}

function cells(line: string): string[] {
  return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(cell => cell.trim())
}

export interface DocsMatrix {
  hosts: string[]
  rows: Record<string, string[]>
}

export function readDocsMatrix(markdown: string): DocsMatrix {
  const lines = markdown.split("\n")
  const start = lines.findIndex(line => line.trim().startsWith("|") && cells(line)[0] === "Capability")
  if (start === -1) throw new Error("The file has no table whose first header is \"Capability\".")
  const rows: Record<string, string[]> = {}
  for (const line of lines.slice(start + 2)) {
    if (!line.trim().startsWith("|")) break
    const [names = "", ...values] = cells(line)
    for (const match of names.matchAll(/`([^`]+)`/g)) rows[match[1] ?? ""] = values
  }
  return { hosts: cells(lines[start] ?? "").slice(1), rows }
}

function parts(value: CapabilityValue): string[] {
  if (typeof value === "boolean") return []
  if (Array.isArray(value)) return value.map(String)
  return Object.values(value).flatMap(item => typeof item === "boolean" ? [] : Array.isArray(item) ? item.map(String) : [String(item)])
}

function readCell(cell: string, value: CapabilityValue): unknown {
  if (cell.startsWith("No")) return false
  if (typeof value === "boolean") return cell.startsWith("Yes") ? true : cell
  return parts(value).every(part => cell.includes(part)) ? value : cell
}

export async function expectDocsMatrix(file: string | URL, hosts: Record<string, CapabilityFlags>): Promise<void> {
  const matrix = readDocsMatrix(await readFile(file, "utf8"))
  const columns = Object.entries(hosts).map(([host, capabilities]) => {
    const column = matrix.hosts.findIndex(header => header === host || header.startsWith(`${host} `))
    expect(column, `The table has no column for ${host}. Columns: ${matrix.hosts.join(", ")}`).toBeGreaterThan(-1)
    return { capabilities, column, host }
  })
  const flags = [...new Set(columns.flatMap(({ capabilities }) => Object.keys(capabilities)))].sort()
  expect(Object.keys(matrix.rows).sort(), "The table names exactly the flags of the drivers").toEqual(flags)
  const actual: Record<string, Record<string, unknown>> = {}
  const expected: Record<string, Record<string, unknown>> = {}
  for (const flag of flags) {
    const row = matrix.rows[flag] ?? []
    actual[flag] = {}
    expected[flag] = {}
    for (const { capabilities, column, host } of columns) {
      const value = capabilities[flag]
      if (value === undefined) continue
      actual[flag][host] = readCell(row[column] ?? "", value)
      expected[flag][host] = value
    }
  }
  expect(actual).toEqual(expected)
}
