import { expect, it } from "vite-plus/test"

import { titleCase } from "../src/title-case.ts"

it("splits the words of a collection name", () => {
  expect(["blog-posts", "customerLogos", "aiToolkit", "site_settings", "docs/guides", "Posts"].map(titleCase))
    .toEqual(["Blog Posts", "Customer Logos", "Ai Toolkit", "Site Settings", "Docs Guides", "Posts"])
})
