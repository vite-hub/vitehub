import { fileURLToPath } from "node:url"

import postcss from "postcss"
import { describe, expect, it } from "vitest"

import { docsThemeCss } from "../src/theme-css.ts"

const file = fileURLToPath(new URL("../runtime/theme/vitehub.css", import.meta.url))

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
    const values = new Map<string, string>()
    const kitValues = new Map<string, string>()
    css.walkDecls(/^--/, (declaration) => {
      const rule = declaration.parent
      if (rule?.type === "rule" && rule.selector === ":root:where(.vh-docs)") values.set(declaration.prop, declaration.value)
      if (!/^--(?:ui|vh|trees|tw|font)-/.test(declaration.prop)) {
        expect(rule?.type === "rule" && rule.selectors.every(selector => selector.endsWith(" :where(.ui-sdk)"))).toBe(true)
        if (rule?.type === "rule") kitValues.set(`${rule.selector} ${declaration.prop}`, declaration.value)
      }
    })

    expect(values.get("--ui-bg")).toBe("oklch(1 0 0)")
    expect(values.get("--ui-radius")).toBe("0.25rem")
    expect(values.get("--vh-focus")).toMatch(/^oklch\(/)
    expect(kitValues.get(":root:where(.vh-docs) :where(.ui-sdk) --background")).toBe(values.get("--ui-bg"))
    expect(kitValues.get(":root:where(.vh-docs) :where(.ui-sdk) --radius")).toBe(values.get("--ui-radius"))
    expect(kitValues.get(":root:where(.vh-docs).dark :where(.ui-sdk) --background")).toMatch(/^oklch\(/)
  })
})
