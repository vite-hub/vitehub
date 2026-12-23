import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { onTestFinished } from "vitest"
import type { WorkspaceStore } from "../../src/core/types.ts"
import { createMemoryWorkspaceStore } from "../../src/storage/memory.ts"

export async function tempDir(prefix: string) {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  return dir
}

export function failMeta(store: WorkspaceStore, shouldFail: (key: string) => boolean | Promise<boolean>, message = "metadata unavailable") {
  const setMeta = store.setMeta!.bind(store)
  store.setMeta = async (key, value) => {
    if (await shouldFail(key)) throw new Error(message)
    await setMeta(key, value)
  }
  return setMeta
}

export function createMemoryStore({ dropMetadata = false, volatile = false } = {}) {
  const store: WorkspaceStore = createMemoryWorkspaceStore()
  if (dropMetadata) {
    const write = store.writeFile.bind(store)
    store.writeFile = (path, file) => write(path, { ...file, metadata: undefined })
  }
  if (volatile) {
    store.getMeta = undefined
    store.setMeta = undefined
  }
  return store
}
