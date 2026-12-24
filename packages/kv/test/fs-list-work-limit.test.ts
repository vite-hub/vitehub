import { mkdir, symlink, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { expect, it } from "vitest"

import { openFsLiteDriver, tempDir } from "./fixtures/setup.ts"

it("counts skipped symlinks toward the filesystem listing work limit", async () => {
  const root = await tempDir("vitehub-kv-list-work-")
  const base = join(root, "store")
  await mkdir(base)
  await writeFile(join(root, "outside"), "not a stored key")
  const driver = await openFsLiteDriver(base)
  await symlink(join(root, "outside"), join(base, "file-link"))
  await symlink(root, join(base, "directory-link"))
  await symlink(join(root, "missing"), join(base, "broken-link"))

  let cursor: string | undefined
  for (let scanned = 0; scanned < 3; scanned++) {
    const page = await driver.listKeys({ cursor, limit: 1 })
    expect(page).toEqual({ keys: [], cursor: expect.any(String) })
    cursor = page.cursor
  }
  await expect(driver.listKeys({ cursor, limit: 1 })).resolves.toEqual({ keys: [] })
})
