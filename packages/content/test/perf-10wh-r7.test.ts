import { describe, expect, it, vi } from "vitest"
import { z } from "zod"

import { openWorkspaceFiles } from "@vite-hub/workspace/internal/files"

import { collectionProbeOf } from "../src/collection-probe.ts"
import { documents, reference } from "../src/collections.ts"
import { createContentCollections } from "../src/collections-runtime.ts"
import { contentMissingReferences, contentUsedIn, documentReferences } from "../src/reference.ts"
import { createContent, createHistoryWorkspace } from "./support/workspace.ts"

describe("10WH r7 content preload and reference fast paths", { timeout: 30_000 }, () => {
  it("treats malformed and invalid published referenced documents as missing with direct ID probes", async () => {
    const workspace = await createHistoryWorkspace({ sessions: true })
    const files = openWorkspaceFiles(workspace as never, { mode: "write" })
    await files.history.commit({
      ref: "published",
      ifHead: null,
      changes: {
        put: {
          "authors/ada.json": JSON.stringify({ name: "Ada" }),
          "authors/malformed.json": "{not valid json",
          "authors/invalid.json": JSON.stringify({ name: "" }),
          "posts/one.md": "---\ntitle: One\nauthor: ada\n---\nBody\n",
          "posts/bad-malformed.md": "---\ntitle: Bad Malformed\nauthor: malformed\n---\nBody\n",
          "posts/bad-invalid.md": "---\ntitle: Bad Invalid\nauthor: invalid\n---\nBody\n",
        },
      },
    })
    await files.history.commit({
      ref: "draft",
      ifHead: null,
      changes: {
        put: {
          "authors/malformed.json": "{not valid json",
          "authors/invalid.json": JSON.stringify({ name: "" }),
          "posts/bad-malformed.md": "---\ntitle: Bad Malformed\nauthor: malformed\n---\nBody\n",
          "posts/bad-invalid.md": "---\ntitle: Bad Invalid\nauthor: invalid\n---\nBody\n",
        },
      },
    })

    const content = createContent({
      workspace,
      collections: {
        authors: documents({ path: "authors/*.json", fields: { name: z.string().min(1) } }),
        posts: documents({ path: "posts/*.md", fields: { author: reference("authors"), title: z.string().min(1) } }),
      },
    })
    const authors = content.collection("authors")
    const posts = content.collection("posts")
    const listSpy = vi.spyOn(authors, "list")
    const existsSpy = vi.spyOn(collectionProbeOf(authors)!, "exists")

    const all = [authors, posts]
    const pubMalformedPost = (await posts.get("bad-malformed", { ref: "published" }))!
    const pubInvalidPost = (await posts.get("bad-invalid", { ref: "published" }))!
    const draftMalformedPost = (await posts.get("bad-malformed", { ref: "draft" }))!
    const draftInvalidPost = (await posts.get("bad-invalid", { ref: "draft" }))!

    expect(await documentReferences(all, posts, pubMalformedPost, "published")).toEqual([
      { collection: "authors", field: "author", id: "malformed", missing: true },
    ])
    expect(await documentReferences(all, posts, pubInvalidPost, "published")).toEqual([
      { collection: "authors", field: "author", id: "invalid", missing: true },
    ])
    expect(await documentReferences(all, posts, draftMalformedPost, "draft")).toEqual([
      { collection: "authors", field: "author", id: "malformed", missing: true },
    ])
    expect(await documentReferences(all, posts, draftInvalidPost, "draft")).toEqual([
      { collection: "authors", field: "author", id: "invalid", missing: false },
    ])
    expect(listSpy).not.toHaveBeenCalled()
    expect(existsSpy.mock.calls).toEqual([
      ["malformed", { ref: "published" }],
      ["invalid", { ref: "published" }],
      ["malformed", { ref: "draft" }],
      ["invalid", { ref: "draft" }],
    ])
  })

  it("preloads once in comarkSource, preloads in seedDraft and withLocales, and skips history walks in usedIn/missingReferences", async () => {
    const workspace = await createHistoryWorkspace({ sessions: true })
    const files = openWorkspaceFiles(workspace as never, { mode: "write" })
    const initial: Record<string, string> = {
      "authors/ada.json": JSON.stringify({ name: "Ada" }),
    }
    for (let i = 0; i < 20; i++) {
      initial[`posts/en/post-${i}.md`] = `---\ntitle: Post ${i}\nslug: post-${i}\nauthor: ada\n---\nBody ${i}\n`
      initial[`posts/es/post-${i}.md`] = `---\ntitle: Publicacion ${i}\nslug: pub-${i}\nauthor: ada\n---\nCuerpo ${i}\n`
      initial[`posts/fr/post-${i}.md`] = `---\ntitle: Article ${i}\nslug: art-${i}\nauthor: ada\n---\nCorps ${i}\n`
    }
    await files.history.commit({ ref: "published", ifHead: null, changes: { put: initial } })

    const runtime = createContentCollections({
      workspace,
      collections: {
        authors: documents({ path: "authors/*.json", fields: { name: z.string().min(1) } }),
        posts: documents({
          fields: { author: reference("authors"), slug: z.string().min(1), title: z.string().min(1) },
          locales: ["en", "es", "fr"],
          path: "posts/{locale}/*.md",
          url: ({ data, locale }) => `/${locale}/${data.slug}`,
        }),
      },
    })
    try {
      const comark = runtime.comarkSource("posts")
      const keys = await comark.keys()
      expect(keys).toHaveLength(60)
      const items = await Promise.all(keys.map(key => comark.getItem(key)))
      expect(items).toHaveLength(60)

      const posts = runtime.collection("posts")
      const doc = await posts.get("post-0", { ref: "published" })
      expect(doc?.alternates).toEqual([
        { locale: "en", url: "/en/post-0" },
        { locale: "es", url: "/es/pub-0" },
        { locale: "fr", url: "/fr/art-0" },
      ])

      await posts.save("seeded-check", { data: { author: "ada", slug: "seeded", title: "Seeded" } })
      expect((await posts.get("post-1", { ref: "draft" }))?.data.title).toBe("Post 1")

      const all = [...runtime.collections.values()]
      const used = await contentUsedIn(all, "authors", "ada", "published")
      expect(used).toHaveLength(60)
      expect(await contentMissingReferences(all, "published")).toEqual([])
    }
    finally {
      runtime.dispose()
    }
  })
})
