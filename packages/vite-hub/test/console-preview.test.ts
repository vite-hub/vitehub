import { describe, expect, it } from "vitest"

import {
  clearConsoleLocalDraft,
  consoleEditorMinWidth,
  consolePreviewAddress,
  consolePreviewField,
  consolePreviewFormAction,
  consolePreviewFormValue,
  consolePreviewMinWidth,
  consolePreviewPublishedUrl,
  consolePreviewUrl,
  consolePreviewWidth,
  consolePublishPreviewUrl,
  consoleShareUrl,
  readConsoleLocalDraft,
  writeConsoleLocalDraft,
} from "../src/console/runtime/client/preview.ts"

function memoryStorage() {
  const values = new Map<string, string>()
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  }
}

describe("console preview", () => {
  it("previews only pages on the Console origin", () => {
    expect(consolePreviewUrl("/blog/hello", "https://site.test")?.href).toBe("https://site.test/blog/hello")
    expect(consolePreviewUrl("https://site.test/blog/hello?x=1", "https://site.test")?.search).toBe("?x=1")
    expect(consolePreviewUrl("https://evil.test/blog/hello", "https://site.test")).toBeUndefined()
    expect(consolePreviewUrl("//evil.test/x", "https://site.test")).toBeUndefined()
    expect(consolePreviewUrl("javascript:alert(1)", "https://site.test")).toBeUndefined()
    expect(consolePreviewUrl(undefined, "https://site.test")).toBeUndefined()
  })

  it("opens the preview link of a publish pull request only when this Console can resolve it", () => {
    const previews = [
      { id: "a", url: "/pr/3/blog/a?vitehub-content-token=t" },
      { id: "b", url: "https://site.test/pr/3/blog/b?vitehub-content-token=t" },
    ]
    expect(consolePublishPreviewUrl(previews, "a", "https://site.test")).toBe("https://site.test/pr/3/blog/a?vitehub-content-token=t")
    expect(consolePublishPreviewUrl(previews, "b", undefined)).toBe("https://site.test/pr/3/blog/b?vitehub-content-token=t")
    // A Console on another origin cannot resolve a path, so it opens the pull request instead.
    expect(consolePublishPreviewUrl(previews, "a", undefined)).toBeUndefined()
    expect(consolePublishPreviewUrl([{ id: "a", url: "javascript:alert(1)" }], "a", undefined)).toBeUndefined()
    expect(consolePublishPreviewUrl(undefined, "a", "https://site.test")).toBeUndefined()
  })

  it("builds the share link of a draft on the app origin, and refuses one that no reader can open", () => {
    expect(consoleShareUrl("/blog/a?vitehub-content-draft=t", "https://site.test")).toBe("https://site.test/blog/a?vitehub-content-draft=t")
    expect(consoleShareUrl("https://site.test/blog/a?vitehub-content-draft=t", undefined)).toBe("https://site.test/blog/a?vitehub-content-draft=t")
    expect(consoleShareUrl("/blog/a?vitehub-content-draft=t", undefined)).toBeUndefined()
    expect(consoleShareUrl("javascript:alert(1)", undefined)).toBeUndefined()
  })

  it("loads the published view with the published parameter, and hides the view parameters from the address", () => {
    const url = new URL("https://site.test/blog/hello?lang=en")
    expect(consolePreviewPublishedUrl(url)).toBe("https://site.test/blog/hello?lang=en&vitehub-content-published=")
    expect(url.search).toBe("?lang=en")
    expect(consolePreviewAddress({ pathname: "/blog/hello", search: "?lang=en&vitehub-content-published=" })).toBe("/blog/hello?lang=en")
    expect(consolePreviewAddress({ pathname: "/blog/hello", search: "?vitehub-content-published" })).toBe("/blog/hello")
    expect(consolePreviewAddress({ pathname: "/blog/hello", search: "?lang=en&vitehub-content-preview=" })).toBe("/blog/hello?lang=en")
    expect(consolePreviewAddress({ pathname: "/blog/hello", search: "" })).toBe("/blog/hello")
  })

  it("posts the token and the document in the form body, never in the URL", () => {
    const url = new URL("https://site.test/blog/hello?lang=en")
    const action = consolePreviewFormAction(url, "vitehub-content-preview")
    expect(action).toBe("https://site.test/blog/hello?lang=en&vitehub-content-preview=")
    expect(action).not.toContain("f1.")
    const value = consolePreviewFormValue("f1.1.scope.sig", { collection: "posts", id: "hello", data: { title: "Local" }, body: "# Hi" })
    expect(JSON.parse(value)).toEqual({ token: "f1.1.scope.sig", document: { collection: "posts", id: "hello", data: { title: "Local" }, body: "# Hi" } })
  })

  it("matches contentField() marks of the edited document only", () => {
    const posts = { name: "posts", kind: "documents" as const }
    expect(consolePreviewField("posts:hello#title", posts, "hello")).toEqual({ field: "title", nested: false })
    expect(consolePreviewField("posts:hello#author.name", posts, "hello")).toEqual({ field: "author", nested: true })
    expect(consolePreviewField("posts:other#title", posts, "hello")).toBeUndefined()
    expect(consolePreviewField("pages:hello#title", posts, "hello")).toBeUndefined()
    expect(consolePreviewField("posts#title", posts, "hello")).toBeUndefined()
    expect(consolePreviewField(null, posts, "hello")).toBeUndefined()
    const settings = { name: "settings", kind: "singleton" as const }
    expect(consolePreviewField("settings#title", settings, "settings")).toEqual({ field: "title", nested: false })
  })

  it("keeps both panes at their minimum widths", () => {
    expect(consolePreviewWidth(10, 1400)).toBe(consolePreviewMinWidth)
    expect(consolePreviewWidth(5000, 1400)).toBe(1400 - consoleEditorMinWidth)
    expect(consolePreviewWidth(600.4, 1400)).toBe(600)
    expect(consolePreviewWidth(600, 500)).toBe(consolePreviewMinWidth)
  })

  it("keeps local-only edits per document in tab storage and reads nothing else as them", () => {
    const storage = memoryStorage()
    const draft = { base: "digest-1", start: { body: "a", data: { title: "A" } }, version: { body: "b", data: { title: "B" } } }
    expect(writeConsoleLocalDraft(storage, "posts", "hello", draft)).toBe(true)
    expect(readConsoleLocalDraft(storage, "posts", "hello")).toEqual(draft)
    expect(readConsoleLocalDraft(storage, "posts", "other")).toBeUndefined()
    storage.setItem("vitehub:console:local:posts/broken", "{not json")
    expect(readConsoleLocalDraft(storage, "posts", "broken")).toBeUndefined()
    storage.setItem("vitehub:console:local:posts/shape", JSON.stringify({ base: 1, start: {}, version: {} }))
    expect(readConsoleLocalDraft(storage, "posts", "shape")).toBeUndefined()
    clearConsoleLocalDraft(storage, "posts", "hello")
    expect(readConsoleLocalDraft(storage, "posts", "hello")).toBeUndefined()
    expect(writeConsoleLocalDraft({ setItem: () => { throw new Error("quota") } }, "posts", "hello", draft)).toBe(false)
  })
})
