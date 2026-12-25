import { join } from "node:path"

import { expect, it } from "vitest"

import { discoverOperationModules } from "../src/operations-vite.ts"
import { tempProject } from "./support/temp.ts"

it("finds each module in server/operations and its section folders of every server directory", async () => {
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
  const root = await tempProject("vitehub-operation-modules-", Object.fromEntries(files.map(file => [file, "export default []\n"])))

  expect(discoverOperationModules([join(root, "server"), join(root, "layer/server"), join(root, "empty/server")])).toEqual([
    { export: "default", module: join(root, "server/operations/billing.mjs"), path: "billing" },
    { export: "default", module: join(root, "server/operations/reports.ts"), path: "reports" },
    { export: "default", module: join(root, "server/operations/reports/list.ts"), path: "reports/list" },
    { export: "default", module: join(root, "layer/server/operations/audit.ts"), path: "audit" },
  ])
})
