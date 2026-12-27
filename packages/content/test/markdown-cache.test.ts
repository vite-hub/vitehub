import { expect, it, vi } from "vitest"
import { createMarkdownCache } from "../src/markdown-cache.ts"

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
