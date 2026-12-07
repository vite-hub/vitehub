import { parseAst } from "vite"
import { expect, it } from "vitest"
import { z } from "zod"

import { defineContent } from "@vite-hub/content"
import { documents } from "@vite-hub/content/collections"
import { contentErrorDiagnostics } from "../../content/src/error-diagnostics.ts"

import { readCmsStoreUsage, resolveCmsStorePlan } from "../src/build.ts"
import { cmsErrorDiagnostics } from "../src/error-diagnostics.ts"

import type { CmsDatabaseChoices } from "../src/build.ts"

const fixedCodes = ["CONTENT_B0001", "CONTENT_B0002"] as const
const file = "/app/server/content.ts"

const databases: CmsDatabaseChoices = {
  names: ["default", "audit"],
  resolveDefault: () => ({ name: "default", reason: "default", status: "resolved" }),
}

it("gives each Content build code of the default store a fix and its own docs page", () => {
  for (const code of fixedCodes) {
    const error = cmsErrorDiagnostics[code]({ message: "m" })
    expect(error.fix, code).toMatch(/\S/)
    expect(error.docs, code).toBe(`https://vitehub.dev/docs/content/diagnostics/${code.toLowerCase()}`)
  }
})

it("names store when the build cannot read the store options", () => {
  const source = "import { defineContent } from 'vite-hub/content'\nexport default defineContent({ collections: {}, store: { speed: 'x' } })\n"

  expect(() => readCmsStoreUsage(source, file, "/app", parseAst)).toThrow(expect.objectContaining({
    code: "CONTENT_B0001",
    fix: expect.stringContaining("`store: { repo: \"owner/name\" }`"),
  }))
})

it("names the store option when the default store asks for a Database that does not exist", () => {
  expect(() => resolveCmsStorePlan({ file, options: { database: "history" } }, databases, "/app")).toThrow(expect.objectContaining({
    code: "CONTENT_B0002",
    fix: expect.stringContaining("`store` option"),
  }))
})

it("puts the fix of CONTENT_STORE_OPTION_INVALID on the error of a store option that is not valid", () => {
  const collections = { posts: documents({ path: "posts/*.md", fields: { title: z.string() } }) }
  expect(() => defineContent({ store: { workspace: "Bad name!" }, collections })).toThrow(expect.objectContaining({
    code: "CONTENT_STORE_OPTION_INVALID",
    fix: contentErrorDiagnostics.CONTENT_STORE_OPTION_INVALID({ problem: "p" }).fix,
  }))
})

it("puts the fix of CONTENT_EXTENDS_REMOVED on the error of the removed extends option", () => {
  const collections = { posts: documents({ path: "posts/*.md", fields: { title: z.string() } }) }
  // @ts-expect-error -- extends was removed.
  expect(() => defineContent({ extends: {}, collections })).toThrow(expect.objectContaining({
    code: "CONTENT_EXTENDS_REMOVED",
    fix: expect.stringContaining("cmsContentAuthorize"),
  }))
})
