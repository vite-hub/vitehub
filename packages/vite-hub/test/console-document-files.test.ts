import { parse as parseYaml } from "yaml"
import { describe, expect, it } from "vitest"

import { consoleDocumentDestination, consoleDocumentHasBody, consoleDocumentText, consoleSingularLabel } from "../src/console/runtime/client/documents.ts"
import { parseConsoleDocumentCollections } from "../src/console/runtime/definitions.ts"

const data = {
  title: "Hello: world",
  draft: false,
  count: 3,
  version: "1.0",
  flag: "yes",
  author: { name: "Ada", links: [{ label: "Site", url: "https://ada.dev" }], empty: {} },
  tags: ["vue", "-dash"],
  none: [],
}

describe("Console document files", () => {
  it("renders nested frontmatter as YAML blocks that read back to the same values", () => {
    const text = consoleDocumentText({ body: "Body", data }, "markdown")
    expect(text).toContain("author:\n  name: Ada\n  links:\n    - label: Site\n      url: https://ada.dev\n")
    expect(text).not.toContain("{\"name\"")
    expect(text.endsWith("---\n\nBody\n")).toBe(true)
    const frontmatter = /^---\n([\s\S]*?)---\n/.exec(text)![1]!
    expect(parseYaml(frontmatter)).toEqual(data)
  })

  it("renders JSON and YAML documents without a body", () => {
    expect(consoleDocumentText({ body: "", data }, "json")).toBe(`${JSON.stringify(data, null, 2)}\n`)
    const yaml = consoleDocumentText({ body: "", data }, "yaml")
    expect(yaml.startsWith("title: \"Hello: world\"\n")).toBe(true)
    expect(parseYaml(yaml)).toEqual(data)
    expect(consoleDocumentText({ body: "", data: {} }, "yaml")).toBe("{}\n")
  })

  it("keeps starter Markdown, field help and choices on singleton blocks", () => {
    const home = { kind: "singleton", document: "home", label: "Home", name: "home", path: "home.md", schema: { type: "object" } }
    const alert = {
      name: "alert", kind: "block", label: "Alert", description: "A highlighted note.", template: "## Read this",
      props: { type: { type: "string", default: "info", options: ["info", "warning"], description: "Severity" }, icon: { type: "image", store: "media" } },
    }
    expect(parseConsoleDocumentCollections([{ ...home, components: [alert] }])[0]?.components).toEqual([alert])

    const invalid = { ...alert, template: 42, props: { type: { type: "string", options: ["info", false], description: [] } } }
    const [parsed] = parseConsoleDocumentCollections([{ ...home, components: [invalid] }])
    expect(parsed?.components?.[0]).not.toHaveProperty("template")
    expect(parsed?.components?.[0]?.props.type).toEqual({ type: "string" })
  })

  it("keeps pages out of settings in navigation and search", () => {
    const pages = parseConsoleDocumentCollections([{ kind: "singleton", name: "landing", label: "Landing", document: "landing", path: "landing.json", schema: {}, routable: true }])
    expect(pages.map(consoleDocumentDestination)).toEqual(["page"])
    expect(pages.map(consoleSingularLabel)).toEqual(["Page"])
    expect(consoleDocumentDestination({ kind: "singleton", url: "/" })).toBe("page")
    expect(consoleDocumentDestination({ kind: "singleton" })).toBe("settings")
    expect(consoleDocumentDestination({ kind: "documents", url: "/blog/:id" })).toBe("collection")
    expect(consoleDocumentDestination({})).toBe("collection")
    expect(consoleSingularLabel({ kind: "singleton", label: "Settings" })).toBe("Settings file")
    expect(consoleSingularLabel({ kind: "singleton", label: "Home", url: "/" })).toBe("Page")
  })

  it("reads singletons, formats and the default sort from the collections an owner returns", () => {
    const base = { access: { read: true }, label: "Settings", name: "settings", path: "settings.json", schema: { type: "object" } }
    expect(parseConsoleDocumentCollections([{ ...base, kind: "singleton", document: "settings", format: "json" }])[0]).toMatchObject({ kind: "singleton", document: "settings", format: "json" })
    expect(parseConsoleDocumentCollections([base])[0]).not.toHaveProperty("kind")
    expect(parseConsoleDocumentCollections([base])[0]).not.toHaveProperty("format")
    expect(parseConsoleDocumentCollections([{ ...base, kind: "singleton" }])[0]).not.toHaveProperty("kind")
    expect(parseConsoleDocumentCollections([{ ...base, kind: "documents", format: "yaml" }])[0]).toMatchObject({ kind: "documents", format: "yaml" })
    expect(parseConsoleDocumentCollections([{ ...base, sort: { field: "date", direction: "desc" } }])[0]).toMatchObject({ sort: { field: "date", direction: "desc" } })
    expect(parseConsoleDocumentCollections([{ ...base, sort: { field: "date", direction: "down" } }])[0]).not.toHaveProperty("sort")
    expect(consoleDocumentHasBody({ format: "yaml" })).toBe(false)
    expect(consoleDocumentHasBody({})).toBe(true)
  })
})
