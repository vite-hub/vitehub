// @vitest-environment happy-dom
import type { Window } from "happy-dom"
import { createApp, defineComponent, h } from "vue"
import { afterEach, expect, it, vi } from "vitest"

import ConsoleDocumentFields from "../src/console/runtime/components/console-document-fields.vue"

let cleanup: (() => void) | undefined
afterEach(() => { cleanup?.() })

function mount(collection: Record<string, unknown>) {
  const { document } = globalThis as unknown as Pick<Window, "document">
  const host = document.createElement("div")
  document.body.append(host)
  const app = createApp(defineComponent({ render: () => h(ConsoleDocumentFields, { collection } as never) }))
  app.mount(host as never)
  cleanup = () => { app.unmount(); host.remove() }
  return { document, host }
}

async function open(collection: Record<string, unknown>) {
  const { document, host } = mount(collection)
  host.querySelector("button")!.dispatchEvent(new (globalThis as unknown as Pick<Window, "MouseEvent">).MouseEvent("click", { bubbles: true }))
  await vi.waitFor(() => expect(document.body.querySelector("[data-slot=popover-content], .console-popover")).not.toBeNull())
  return document.body.querySelector("[data-slot=popover-content], .console-popover")!
}

const words = (element: { innerHTML: string }) => element.innerHTML.replace(/<!--.*?-->/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()

const schema = {
  type: "object",
  properties: {
    title: { type: "string" },
    publishedAt: { type: "string", format: "date" },
    tags: { type: "array", items: { type: "string" } },
    cover: { type: "object", properties: { src: { type: "string" }, alt: { type: "string" } } },
    draft: { type: "boolean" },
  },
  required: ["title"],
}

it("lists the fields of a collection with type and optional, and its title field, path and format", async () => {
  const host = await open({ format: "markdown", label: "Posts", path: "posts/**/*.md", schema, titleField: "title" })
  const rows = [...host.querySelectorAll("li")].map(words)
  expect(rows).toEqual([
    "Title title Text",
    "Published at publishedAt Date, optional",
    "Tags tags Tags, optional",
    "Cover cover Image, optional",
    "Draft draft Yes or no, optional",
  ])
  const text = words(host)
  expect(text).toContain("Title field title")
  expect(text).toContain("Path posts/**/*.md")
  expect(text).toContain("Format markdown")
  expect(text).toContain("Defined in code. Change the fields of this collection to change this form.")
})

it("shows the default sort of a collection", async () => {
  const host = await open({ format: "markdown", label: "Posts", path: "posts/**/*.md", schema, sort: { field: "publishedAt", direction: "desc" }, titleField: "title" })
  expect(words(host)).toContain("Sorted by publishedAt desc")
})

it("names the id as the title when the collection has no title field, and the format of a data file", async () => {
  const host = await open({ format: "json", label: "Settings", path: "settings.json", schema: { type: "object", properties: {} } })
  const text = words(host)
  expect(text).toContain("This collection has no fields.")
  expect(text).toContain("None, the id names a document")
  expect(text).toContain("Format json")
})
