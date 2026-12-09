import { describe, expect, it, vi } from "vitest"
import { runRuleFixture } from "vite-doctor/testkit"

import { noRemovedApis } from "../../src/doctor/rules/integrations.ts"
import { codes, doctorTestTimeout, lines } from "../doctor-helpers.ts"

vi.setConfig({ testTimeout: doctorTestTimeout })

describe("vitehub/no-removed-apis: blob", () => {
  it("reports the renamed Blob error codes", async () => {
    expect(await codes(noRemovedApis, {
      "server/api/files.ts": lines(
        "import { blob } from \"vite-hub/blob\"",
        "export const read = async () => {",
        "  const [error] = await blob.get(\"a.txt\")",
        "  if (error?.code === \"BLOB_R0027\" || error?.code === \"BLOB_R0034\") return null",
        "  return error?.code === \"BLOB_STORE_NOT_FOUND\"",
        "}",
      ),
    })).toEqual(Array(2).fill("VHUB0033"))
  })

  it("reports the renamed Blob object fields, list field and put option", async () => {
    const files = {
      "server/api/files.ts": lines(
        "import { blob } from \"vite-hub/blob\"",
        "export const read = async () => {",
        "  const [error, object] = await blob.head(\"a.txt\")",
        "  const [listError, page] = await blob.list()",
        "  await blob.put(\"a.txt\", \"a\", { customMetadata: { a: \"b\" } })",
        "  return [object?.httpEtag, object?.customMetadata, page?.blobs]",
        "}",
      ),
      "server/api/current.ts": lines(
        "import { blob } from \"vite-hub/blob\"",
        "export const read = async () => {",
        "  const [error, object] = await blob.head(\"a.txt\")",
        "  const [listError, page] = await blob.list()",
        "  await blob.put(\"a.txt\", \"a\", { metadata: { a: \"b\" } })",
        "  return [object?.etag, object?.metadata, page?.items]",
        "}",
      ),
    }
    expect(await codes(noRemovedApis, files)).toEqual(Array(4).fill("VHUB0033"))
    const text = JSON.stringify((await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })).diagnostics)
    expect(text).toContain("Read `etag` instead of `httpEtag`")
    expect(text).toContain("Read `metadata` instead of `customMetadata`")
    expect(text).toContain("Read `items` instead of `blobs`")
    expect(text).toContain("Rename `customMetadata` to `metadata`")
  })

  it("reports downloadTimeoutMs and a number download timeout", async () => {
    const files = {
      "vite.config.ts": lines(
        "import { hubBlob } from \"vite-hub/blob/vite\"",
        "export const old = hubBlob({ driver: \"vercel\", downloadTimeoutMs: 5000 })",
        "export const number = hubBlob({ driver: \"vercel\", downloadTimeout: 5000 })",
      ),
    }
    const text = JSON.stringify((await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })).diagnostics)
    expect(text).toContain("Rename `downloadTimeoutMs` to `downloadTimeout`")
    expect(text).toContain("`hubBlob()` no longer takes the number 5000")
  })

  it("reports a nested store downloadTimeoutMs and a number download timeout", async () => {
    const files = {
      "vite.config.ts": lines(
        "import { hubBlob } from \"vite-hub/blob/vite\"",
        "export const old = hubBlob({ stores: { default: { driver: \"fs\" }, reports: { driver: \"vercel\", downloadTimeoutMs: 5000 } } })",
        "export const number = hubBlob({ stores: { reports: { driver: \"vercel\", downloadTimeout: 5000 } } })",
        "export const current = hubBlob({ stores: { reports: { driver: \"vercel\", downloadTimeout: \"5s\" } } })",
      ),
    }
    const text = JSON.stringify((await runRuleFixture({ rule: noRemovedApis, framework: "vite", files })).diagnostics)
    expect(text).toContain("Rename `stores.*.downloadTimeoutMs` to `stores.*.downloadTimeout`")
    expect(text).toContain("`hubBlob()` no longer takes the number 5000")
    expect((await codes(noRemovedApis, files))).toEqual(Array(2).fill("VHUB0033"))
  })
})
