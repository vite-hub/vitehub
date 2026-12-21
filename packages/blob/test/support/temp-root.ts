import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { onTestFinished } from "vitest"

export async function tempRoot(prefix: string, parent = tmpdir()) {
  const dir = await mkdtemp(join(parent, prefix))
  onTestFinished(() => rm(dir, { force: true, recursive: true }))
  return dir
}
