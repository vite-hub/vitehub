import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { afterEach, expect, it } from "vitest"

import { discoverOperationModules } from "../src/operations-vite.ts"

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

it("finds each module in server/operations and its section folders of every server directory", async () => {
  const root = await mkdtemp(join(tmpdir(), "vitehub-operation-modules-"))
  roots.push(root)
  const files = [
    "server/operations/reports.ts",
    "server/operations/billing.mjs",
    "server/operations/reports/list.ts",
    "server/operations/lib/store.ts",
    "server/operations/lib/deep/more.ts",
    "server/operations/reports.test.ts",
    "server/operations/types.d.ts",
    "server/operations/.draft.ts",
    "layer/server/operations/audit.ts",
  ]
  for (const file of files) {
    await mkdir(dirname(join(root, file)), { recursive: true })
    await writeFile(join(root, file), "export default []\n")
  }

  expect(discoverOperationModules([join(root, "server"), join(root, "layer/server"), join(root, "empty/server")])).toEqual([
    { export: "default", module: join(root, "server/operations/billing.mjs"), path: "billing" },
    { export: "default", module: join(root, "server/operations/reports.ts"), path: "reports" },
    { export: "default", module: join(root, "server/operations/reports/list.ts"), path: "reports/list" },
    { export: "default", module: join(root, "layer/server/operations/audit.ts"), path: "audit" },
  ])
})
