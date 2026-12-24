import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, expect, it } from "vitest"

import { hubFlags } from "../src/vite.ts"

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true })
})

it("adds the Flags tables for server/flags.ts in the server folders of the Database context", async () => {
  const root = mkdtempSync(join(tmpdir(), "vitehub-flags-"))
  roots.push(root)
  mkdirSync(join(root, "app/server"), { recursive: true })
  writeFileSync(join(root, "app/server/flags.ts"), "export default {}\n")
  const tables = await hubFlags({ database: true }).vitehub.databases({ projectRoot: root, serverDirs: ["app/server"] })
  expect(tables).toEqual([expect.objectContaining({ name: "flags", dialect: "sqlite" })])
})
