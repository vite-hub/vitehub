import linkify from "comark/plugins/linkify"
import { beforeEach, describe, expect, it } from "vitest"

import { renderMarkdownTemplate } from "../src/index.ts"
import { mayContainLiteralContext, prepareTemplate } from "../src/prepare.ts"
import { compiledTemplateCache } from "../src/render.ts"

describe("prepareTemplate fast-path and compiled template LRU cache", () => {
  beforeEach(() => {
    compiledTemplateCache.clear()
  })

  it("uses the fast-path in prepareTemplate when source has no literal code or HTML constructs", async () => {
    const template = [
      "# Hello {{ data.name }}",
      "",
      "Run `pnpm test` and check `dist/index.js` for **{{ data.target }}**.",
      "",
      "::if{:condition=\"data.ready\"}",
      "- Ready for {{ data.target }}",
      "::else",
      "- Waiting",
      "::",
      "::",
      "",
      "::each{:items=\"data.tags\" as=\"tag\"}",
      "- {{ tag }}",
      "::",
    ].join("\n")

    expect(mayContainLiteralContext(template)).toBe(false)
    const firstPrepared = await prepareTemplate(template)
    const secondPrepared = await prepareTemplate("Plain text without directives")
    expect(firstPrepared.template).toBe(template)
    expect(firstPrepared.restore).toBe(secondPrepared.restore)
    expect(firstPrepared.restore("rendered")).toBe("rendered")

    const rendered = await renderMarkdownTemplate(template, {
      data: { name: "Ada", ready: true, target: "prod", tags: ["a", "b"] },
    })
    expect(rendered).toContain("# Hello Ada")
    expect(rendered).toContain("Run `pnpm test` and check `dist/index.js` for **prod**.")
    expect(rendered).toContain("- Ready for prod")
    expect(rendered).toContain("- a\n- b")
  })

  it("still validates branch errors on the fast-path", async () => {
    await expect(prepareTemplate("::else\nOrphan\n::")).rejects.toMatchObject({ code: "MARKDOWN_TEMPLATE_R0025" })
    await expect(prepareTemplate("::if{:condition=\"data.ok\"}\nA\n::else\nB\n::else-if{:condition=\"data.x\"}\nC\n::\n::\n::"))
      .rejects.toMatchObject({ code: "MARKDOWN_TEMPLATE_R0026" })
    await expect(prepareTemplate("::if{:condition=\"data.ok\"}\nA\n::else{x=\"1\"}\nB\n::\n::"))
      .rejects.toMatchObject({ code: "MARKDOWN_TEMPLATE_R0027" })
    await expect(prepareTemplate("::if{:condition=\"data.ok\"}\nUnclosed"))
      .rejects.toMatchObject({ code: "MARKDOWN_TEMPLATE_R0029" })
  })

  it.each([
    ["backtick fence", "```md\n::else\n::if{:condition=\"data.missing\"}\n```\n\n::if{:condition=\"data.ok\"}\nShown {{ data.name }}\n::", true],
    ["tilde fence", "~~~md\n::else\n::if{:condition=\"data.missing\"}\n~~~\n\n::if{:condition=\"data.ok\"}\nShown {{ data.name }}\n::", true],
    ["four-space indented code", "    ::else\n    ::if{:condition=\"data.missing\"}\n\n::if{:condition=\"data.ok\"}\nShown {{ data.name }}\n::", true],
    ["tab indented code", "\t::else\n\t::if{:condition=\"data.missing\"}\n\n::if{:condition=\"data.ok\"}\nShown {{ data.name }}\n::", true],
    ["HTML pre", "<pre>\n::else\n::if{:condition=\"data.missing\"}\n</pre>\n\n::if{:condition=\"data.ok\"}\nShown {{ data.name }}\n::", true],
    ["uppercase HTML PRE", "<PRE>\n::else\n</PRE>\n\n::if{:condition=\"data.ok\"}\nShown {{ data.name }}\n::", true],
    ["HTML code", "<code>\n::else\n</code>\n\n::if{:condition=\"data.ok\"}\nShown {{ data.name }}\n::", true],
    ["HTML script", "<script>\n::else\n</script>\n\n::if{:condition=\"data.ok\"}\nShown {{ data.name }}\n::", true],
    ["HTML style", "<style>\n::else\n</style>\n\n::if{:condition=\"data.ok\"}\nShown {{ data.name }}\n::", true],
    ["HTML textarea", "<textarea>\n::else\n</textarea>\n\n::if{:condition=\"data.ok\"}\nShown {{ data.name }}\n::", true],
    ["HTML kbd", "<kbd>\n::else\n</kbd>\n\n::if{:condition=\"data.ok\"}\nShown {{ data.name }}\n::", true],
    ["HTML samp", "<samp>\n::else\n</samp>\n\n::if{:condition=\"data.ok\"}\nShown {{ data.name }}\n::", true],
    ["HTML var", "<var>\n::else\n</var>\n\n::if{:condition=\"data.ok\"}\nShown {{ data.name }}\n::", true],
    ["multiline double backtick span", "``\n::else\n``\n\n::if{:condition=\"data.ok\"}\nShown {{ data.name }}\n::", true],
    ["multiline single backtick span", "`\n::else\n`\n\n::if{:condition=\"data.ok\"}\nShown {{ data.name }}\n::", true],
    ["escaped backtick opening multiline span", "\\`a`\n::else\n`\n\n::if{:condition=\"data.ok\"}\nShown {{ data.name }}\n::", true],
    ["link destination backtick before multiline span", "[a](https://example.com/`x) `\n::else\n`\n\n::if{:condition=\"data.ok\"}\nShown {{ data.name }}\n::", true],
    ["inline Comark code component", "Prefix :code[\n::else\n]\n\n::if{:condition=\"data.ok\"}\nShown {{ data.name }}\n::", true],
    ["unicode line separator inside backticks", "`a\u2028::else\u2028`\n\n::if{:condition=\"data.ok\"}\nShown {{ data.name }}\n::", true],
    ["balanced inline code beside directive", "Run `pnpm build`\n::if{:condition=\"data.ok\"}\nShown {{ data.name }}\n::", false],
    ["balanced inline code in parentheses with binding on same line", "Run (`pnpm build`) for {{ data.name }}\n::if{:condition=\"data.ok\"}\nShown {{ data.name }}\n::", false],
  ])("keeps exact parity for %s", async (_label, template, expectsLiteralCheck) => {
    expect(mayContainLiteralContext(template)).toBe(expectsLiteralCheck)
    const data = { ok: true, name: "Ada" }
    const defaultOutput = await renderMarkdownTemplate(template, { data })
    const forcedFreshOutput = await renderMarkdownTemplate(template, {
      data,
      plugins: [{ name: "parity-probe" }],
    })
    expect(defaultOutput).toBe(forcedFreshOutput)
    expect(defaultOutput).toContain("Shown Ada")
  })

  it("reuses the cached AST across repeated renders without mutating it", async () => {
    const template = [
      "---",
      "title: Cache Test",
      "---",
      "",
      "# {{ frontmatter.title }} — {{ data.user }}",
      "",
      "::if{:condition=\"data.flag\"}",
      "Flagged: [Open](){:href=\"data.url\"}",
      "::else",
      "Unflagged",
      "::",
      "::",
      "",
      "::each{:items=\"data.items\" as=\"item\"}",
      "- {{ item }}",
      "::",
      "",
      "<policy :owner=\"data.user\">",
      "Owner is {{ data.user }}.",
      "</policy>",
      "",
      "```md",
      "::else",
      "{{ data.literal }}",
      "```",
    ].join("\n")

    const first = await renderMarkdownTemplate(template, {
      data: { user: "Ada", flag: true, url: "https://example.com/1", items: ["one", "two"] },
    })
    const cachedEntry = compiledTemplateCache.get(template)
    expect(cachedEntry).toBeDefined()
    const treeSnapshot = structuredClone(cachedEntry!.tree)

    const second = await renderMarkdownTemplate(template, {
      data: { user: "Grace", flag: false, url: "https://example.com/2", items: ["alpha"] },
    })
    const third = await renderMarkdownTemplate(template, {
      data: { user: "Linus", flag: true, url: "https://example.com/3", items: [] },
    })

    expect(compiledTemplateCache.get(template)).toBe(cachedEntry)
    expect(cachedEntry!.tree).toEqual(treeSnapshot)

    expect(first).toContain("# Cache Test — Ada")
    expect(first).toContain("Flagged: [Open](https://example.com/1)")
    expect(first).toContain("- one\n- two")
    expect(first).toContain('<policy owner="Ada">\n\nOwner is Ada.\n\n</policy>')
    expect(first).toContain("```md\n::else\n{{ data.literal }}\n```")

    expect(second).toContain("# Cache Test — Grace")
    expect(second).toContain("Unflagged")
    expect(second).not.toContain("Flagged:")
    expect(second).toContain("- alpha")
    expect(second).toContain('<policy owner="Grace">\n\nOwner is Grace.\n\n</policy>')

    expect(third).toContain("# Cache Test — Linus")
    expect(third).toContain("Flagged: [Open](https://example.com/3)")
    expect(third).not.toContain("- alpha")
  })

  it("bounds the compiled template cache to 64 entries with LRU eviction", async () => {
    const makeTemplate = (id: number) => `Unique cache entry ${id}: {{ data.value }}`

    await renderMarkdownTemplate(makeTemplate(0), { data: { value: "v0" } })
    const entry0 = compiledTemplateCache.get(makeTemplate(0))
    expect(entry0).toBeDefined()
    expect(compiledTemplateCache.size).toBe(1)

    for (let i = 1; i < 64; i++) {
      await renderMarkdownTemplate(makeTemplate(i), { data: { value: `v${i}` } })
    }
    expect(compiledTemplateCache.size).toBe(64)

    await renderMarkdownTemplate(makeTemplate(0), { data: { value: "refresh-0" } })
    expect(compiledTemplateCache.get(makeTemplate(0))).toBe(entry0)

    await renderMarkdownTemplate(makeTemplate(64), { data: { value: "v64" } })
    expect(compiledTemplateCache.size).toBe(64)
    expect(compiledTemplateCache.get(makeTemplate(0))).toBe(entry0)
    expect(compiledTemplateCache.has(makeTemplate(1))).toBe(false)

    for (let i = 65; i < 150; i++) {
      await renderMarkdownTemplate(makeTemplate(i), { data: { value: `v${i}` } })
    }
    expect(compiledTemplateCache.size).toBe(64)
    expect(compiledTemplateCache.has(makeTemplate(0))).toBe(false)
  })

  it("bypasses the default cache when custom plugins are passed without polluting it", async () => {
    const template = "Visit https://example.com, {{ data.name }}!"
    let pluginRuns = 0
    const counterPlugin = {
      name: "counter-plugin",
      pre() {
        pluginRuns++
      },
    }

    await expect(renderMarkdownTemplate(template, {
      data: { name: "Ada" },
      plugins: [linkify(), counterPlugin],
    })).resolves.toBe("Visit <https://example.com>, Ada!")
    expect(pluginRuns).toBe(1)
    expect(compiledTemplateCache.has(template)).toBe(false)

    await expect(renderMarkdownTemplate(template, {
      data: { name: "Grace" },
      plugins: [linkify(), counterPlugin],
    })).resolves.toBe("Visit <https://example.com>, Grace!")
    expect(pluginRuns).toBe(2)
    expect(compiledTemplateCache.has(template)).toBe(false)

    await expect(renderMarkdownTemplate(template, { data: { name: "Ada" } }))
      .resolves.toBe("Visit https://example.com, Ada!")
    const cachedEntry = compiledTemplateCache.get(template)
    expect(cachedEntry).toBeDefined()

    await expect(renderMarkdownTemplate(template, { data: { name: "Grace" }, plugins: [] }))
      .resolves.toBe("Visit https://example.com, Grace!")
    expect(compiledTemplateCache.get(template)).toBe(cachedEntry)

    await expect(renderMarkdownTemplate(template, {
      data: { name: "Linus" },
      plugins: [linkify(), counterPlugin],
    })).resolves.toBe("Visit <https://example.com>, Linus!")
    expect(pluginRuns).toBe(3)
    expect(compiledTemplateCache.get(template)).toBe(cachedEntry)
  })
})
