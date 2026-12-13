import { join, resolve } from "node:path"

import fc from "fast-check"
import { expect, it } from "vitest"

import { isPathInside } from "../src/paths.ts"
import { hostilePath, propertyRuns } from "../test-utils/property.ts"

const root = resolve("project/app")

it("distinguishes a parent segment from a child name that starts with two dots (#6827)", () => {
  fc.assert(fc.property(hostilePath, (suffix) => {
    const name = `..notes${suffix.replaceAll(/[\\/]/g, "_")}`
    expect(isPathInside(root, join(root, name))).toBe(true)
    expect(isPathInside(root, join(root, "..", name))).toBe(false)
  }), propertyRuns())
})

it.each([
  [root, true],
  [join(root, "notes", "..", "drafts"), true],
  [join(root, "...", "..draft.md"), true],
  [join(root, ".."), false],
  [`${root}-other`, false],
])("checks %s against the project root", (path, expected) => {
  expect(isPathInside(root, path)).toBe(expected)
})

it.runIf(process.platform === "win32")("rejects a path on another drive", () => {
  expect(isPathInside("C:\\project", "D:\\project")).toBe(false)
})
