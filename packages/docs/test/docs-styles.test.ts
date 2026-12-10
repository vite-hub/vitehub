import { fileURLToPath } from "node:url"

import { describe, expect, it } from "vitest"

import { comarkStylesheets, extractDocsContentClasses, kitStylesheet } from "../src/docs-styles.ts"

describe("extractDocsContentClasses", () => {
  it("extracts HTML, MDC shorthand, dynamic :class, and YAML classes while ignoring prose and non-markdown code blocks", () => {
    const markdown = [
      "---",
      "title: Example",
      "class: max-w-4xl mx-auto",
      "---",
      "",
      "Some prose with [vitehub:agent] and fake-utility-name and bg-red-500.",
      "",
      '<div class="flex flex-col h-[32rem] max-w-lg">content</div>',
      '<div :class="active ? \'ring-2 ring-primary\' : \'opacity-50\'">toggle</div>',
      "",
      "::card{#intro.px-1.5.gap-2.5.sm:grid-cols-2 title=\"ignored.class\"}",
      "Body",
      "::",
      "",
      "```ts",
      'const ignored = "bg-emerald-950 text-[99px] [vitehub:agent]"',
      "```",
      "",
      "::example",
      "```md",
      '<span class="text-balance underline">Preview class</span>',
      "::box{.rounded-xl.!mt-0}",
      "::",
      "```",
      "::",
    ].join("\n")

    const classes = extractDocsContentClasses([markdown])
    expect(classes).toEqual([
      "!mt-0",
      "flex",
      "flex-col",
      "gap-2.5",
      "h-[32rem]",
      "max-w-4xl",
      "max-w-lg",
      "mx-auto",
      "opacity-50",
      "px-1.5",
      "ring-2",
      "ring-primary",
      "rounded-xl",
      "sm:grid-cols-2",
      "text-balance",
      "underline",
    ])
    expect(classes).not.toContain("[vitehub:agent]")
    expect(classes).not.toContain("bg-emerald-950")
    expect(classes).not.toContain("bg-red-500")
    expect(classes).not.toContain("ignored.class")
  })
})

describe("comarkStylesheets", () => {
  it("splits comark-ui styles into a small core tier and an extra widgets tier", () => {
    const bundle = comarkStylesheets()
    expect(bundle.base).not.toBeNull()
    expect(bundle.extra).not.toBeNull()
    expect(bundle.base!.names).toContain("code")
    expect(bundle.base!.names).toContain("links")
    expect(bundle.base!.names).toContain("tabs")
    expect(bundle.extra!.names).toContain("charts")
    expect(bundle.extra!.names).toContain("mermaid")
    expect(bundle.extra!.names).toContain("issues")
    expect(bundle.base!.css.length).toBeLessThan(60_000)
    expect(bundle.base!.css.length).toBeLessThan(bundle.extra!.css.length)
  })
})

describe("kitStylesheet", () => {
  it("wraps default.scoped.css in @layer kit with the shared layer order", () => {
    const cssPath = fileURLToPath(import.meta.resolve("@vite-hub/kit/styles/default.scoped.css"))
    const result = kitStylesheet(cssPath)
    expect(result.file).toMatch(/^kit-[a-f0-9]{10}\.css$/)
    expect(result.css.startsWith("@layer theme, base, kit, comark, components, utilities;\n@layer kit {\n")).toBe(true)
    expect(result.css).toContain(":where(.ui-sdk)")
  })
})
