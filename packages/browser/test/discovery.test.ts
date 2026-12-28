import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it, onTestFinished } from "vitest"

import { discoverBrowserDefinitions } from "../src/discovery.ts"

describe("suffix files of a framework", () => {
  it("leaves a route file that ends in .browser.ts to its framework", async () => {
    const rootDir = await mkdtemp(join(tmpdir(), "vitehub-browser-route-file-"))
    onTestFinished(() => rm(rootDir, { force: true, recursive: true }))
    await mkdir(join(rootDir, "app", "routes"), { recursive: true })
    await mkdir(join(rootDir, "src"), { recursive: true })
    await writeFile(join(rootDir, "app", "routes", "pages.browser.ts"), "export async function action() {\n  return Response.json({ ok: true })\n}\n")
    await writeFile(join(rootDir, "src", "capture.browser.ts"), "export default {}\n")

    expect(discoverBrowserDefinitions({ rootDir }).map(definition => definition.name)).toEqual(["capture"])
  })
})
