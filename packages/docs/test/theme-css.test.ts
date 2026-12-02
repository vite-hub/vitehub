import { existsSync } from "node:fs"
import { fileURLToPath } from "node:url"

import postcss from "postcss"
import { describe, expect, it } from "vitest"

import { docsThemeCss } from "../src/theme-css.ts"

const themeUrl = import.meta.resolve("@vite-hub/ui/theme.css")
const file = fileURLToPath(themeUrl)

describe("the design system inside an app", () => {
  it("keeps every shared selector, including imported focus rules and system dark mode, on docs pages", () => {
    const css = postcss.parse(docsThemeCss(file))
    const selectors: string[] = []
    css.walkRules(rule => { selectors.push(...rule.selectors) })

    expect(selectors.length).toBeGreaterThan(20)
    expect(selectors.every(selector => selector.includes(":where(.vh-docs)"))).toBe(true)
    expect(selectors).toContain(":root:where(.vh-docs):not(.light):not(.dark)")
    expect(selectors).toContain(":where(.vh-docs) :focus-visible")
    expect(selectors).toContain(":where(.vh-docs) ::selection")
    const imports: string[] = []
    css.walkAtRules("import", rule => { imports.push(rule.params) })
    expect(imports).toEqual([])
  })

  it("keeps font values on the docs root without changing Tailwind's theme or the app's color aliases", () => {
    const css = postcss.parse(docsThemeCss(file))
    const fonts: Array<{ selector: string, value: string }> = []
    css.walkDecls("--font-sans", (declaration) => {
      const rule = declaration.parent
      if (rule?.type === "rule") fonts.push({ selector: rule.selector, value: declaration.value })
    })
    expect(fonts).toEqual([{ selector: ":root:where(.vh-docs)", value: expect.stringContaining('"Geist"') }])
    const themes: string[] = []
    css.walkAtRules("theme", rule => { themes.push(rule.params) })
    expect(themes).toEqual([])
    const colors: string[] = []
    css.walkDecls(/^--ui-(primary|error)$/, declaration => { colors.push(declaration.prop) })
    expect(colors).toEqual([])
  })

  it("keeps the app's shadcn/ui tokens, such as --radius, and gives the theme's tokens their values", () => {
    const css = postcss.parse(docsThemeCss(file))
    const declared = new Set<string>()
    const values = new Map<string, string>()
    css.walkDecls(/^--/, (declaration) => {
      const rule = declaration.parent
      if (rule?.type !== "rule" || !rule.selector.includes(".ui-sdk")) declared.add(declaration.prop)
      if (rule?.type === "rule" && rule.selector === ":root:where(.vh-docs)") values.set(declaration.prop, declaration.value)
    })

    expect([...declared].filter(name => !/^--(?:ui|vh|trees|tw|font)-/.test(name))).toEqual([])
    expect(values.get("--ui-bg")).toBe("oklch(1 0 0)")
    expect(values.get("--ui-radius")).toBe("0.25rem")
    expect(values.get("--vh-focus")).toMatch(/^oklch\(/)
  })

  it("sets outline and menu tokens only at docs kit roots in each color mode", () => {
    const css = postcss.parse(docsThemeCss(file))
    const tokens: Array<[string, string, string, string]> = []
    css.walkDecls(/^--(input|popover)$/, declaration => {
      const rule = declaration.parent
      if (rule?.type !== "rule") return
      const condition = rule.parent?.type === "atrule" ? rule.parent.params : ""
      tokens.push([rule.selector, condition, declaration.prop, declaration.value])
    })

    const kit = " :where(.vh-docs-workspace, .vh-example-live).ui-sdk"
    const light = ":root:where(.vh-docs)"
    const dark = `${light}.dark`
    const system = `${light}:not(.light):not(.dark)`
    expect(tokens).toEqual([
      [light + kit, "", "--input", "oklch(0.87 0 0)"],
      [light + kit, "", "--popover", "rgb(255 255 255 / 92%)"],
      [dark + kit, "", "--input", "oklch(1 0 0 / 16%)"],
      [dark + kit, "", "--popover", "rgb(23 23 23 / 92%)"],
      [system + kit, "(prefers-color-scheme: dark)", "--input", "oklch(1 0 0 / 16%)"],
      [system + kit, "(prefers-color-scheme: dark)", "--popover", "rgb(23 23 23 / 92%)"],
    ])
  })

  it("scans the shared component classes from the generated stylesheet's location", () => {
    const sources: string[] = []
    postcss.parse(docsThemeCss(file)).walkAtRules("source", rule => { sources.push(JSON.parse(rule.params)) })

    expect(sources).toEqual([fileURLToPath(new URL("./theme.js", themeUrl))])
    expect(sources.every(source => existsSync(source))).toBe(true)
  })
})
