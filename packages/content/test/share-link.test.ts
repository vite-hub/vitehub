import { expect, it } from "vitest"

import { contentDraftShareUrl } from "../src/client.ts"

it("shares the page of a document with the Content tool link, with no token", () => {
  expect(contentDraftShareUrl("https://site.test/blog/hello?lang=en&vitehub-content-published=#top")).toBe("https://site.test/blog/hello?lang=en&vitehub=content#top")
  expect(contentDraftShareUrl("https://site.test/blog/hello?vitehub-content-preview=")).toBe("https://site.test/blog/hello?vitehub=content")
  expect(contentDraftShareUrl("/blog/hello", "https://site.test")).toBe("https://site.test/blog/hello?vitehub=content")
  expect(contentDraftShareUrl("/blog/hello")).toBeUndefined()
  expect(contentDraftShareUrl("javascript:alert(1)")).toBeUndefined()
})
