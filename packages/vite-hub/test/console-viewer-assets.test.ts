import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it } from "vitest"

import { buildConsoleViewer, isConsoleViewerDependency } from "../src/console/component-build.ts"

it("refreshes inline URL assets and recovers from oversized viewer output", async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), "console-assets-"))
  onTestFinished(() => rm(root, { force: true, recursive: true }))
  const entry = join(root, "viewer.js")
  const logo = join(root, "logo.svg")
  const build = () => buildConsoleViewer(root, "orders", entry)
  await writeFile(entry, 'export default new URL("./logo.svg", import.meta.url)')
  await writeFile(logo, "<svg>firstLogo</svg>")
  expect((await build()).code).toContain("firstLogo")
  expect(isConsoleViewerDependency(root, logo)).toBe(true)
  await writeFile(logo, "<svg>updatedLogo</svg>")
  expect((await build()).code).toContain("updatedLogo")
  await writeFile(entry, 'export { default } from "./helper.js"')
  const helper = join(root, "helper.js")
  await writeFile(helper, 'export default "' + "x".repeat(2_000_000) + '"')
  await expect(build()).rejects.toThrow()
  expect(isConsoleViewerDependency(root, helper)).toBe(true)
})
