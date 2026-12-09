import { readFile } from "node:fs/promises"

import { describe, expect, it } from "vitest"

import { verifyBuiltPackageExports } from "../../internal/test-utils/built-package-exports.js"

describe("@vite-hub/runtime package contract", () => {
  it("loads documented exports from built package targets", async () => {
    await verifyBuiltPackageExports(new URL("../", import.meta.url), "@vite-hub/runtime", [".", "./body", "./capabilities", "./defer", "./duration", "./execution", "./fetch", "./grammar", "./operations", "./internal/drain", "./internal/h3", "./internal/node"])
  })

  it("gives Node.js the publicFetch build that checks DNS answers, and web hosts the other one", async () => {
    const { exports } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")) as { exports: Record<string, Record<string, string>> }
    const fetchExport = exports["./fetch"]!
    expect(Object.keys(fetchExport).indexOf("node")).toBeLessThan(Object.keys(fetchExport).indexOf("default"))
    expect(fetchExport).not.toHaveProperty("import")
    expect(fetchExport).toMatchObject({ node: "./dist/fetch.node.js", workerd: "./dist/fetch.js", "edge-light": "./dist/fetch.js", default: "./dist/fetch.js" })
    expect(exports).not.toHaveProperty("./fetch.node")
  })
})
