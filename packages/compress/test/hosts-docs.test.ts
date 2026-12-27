import { readFileSync } from "node:fs"
import { resolve } from "node:path"

import { describe, expect, it } from "vitest"

import { compressHosts, resolveCompressPlan, type CompressHost } from "../src/plan.ts"

import type { CompressMode, Encoding } from "../src/types.ts"

const hostsDoc = readFileSync(resolve(import.meta.dirname, "../../../docs/content/docs/compress/hosts.md"), "utf8")

const MODES: readonly CompressMode[] = ["auto", "always", "off"]
const ENCODING_NAMES: Readonly<Record<string, Encoding>> = { brotli: "br", gzip: "gzip", zstd: "zstd" }

type Cell = { compressor: "host" } | { compressor: "off" } | { compressor: "server", encodings: Encoding[] }
type Table = Record<string, Record<string, string>>

function section(heading: string): string {
  const start = hostsDoc.indexOf(`## ${heading}`)
  if (start === -1) throw new Error(`hosts.md has no "${heading}" section`)
  const rest = hostsDoc.slice(start + 3)
  const next = rest.indexOf("\n## ")
  return next === -1 ? rest : rest.slice(0, next)
}

function parseTable(heading: string): Table {
  const rows = section(heading).split("\n").filter(line => line.startsWith("|"))
  const [header, , ...body] = rows
  if (!header) throw new Error(`hosts.md "${heading}" has no table`)
  const cells = (line: string) => line.split("|").slice(1, -1).map(cell => cell.trim().replaceAll("`", ""))
  const modes = cells(header).slice(1)
  const table: Table = {}
  for (const row of body) {
    const [host, ...values] = cells(row)
    if (!host) continue
    table[host] = Object.fromEntries(modes.map((mode, index) => [mode, values[index] ?? ""]))
  }
  return table
}

function parseCell(text: string): Cell {
  if (text === "None") return { compressor: "off" }
  if (text === "Host") return { compressor: "host" }
  const match = /^Server: (.+)$/.exec(text)
  if (!match?.[1]) throw new Error(`Unknown hosts.md cell "${text}"`)
  const encodings = match[1].split(",").map((name) => {
    const encoding = ENCODING_NAMES[name.trim()]
    if (!encoding) throw new Error(`Unknown coding "${name}" in hosts.md cell "${text}"`)
    return encoding
  })
  return { compressor: "server", encodings }
}

function planCell(mode: CompressMode, host: CompressHost, dev: boolean): Cell {
  const plan = resolveCompressPlan({ mode }, host, { dev })
  if (!plan) throw new Error(`expected a plan for ${host} ${mode}`)
  if (plan.compressor === "server") return { compressor: "server", encodings: plan.encodings }
  return { compressor: plan.compressor }
}

describe("hosts.md matches resolveCompressPlan", () => {
  it.each([
    { dev: false, heading: "Compare the modes" },
    { dev: true, heading: "Local and offline dev" },
  ])("$heading lists every host and mode", ({ dev, heading }) => {
    const table = parseTable(heading)
    expect(Object.keys(table)).toEqual(compressHosts)
    for (const host of compressHosts) {
      expect(Object.keys(table[host] ?? {}), `${host} columns in "${heading}"`).toEqual([...MODES])
      for (const mode of MODES) {
        const text = table[host]?.[mode] ?? ""
        if (text === "Unsupported") {
          expect(() => planCell(mode, host, dev)).toThrow()
          continue
        }
        expect(parseCell(text), `${host} ${mode} dev=${dev}: "${text}"`).toEqual(planCell(mode, host, dev))
      }
    }
  })
})
