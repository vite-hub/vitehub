import { describe, expect, it } from "vitest"

import { createDocsSearch } from "../src/navigation.ts"

import type { DocsSearchSection } from "../src/types.ts"

const guide: DocsSearchSection = { id: "/docs/schedule/cron-guide", title: "Run a schedule with cron on any host", titles: ["Schedule"], level: 1, content: "" }
const errorCode: DocsSearchSection = { id: "/docs/errors/schedule-os-cron", title: "SCHEDULE_OS_CRON", titles: ["Errors"], level: 1, content: "" }
const skipped: DocsSearchSection = { ...errorCode, indexed: false }

describe("docs search ranks pages that search engines skip", () => {
  it("puts a skipped page after a guide that matches as well, wherever it sits in the index", () => {
    for (const records of [[skipped, guide], [guide, skipped]]) {
      const ids = createDocsSearch(records)("schedule cron", 5).map(record => record.id)
      expect(ids).toEqual([guide.id, skipped.id])
    }
  })

  it("keeps the short title first when both pages are indexed", () => {
    const ids = createDocsSearch([guide, errorCode])("schedule cron", 5).map(record => record.id)
    expect(ids[0]).toBe(errorCode.id)
  })
})
