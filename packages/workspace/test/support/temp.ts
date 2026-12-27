import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"

import { onTestFinished } from "vitest"

export const homeTempBase = join(homedir(), ".cache/fleet/tmp")

export async function tempDir(prefix: string, base = tmpdir()) {
  await mkdir(base, { recursive: true })
  const root = await mkdtemp(join(base, prefix))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  return root
}
