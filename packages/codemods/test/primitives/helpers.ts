import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import { afterAll } from "vitest"

export function scratchApps(name: string): (files: Record<string, string>) => Promise<string> {
  const scratch = fileURLToPath(new URL(`../../.tmp/primitives-test/${name}/`, import.meta.url))
  afterAll(() => rm(scratch, { recursive: true, force: true }))
  return async (files) => {
    await mkdir(scratch, { recursive: true })
    const cwd = await mkdtemp(join(scratch, "app-"))
    for (const [file, code] of Object.entries({ "package.json": JSON.stringify({ dependencies: { "vite-hub": "^0.9.0" } }), ...files })) {
      const path = join(cwd, file)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, code)
    }
    return cwd
  }
}
