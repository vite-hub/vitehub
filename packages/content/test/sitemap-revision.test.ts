import { describe, expect, it } from "vitest"

import { contentRoutedPages } from "../src/sitemap.ts"

import type { AnyContentCollection, ContentListOptions } from "../src/collections-types.ts"

describe("contentRoutedPages", () => {
  it("reads every page of a collection from the revision of its first page when a publish lands between pages (#6394)", async () => {
    let head = "r1"
    const calls: ContentListOptions[] = []
    const collection = {
      name: "docs",
      routable: true,
      format: "markdown",
      async list(options: ContentListOptions) {
        calls.push(options)
        const revision = options.revision ?? head
        if (options.cursor && revision !== "r1") throw Object.assign(new Error("Collection cursor is stale."), { reason: "stale" })
        const id = options.cursor ? "b" : "a"
        if (!options.cursor) head = "r2"
        return { items: [{ id, url: `/docs/${id}`, data: {} }], nextCursor: options.cursor ? null : "page-2", total: 2, revision }
      },
    } as unknown as AnyContentCollection

    const pages = await contentRoutedPages([collection], "https://example.com")
    expect(pages.map(page => page.loc)).toEqual(["https://example.com/docs/a", "https://example.com/docs/b"])
    expect(calls).toEqual([{ ref: "published", limit: 1_000 }, { revision: "r1", limit: 1_000, cursor: "page-2" }])
  })
})
