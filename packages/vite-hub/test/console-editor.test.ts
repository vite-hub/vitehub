// @vitest-environment happy-dom
import { Editor } from "@tiptap/core"
import { NodeSelection } from "@tiptap/pm/state"
import StarterKit from "@tiptap/starter-kit"
import { createContentEditorCodec } from "@vite-hub/content/editor"
import { resolveAttributes } from "comark/render"
import { afterEach, describe, expect, it } from "vitest"

import {
  consoleAppMediaSrc,
  consoleComponentDefaults,
  readComponentProp,
  writeComponentProp,
  consoleEditorComponents,
  consoleEditorMedia,
  consoleHeadingSlug,
  consoleSlashGroups,
  splitConsoleFrontmatter,
} from "../src/console/runtime/client/editor.ts"
import { consoleProject, setConsoleProject } from "../src/console/runtime/client/project.ts"

import type { ConsoleDocumentComponent } from "../src/console/runtime/definitions.ts"

const alert: ConsoleDocumentComponent = { description: "A highlighted note", kind: "block", label: "Alert", name: "alert", props: { type: { default: "info", type: "string" } } }
const badge: ConsoleDocumentComponent = { kind: "inline", label: "Badge", name: "badge", props: {} }

const pageProject = consoleProject()
const consolePage = "https://console.example.com/p/site/content/blog/paris"

afterEach(() => {
  setConsoleProject(pageProject)
})

describe("Console body editor menus", () => {
  it("resolves media for display without rewriting stored paths", async () => {
    const codec = createContentEditorCodec()
    const editor = new Editor({ extensions: [StarterKit, consoleEditorMedia(src => `/served/${src}`)] })
    try {
      for (const { file, tag } of [{ file: "photo.png", tag: "img" }, { file: "movie.mp4", tag: "video" }, { file: "sound.mp3", tag: "audio" }]) {
        const markdown = `![Media](uploads/${file})`
        editor.commands.setContent(await codec.fromMarkdown(markdown))
        expect(editor.view.dom.querySelector(`${tag}[src]`)?.getAttribute("src")).toBe(`/served/uploads/${file}`)
        expect(await codec.toMarkdown(editor.getJSON())).toContain(`](uploads/${file})`)
      }
    } finally {
      editor.destroy()
    }
  })
  it("shows relative body media from the app, not from the Console page", async () => {
    setConsoleProject({ app: { base: "/site", origin: "https://app.example.com" }, base: "/p/site", origin: "", remote: true })
    expect(consoleAppMediaSrc("./towers.jpg", "/blog/paris", consolePage)).toBe("https://app.example.com/site/blog/towers.jpg")
    const codec = createContentEditorCodec()
    const editor = new Editor({ extensions: [StarterKit, consoleEditorMedia(src => consoleAppMediaSrc(src, "/blog/paris", consolePage))] })
    try {
      for (const [src, shown] of [
        ["/images/towers.jpg", "https://app.example.com/images/towers.jpg"],
        ["./towers.jpg", "https://app.example.com/site/blog/towers.jpg"],
        ["https://cdn.example.com/towers.jpg", "https://cdn.example.com/towers.jpg"],
      ]) {
        editor.commands.setContent(await codec.fromMarkdown(`![Towers](${src})`))
        expect(editor.view.dom.querySelector("img[src]")?.getAttribute("src")).toBe(shown)
      }
    } finally {
      editor.destroy()
    }
    expect(consoleAppMediaSrc("images/towers.jpg", undefined, consolePage)).toBe("https://app.example.com/site/images/towers.jpg")
    expect(consoleAppMediaSrc("data:image/png;base64,AA==", undefined, consolePage)).toBeUndefined()
    setConsoleProject(pageProject)
    expect(consoleAppMediaSrc("./towers.jpg", "/blog/paris", "https://app.example.com/_vitehub/content/blog/paris")).toBe("https://app.example.com/blog/towers.jpg")
  })

  it("keeps the original image path when copied and pasted", async () => {
    const codec = createContentEditorCodec()
    const markdown = "![Towers](./towers.jpg)"
    const editor = new Editor({
      content: await codec.fromMarkdown(markdown),
      extensions: [StarterKit, consoleEditorMedia(src => consoleAppMediaSrc(src, "/blog/paris", consolePage))],
    })
    try {
      const { doc } = editor.state
      const { dom } = editor.view.serializeForClipboard(NodeSelection.create(doc, 1).content())
      expect(dom.querySelector("img")?.getAttribute("src")).toBe("./towers.jpg")
      editor.commands.clearContent()
      expect(editor.view.pasteHTML(dom.innerHTML)).toBe(true)
      expect((await codec.toMarkdown(editor.getJSON())).trim()).toBe(markdown)
    } finally {
      editor.destroy()
    }
  })

  it("groups the slash menu and lists components with their description or Markdown", () => {
    const groups = consoleSlashGroups([alert, badge])
    expect(groups.map(group => group[0])).toEqual([
      { label: "Basic blocks", type: "label" },
      { label: "Media", type: "label" },
      { label: "Components", type: "label" },
    ])
    expect(groups[0]!.slice(1).map(item => item.label)).toEqual(["Text", "Heading 1", "Heading 2", "Heading 3", "Bulleted list", "Numbered list", "Quote", "Code", "Divider", "Table"])
    expect(groups[2]!.slice(1)).toEqual([
      expect.objectContaining({ component: "alert", description: "A highlighted note", keywords: expect.arrayContaining(["alert", "highlighted", "note"]), kind: "component" }),
      expect.objectContaining({ component: "badge", description: ":badge", kind: "component" }),
    ])
    expect(consoleSlashGroups([])).toHaveLength(2)
  })

  it("keeps component names separate from schema node names", () => {
    const table = { ...alert, name: "table" }
    expect(consoleEditorComponents([alert, table, { ...badge, name: "Bad" }])).toEqual([alert, table])
    expect(consoleEditorComponents(undefined)).toEqual([])
    expect(consoleComponentDefaults(alert)).toEqual({ type: "info" })
  })

  it("inserts references and typed defaults and keeps them when editing a different field", async () => {
    const codec = createContentEditorCodec()
    const doc = await codec.fromMarkdown("::note\n## **Walk** home\n::\n")
    const node = doc.content?.[0]
    if (!node?.attrs) throw new Error("Missing note")
    const note: ConsoleDocumentComponent = { ...alert, name: "note", props: {
      ":speaker": { type: "string", default: "authors.0" },
      open: { type: "boolean", default: false },
      limit: { type: "number", default: 2 },
    } }
    node.attrs.props = writeComponentProp(consoleComponentDefaults(note), "tone", "info")
    const markdown = await codec.toMarkdown(doc)
    expect(markdown).toBe('::note{:speaker="authors.0" :open="false" :limit="2" tone="info"}\n## **Walk** home\n::\n')
    expect(await codec.verify(markdown)).toMatchObject({ writable: true })
    const saved = (await codec.fromMarkdown(markdown)).content?.[0]?.attrs?.props ?? {}
    expect(readComponentProp(saved, ":speaker", "string")).toBe("authors.0")
    expect(writeComponentProp(saved, ":speaker", "authors.1")).toMatchObject({ ":speaker": "authors.1" })
  })

  it("reads and edits typed component props without leaving stale bindings", async () => {
    const codec = createContentEditorCodec()
    const doc = await codec.fromMarkdown('::card{:count="3" :enabled="true"}\nHello\n::\n')
    const component = doc.content?.[0]
    expect(component?.attrs?.name).toBe("card")
    const props = component?.attrs?.props ?? {}
    expect(readComponentProp(props, "count", "number")).toBe(3)
    expect(readComponentProp(props, "enabled", "boolean")).toBe(true)
    const changed = writeComponentProp(props, "enabled", false)
    expect(changed).not.toHaveProperty("enabled")
    if (!component?.attrs) throw new Error("The component has no props")
    component.attrs.props = changed
    const markdown = await codec.toMarkdown(doc)
    const saved = (await codec.fromMarkdown(markdown)).content?.[0]?.attrs?.props ?? {}
    expect(resolveAttributes(saved, { data: {}, frontmatter: {}, meta: {}, props: {} }, { parseJson: true })).toMatchObject({ enabled: false, count: 3 })
    expect(readComponentProp(saved, "enabled", "boolean")).toBe(false)
    expect(readComponentProp(saved, "count", "number")).toBe(3)
  })

  it("keeps image and file props as plain strings, even when they look like JSON", async () => {
    const codec = createContentEditorCodec()
    const doc = await codec.fromMarkdown('::day{art="2026" guide="guides/a.pdf"}\nDay out.\n::\n')
    const component = doc.content?.[0]
    const props = component?.attrs?.props ?? {}
    expect(readComponentProp(props, "art", "image")).toBe("2026")
    expect(readComponentProp(props, "guide", "file")).toBe("guides/a.pdf")
    if (!component?.attrs) throw new Error("The component has no props")
    component.attrs.props = writeComponentProp(props, "art", "/media/art/hero.webp")
    expect(await codec.toMarkdown(doc)).toBe('::day{art="/media/art/hero.webp" guide="guides/a.pdf"}\nDay out.\n::\n')
  })

  it("splits the stored file into frontmatter and body", () => {
    expect(splitConsoleFrontmatter("---\ntitle: Hi\n---\n\nBody\n")).toEqual({ body: "\nBody\n", frontmatter: "---\ntitle: Hi\n---\n" })
    expect(splitConsoleFrontmatter("---\n---\nBody")).toEqual({ body: "Body", frontmatter: "---\n---\n" })
    expect(splitConsoleFrontmatter("Body only")).toEqual({ body: "Body only", frontmatter: "" })
    expect(consoleHeadingSlug("Getting started, fast!")).toBe("getting-started-fast")
  })

  it("keeps undeclared components editable with Comark UI's shared codec", async () => {
    const codec = createContentEditorCodec()
    const body = "Intro.\n\n::note\nHello\n::\n\n* one\n* two\n\n_em_\n"
    expect(await codec.verify(body)).toMatchObject({ writable: true })
    const written = await codec.toMarkdown(await codec.fromMarkdown(body))
    expect(written).toContain("::note")
    expect(written).toContain("Hello")
  })
})
