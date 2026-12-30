import { expect, it, vi } from "vitest"
import { createMarkdownCache, createScopedMarkdownCache } from "../src/markdown-cache.ts"

it("rejects concurrent circular reads across collections and releases both entries", async () => {
  const a = createMarkdownCache()
  const b = createMarkdownCache()
  const unused = vi.fn(async () => [])
  const results = await Promise.allSettled([
    a("a", "a.md", () => b("b", "b.md", unused)),
    b("b", "b.md", () => a("a", "a.md", unused)),
  ])
  for (const result of results) expect(result).toMatchObject({ status: "rejected", reason: { code: "CONTENT_PARSER_CYCLE" } })
  expect(unused).not.toHaveBeenCalled()
  await Promise.all([a("a", "a.md", unused), a("a", "a.md", unused), b("b", "b.md", unused)])
  expect(unused).toHaveBeenCalledTimes(2)
})

it("isolates Source preview reads and still rejects nested cycles", async () => {
  const read = createScopedMarkdownCache()
  const preview = vi.fn(async () => [])
  const published = vi.fn(async () => [])
  await Promise.all([read("a", "a.md", preview), read("a", "a.md", published)])
  expect(preview).toHaveBeenCalledOnce()
  expect(published).toHaveBeenCalledOnce()
  await expect(read("a", "a.md", () => read("a", "a.md", published))).rejects.toMatchObject({ code: "CONTENT_PARSER_CYCLE" })
})
