import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"

import { expect, it } from "vitest"

const root = resolve(import.meta.dirname, "..")
const besideTestFile = /(?:import\.meta\.dirname|__dirname),\s*"(\.[\w-]+)"/g

it("ignores the temporary folders that tests create next to themselves", () => {
  const files = execFileSync("git", ["ls-files", "--", "test/*.ts", "packages/*/test/*.ts"], { cwd: root, encoding: "utf8" }).trim().split("\n")
  const folders = new Set<string>()
  for (const file of files) {
    for (const match of readFileSync(join(root, file), "utf8").matchAll(besideTestFile)) folders.add(`${dirname(file)}/${match[1]}x/`)
  }
  expect(folders).toContain("packages/vite-hub/test/.nuxt-agent-workspace-x/")
  const ignored = execFileSync("git", ["check-ignore", "--no-index", "--stdin"], { cwd: root, input: [...folders].join("\n"), encoding: "utf8" }).split("\n")
  expect([...folders].filter(folder => !ignored.includes(folder))).toEqual([])
})
