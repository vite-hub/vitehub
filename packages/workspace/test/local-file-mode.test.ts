import { chmod, mkdtemp, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { createLocalWorkspaceStore } from "../src/storage/local.ts"

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

async function createScript() {
  const root = await mkdtemp(join(tmpdir(), "vitehub-file-mode-"))
  roots.push(root)
  await writeFile(join(root, "run.sh"), "#!/bin/sh\necho old\n")
  await chmod(join(root, "run.sh"), 0o755)
  return { root, store: createLocalWorkspaceStore(root) }
}

const mode = async (path: string) => (await stat(path)).mode & 0o777

describe.skipIf(process.platform === "win32")("Local Store file mode", () => {
  it("keeps the mode of a file that writeFile replaces", async () => {
    const { root, store } = await createScript()

    await store.writeFile("run.sh", { path: "run.sh", content: "#!/bin/sh\necho new\n" })

    expect(await mode(join(root, "run.sh"))).toBe(0o755)
  })

  it("keeps the mode of a file that writeFileStream replaces", async () => {
    const { root, store } = await createScript()

    await store.writeFileStream!("run.sh", { path: "run.sh", content: new Blob(["#!/bin/sh\necho new\n"]).stream() })

    expect(await mode(join(root, "run.sh"))).toBe(0o755)
  })

  it("keeps the mode of a file that writeFileConditional replaces", async () => {
    const { root, store } = await createScript()
    const current = await store.stat("run.sh")

    await store.writeFileConditional!("run.sh", { path: "run.sh", content: "#!/bin/sh\necho new\n" }, current!.digest!)

    expect(await mode(join(root, "run.sh"))).toBe(0o755)
  })
})
