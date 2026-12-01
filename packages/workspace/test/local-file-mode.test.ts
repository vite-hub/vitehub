import { chmod, chown, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import { createLocalWorkspaceStore } from "../src/storage/local.ts"

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>()
  return { ...actual, chown: vi.fn(actual.chown), stat: vi.fn(actual.stat) }
})

const roots: string[] = []

afterEach(async () => {
  vi.resetAllMocks()
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

async function createStore() {
  const root = await mkdtemp(join(tmpdir(), "vitehub-file-mode-"))
  roots.push(root)
  return { root, store: createLocalWorkspaceStore(root) }
}

async function createScript() {
  const { root, store } = await createStore()
  await writeFile(join(root, "run.sh"), "#!/bin/sh\necho old\n")
  await chmod(join(root, "run.sh"), 0o755)
  return { root, store }
}

const mode = async (path: string) => (await stat(path)).mode & 0o777

async function createGroupWritableFile() {
  const { root, store } = await createStore()
  const directory = join(root, "shared")
  const path = "shared/data.txt"
  const target = join(root, path)
  const staging = join(root, ".vitehub", "tmp")
  await mkdir(directory)
  await chmod(directory, 0o2770)
  await writeFile(target, "old")
  await chmod(target, 0o660)
  const original = await stat(target)
  const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises")
  vi.mocked(stat).mockImplementation(async (...args) => {
    const info = await actual.stat(...args)
    if (String(args[0]).startsWith(`${staging}/`) && String(args[0]).endsWith(".tmp")) {
      Reflect.set(info, "gid", original.gid + 1)
    }
    return info
  })
  return { store, path, target, staging, original }
}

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

  it("sets the staged file's group when preserving group permissions", async () => {
    const { store, path, target, staging, original } = await createGroupWritableFile()

    await store.writeFile(path, { path, content: "new" })

    expect(chown).toHaveBeenCalledWith(expect.stringContaining(`${staging}/`), expect.any(Number), original.gid)
    expect(await stat(target)).toMatchObject({ mode: original.mode, gid: original.gid })
    expect(await readFile(target, "utf8")).toBe("new")
  })

  it("leaves the original file intact when group assignment is denied", async () => {
    const { store, path, target, staging, original } = await createGroupWritableFile()
    const denied = Object.assign(new Error("group assignment denied"), { code: "EPERM" })
    vi.mocked(chown).mockRejectedValueOnce(denied)

    await expect(store.writeFile(path, { path, content: "new" })).rejects.toBe(denied)

    expect(await stat(target)).toMatchObject({ ino: original.ino, mode: original.mode, gid: original.gid })
    expect(await readFile(target, "utf8")).toBe("old")
    expect(await readdir(staging)).toEqual([])
  })
})
