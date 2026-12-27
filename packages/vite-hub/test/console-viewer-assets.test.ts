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

it("tracks quoted image-set assets outside the viewer directory", async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), "console-image-set-"))
  onTestFinished(() => rm(root, { force: true, recursive: true }))
  const entry = join(root, "viewer.js")
  const logo = join(root, "logo.svg")
  const build = () => buildConsoleViewer(root, "orders", entry)
  await writeFile(entry, 'import "./style.css"; export default {}')
  await writeFile(join(root, "style.css"), '.logo { background-image: image-set("./logo.svg" 1x, "./large.svg" 2x) }')
  await writeFile(logo, "<svg>firstLogo</svg>")
  await writeFile(join(root, "large.svg"), "<svg>largeLogo</svg>")
  expect((await build()).css).toContain("firstLogo")
  expect(isConsoleViewerDependency(root, logo)).toBe(true)
  expect(isConsoleViewerDependency(root, join(root, "large.svg"))).toBe(true)
  await writeFile(logo, "<svg>updatedLogo</svg>")
  expect((await build()).css).toContain("updatedLogo")
})
