import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { onTestFinished } from "vitest"

export async function tempRoot(prefix: string, directory = tmpdir()): Promise<string> {
  const root = await mkdtemp(join(directory, prefix))
  onTestFinished(async () => {
    await rm(root, { force: true, recursive: true })
  })
  return root
}

export async function realtimeProject(definition = "document"): Promise<string> {
  const root = await tempRoot("vitehub-realtime-vite-")
  await mkdir(join(root, "server/realtime"), { recursive: true })
  await writeFile(join(root, "server/realtime", `${definition}.ts`), "export default {}\n")
  return root
}
