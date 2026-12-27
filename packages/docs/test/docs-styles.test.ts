import { fileURLToPath } from "node:url"

import { compile } from "tailwindcss"
import { describe, expect, it } from "vitest"

import { comarkStylesheets, createDocsContentClassesExtractor, extractDocsContentClasses, kitStylesheet } from "../src/docs-styles.ts"

describe("extractDocsContentClasses", () => {
  it("extracts HTML, MDC shorthand, dynamic :class, and YAML classes while ignoring prose and non-markdown code blocks", async () => {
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
      '::card{#intro class="px-1.5 gap-2.5" title="ignored.class"}',
      "Body",
      "::",
      "",
      "[Link](/){.sm:grid-cols-2}",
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
      "",
      "```markdown",
      "---",
      "class: [broken",
      "---",
      "```",
    ].join("\n")

    const classes = await extractDocsContentClasses([markdown])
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

  it.each([
    ["::div\n---\nclass: >-\n  bg-fuchsia-950\n  p-11\n---\n::", ".bg-fuchsia-950", ".p-11"],
    ["::div\n---\nclass:\n  - bg-fuchsia-950\n  - p-11\n---\n::", ".bg-fuchsia-950", ".p-11"],
    ["[Link](/){.bg-fuchsia-950.2xl:block}", ".bg-fuchsia-950", ".\\32 xl\\:block"],
    ["    ```text\n    class=\"p-11\"\n\n::div{.bg-fuchsia-950}\n::", ".bg-fuchsia-950"],
  ])("compiles the classes that Comark renders for %j", async (markdown, ...selectors) => {
    const classes = await extractDocsContentClasses([`${markdown}\n\nProse p-12.\n\n> \`\`\`ts\n> const demo = 'class="p-13"'\n> \`\`\``])
    const compiler = await compile("@theme { --spacing: .25rem; --color-fuchsia-950: purple; --breakpoint-2xl: 96rem; } @tailwind utilities;")
    const css = compiler.build(classes)
    for (const selector of selectors) expect(css).toContain(selector)
    expect(css).not.toContain(".p-12")
    expect(css).not.toContain(".p-13")
    if (!selectors.includes(".p-11")) expect(css).not.toContain(".p-11")
  })

  it("matches full extraction byte-for-byte across edits, additions, and removals in the incremental extractor", async () => {
    const extract = createDocsContentClassesExtractor()
    const initial: Array<[string, string]> = [
      ["docs\0a.md", '<div class="flex gap-2">A</div>'],
      ["docs\0b.md", '<span class="text-sm font-medium">B</span>'],
    ]
    expect(await extract(initial)).toEqual(await extractDocsContentClasses(initial.map(([, md]) => md)))

    const edited: Array<[string, string]> = [
      ["docs\0a.md", '<div class="flex gap-2">A</div>'],
      ["docs\0b.md", '<span class="text-lg ring-2">B edited</span>'],
      ["docs\0c.md", '::card{.rounded-xl}\nC\n::'],
    ]
    expect(await extract(edited)).toEqual(await extractDocsContentClasses(edited.map(([, md]) => md)))

    const removed: Array<[string, string]> = [
      ["docs\0a.md", '<div class="flex gap-2">A</div>'],
    ]
    expect(await extract(removed)).toEqual(await extractDocsContentClasses(removed.map(([, md]) => md)))
    expect(await extract(removed)).toEqual(["flex", "gap-2"])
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
    expect(bundle.names).not.toContain("chat")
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
