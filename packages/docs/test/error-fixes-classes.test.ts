import { expect, it } from "vitest"

import { checkDocsLinks } from "../src/check-links.ts"
import { createDocsManifest } from "../src/manifest.ts"
import { tempDirSync } from "./support/temp.ts"

it("stops on a broken link with DOCS_LINKS_BROKEN, its problems, and a fix", () => {
  const dir = tempDirSync("vitehub-docs-links-", {
    "docs/index.html": "<html><body><h1>Docs</h1><a href=\"/docs/missing\">Missing</a></body></html>",
  })
  expect(() => checkDocsLinks({ dir, siteUrl: "https://docs.test" })).toThrow(expect.objectContaining({
    code: "DOCS_LINKS_BROKEN",
    fix: expect.stringContaining("excludeLinks"),
    problems: [expect.stringContaining("/docs/missing")],
  }))
})

it("rejects invalid frontmatter with DOCS_CONTENT_INVALID and a fix that names the schemas", async () => {
  const dir = tempDirSync("vitehub-docs-content-", {
    "guide/install.md": "---\nlayout: wide\n---\n# Install\n",
  })
  await expect(createDocsManifest({ dir, base: "/docs" })).rejects.toMatchObject({
    code: "DOCS_CONTENT_INVALID",
    fix: expect.stringContaining("docsPageSchema"),
    message: expect.stringContaining("Invalid docs frontmatter in"),
  })
})
