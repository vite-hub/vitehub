import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { describe, expect, it } from "vitest"

const runtime = fileURLToPath(new URL("../runtime/", import.meta.url))
const design = readFileSync(join(runtime, "theme/design.css"), "utf8")
const sharedUiDir = new URL("../../ui/", import.meta.url)
const sharedUi = readFileSync(fileURLToPath(new URL("styles.css", sharedUiDir)), "utf8").replace(
  /^@import "\.\/([^"]+\.css)"(?:\s+layer\([\w-]+\))?;$/gm,
  (_, relative: string) => readFileSync(fileURLToPath(new URL(relative, sharedUiDir)), "utf8"),
)
const theme = readFileSync(join(runtime, "theme/vitehub.css"), "utf8")

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)])
}

const sources = files(runtime).filter(file => /\.(?:vue|css|ts)$/.test(file)).map(file => readFileSync(file, "utf8"))

function token(selector: string, name: string, css = design): string {
  let value = ""
  for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!selectors!.replace(/\/\*[\s\S]*?\*\//g, "").split(",").map(part => part.trim().replace(":where(.vh-docs)", "")).includes(selector)) continue
    value = body!.match(new RegExp(`${name}:\\s*([^;]+);`))?.[1]?.trim() ?? value
  }
  const read = /^var\((--[\w-]+)\)$/.exec(value)?.[1]
  return read ? token(selector, read, css) : value
}

function luminance(value: string, page?: string): number {
  const lightness = value.match(/^oklch\(([\d.]+) 0 0\)$/)?.[1]
  if (lightness) return Number(lightness) ** 3
  const alpha = value.match(/^rgb\(255 255 255 \/ ([\d.]+)%\)$/)?.[1]
  if (!alpha || !page) throw new Error(`Not a gray this test can read: ${value}`)
  const encode = (linear: number) => linear <= 0.0031308 ? linear * 12.92 : 1.055 * linear ** (1 / 2.4) - 0.055
  const decode = (channel: number) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  const share = Number(alpha) / 100
  return decode(share + encode(luminance(page)) * (1 - share))
}

function contrast(a: string, b: string, page: string): number {
  const [light, dark] = [luminance(a, page), luminance(b, page)].sort((x, y) => y - x)
  return (light! + 0.05) / (dark! + 0.05)
}

describe("docs design", () => {
  it("declares every --vh-* token that the shell reads", () => {
    const declared = new Set([...sources, sharedUi, theme].flatMap(source => [...source.matchAll(/(--vh-[\w-]+)\s*:/g)].map(match => match[1]!)))
    for (const source of sources) {
      for (const match of source.matchAll(/'(--vh-[\w-]+)'\s*:|setProperty\("(--vh-[\w-]+)"/g)) declared.add((match[1] ?? match[2])!)
    }
    const read = new Set(sources.flatMap(source => [...source.matchAll(/var\((--vh-[\w-]+)\s*\)/g)].map(match => match[1]!)))

    expect([...read].filter(name => !declared.has(name))).toEqual([])
  })

  it.each([":root", ":root.dark"])("keeps body text at 4.5:1 or more on the page and the muted surface in %s", (selector) => {
    const page = token(selector, "--ui-bg", theme)
    for (const text of ["--ui-text-dimmed", "--ui-text-muted", "--ui-text", "--ui-text-highlighted"]) {
      for (const surface of ["--ui-bg", "--ui-bg-muted", "--ui-bg-elevated"]) {
        expect(contrast(token(selector, text, theme), token(selector, surface, theme), page), `${text} on ${surface}`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it("takes its colors from the design system", () => {
    expect([...design.matchAll(/^\s*(--ui-(?:bg|border|text)[\w-]*|--ui-radius|--font-[\w-]+)\s*:/gm)].map(match => match[1])).toEqual([])
  })

  it("paints a faint grain that `--vh-grain: none` turns off", () => {
    expect(token(":root", "--vh-grain")).toContain("feTurbulence")
    expect(token(":root", "--vh-grain")).toContain("opacity='0.035'")
    expect(design).toMatch(/body,\s*\.vh-grain-surface\s*\{[^}]*background-image:\s*var\(--vh-grain\)/)
  })

  it("wraps long code in a table cell and keeps a short identifier on one line", () => {
    const cell = ".docs-content td > code:only-child"
    expect(token(cell, "white-space")).toBe("")
    expect(token(cell, "display")).toBe("inline-block")
    expect(token(cell, "width")).toBe("max-content")
    expect(token(cell, "max-width")).toBe("24rem")
  })

  it("keeps the space around the blocks that Markdown writes, and the markers of its lists", () => {
    const rules = [...design.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => [selector!.replace(/\/\*[\s\S]*?\*\//g, "").trim(), body!] as const)
    const body = (selector: string) => rules.find(rule => rule[0] === selector)?.[1] ?? ""
    const prose = ":is(.docs-content :where(.comark-content), .vh-docs-home-prose) >"
    const blocks = ":is(p, ul, ol, blockquote, div:has(> table))"
    const list = ":is(ul, ol):not([class])"
    const parent = ":is(ul, ol, blockquote):not([class])"

    expect(body(`${prose} :where(${blocks})`)).toMatch(/margin-block:\s*1\.25rem;/)
    expect(body(`${prose} :where(${blocks}:is(:first-child, :is(.cl-heading, h2, h3, h4) + *))`)).toMatch(/margin-top:\s*0;/)
    for (const heading of ["h2", "h3"]) expect(token(`.docs-content ${heading} + p`, "margin-top")).toBe("")
    const markers = body(`${prose} :where(${list}),\n${prose} :where(${parent}) :where(${list})`)
    expect(markers).toContain("padding-inline-start: 1.5rem;")
    expect(markers).toContain("list-style: disc;")
    expect(body(`${prose} :where(ol:not([class])),\n${prose} :where(${parent}) :where(ol:not([class]))`)).toMatch(/list-style:\s*decimal;/)
  })
})
