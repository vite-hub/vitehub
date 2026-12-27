import { execFile } from "node:child_process"
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, readlink, rm, stat, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, relative, sep } from "node:path"
import { promisify } from "node:util"
import { encode } from "@msgpack/msgpack"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { linkStaysInside, restoreLinksScript, snapshotLinksFile } from "../src/links.ts"
import { lockedAliases, withoutTarballIntegrity } from "../src/lockfile.ts"
import { createNodeModulesSnapshot } from "../src/snapshot.ts"
import { readTree, type SnapshotTree } from "../src/tree.ts"

const run = promisify(execFile)
const exists = (path: string) => lstat(path).then(() => true, () => false)

let outer: string
let project: string
beforeEach(async () => {
  outer = await mkdtemp(join(tmpdir(), "snapshot-files-"))
  project = join(outer, "project")
  await mkdir(join(project, "node_modules/a"), { recursive: true })
  await mkdir(join(project, "node_modules/.bin"))
  await writeFile(join(project, "node_modules/a/cli.js"), "#!/usr/bin/env node\n")
  await writeFile(join(outer, "outside.txt"), "not part of the project")
  await chmod(join(outer, "outside.txt"), 0o644)
})
afterEach(() => rm(outer, { recursive: true, force: true }))

describe("restoring snapshot links", () => {
  it.each(["existing", "earlier", "later"])("rejects targets that escape through a symlink (%s)", async (order) => {
    const alias = ["node_modules/alias", ".."]
    const links = [
      ["node_modules/.bin/evil", "../alias/../outside.txt"],
      ["node_modules/.bin/safe", "../alias/node_modules/a/cli.js"],
    ]
    if (order === "existing") await symlink("..", join(project, "node_modules/alias"))
    else if (order === "earlier") links.unshift(alias)
    else links.push(alias)
    await writeFile(join(project, "node_modules", snapshotLinksFile), JSON.stringify({ links }))
    await writeFile(join(project, "restore.cjs"), restoreLinksScript)
    const { stderr } = await run(process.execPath, ["restore.cjs"], { cwd: project })
    expect(await exists(join(project, "node_modules/.bin/evil"))).toBe(false)
    expect(await readFile(join(project, "node_modules/.bin/safe"), "utf8")).toBe("#!/usr/bin/env node\n")
    expect(stderr).toContain("node_modules/.bin/evil")
  })

  it("skips cyclic link targets", async () => {
    await writeFile(join(project, "node_modules", snapshotLinksFile), JSON.stringify({
      links: [["node_modules/.bin/loop", "loop"]],
    }))
    await writeFile(join(project, "restore.cjs"), restoreLinksScript)
    const { stderr } = await run(process.execPath, ["restore.cjs"], { cwd: project })
    expect(await exists(join(project, "node_modules/.bin/loop"))).toBe(false)
    expect(stderr).toContain("node_modules/.bin/loop")
  })

  it("rejects link paths that traverse an in-project symlink", async () => {
    await mkdir(join(project, "node_modules/z"))
    await writeFile(join(project, "node_modules", snapshotLinksFile), JSON.stringify({
      links: [
        ["node_modules/alias", ".."],
        ["node_modules/alias/node_modules/z/evil", "../../../outside.txt"],
      ],
    }))
    await writeFile(join(project, "restore.cjs"), restoreLinksScript)
    const { stderr } = await run(process.execPath, ["restore.cjs"], { cwd: project })
    expect(await readlink(join(project, "node_modules/alias"))).toBe("..")
    expect(await exists(join(project, "node_modules/z/evil"))).toBe(false)
    expect(stderr).toContain("node_modules/alias/node_modules/z/evil")
  })

  it("restores links and executables inside the project and skips every path that leaves it", async () => {
    await writeFile(join(project, "node_modules", snapshotLinksFile), JSON.stringify({
      links: [
        ["node_modules/.bin/a", "../a/cli.js"],
        ["../escape-link", "project/node_modules/a/cli.js"],
        [join(outer, "absolute-link"), "project/node_modules/a/cli.js"],
        ["node_modules/../../dotdot-link", "project/node_modules/a/cli.js"],
        ["node_modules/.bin/up", "../../../outside.txt"],
        ["node_modules/.bin/absolute", join(outer, "outside.txt")],
      ],
      executables: ["node_modules/a/cli.js", "../outside.txt", join(outer, "outside.txt")],
    }))
    await writeFile(join(project, "restore.cjs"), restoreLinksScript)
    const { stderr } = await run(process.execPath, ["restore.cjs"], { cwd: project })

    expect(await readlink(join(project, "node_modules/.bin/a"))).toBe("../a/cli.js")
    expect((await stat(join(project, "node_modules/a/cli.js"))).mode & 0o777).toBe(0o755)
    for (const path of ["escape-link", "absolute-link", "dotdot-link"]) expect(await exists(join(outer, path))).toBe(false)
    expect(await exists(join(project, "node_modules/.bin/up"))).toBe(false)
    expect(await exists(join(project, "node_modules/.bin/absolute"))).toBe(false)
    expect((await stat(join(outer, "outside.txt"))).mode & 0o777).toBe(0o644)
    expect(stderr).toContain("Skipped snapshot links outside the project")
  })
})

describe("reading the snapshot tree", () => {
  it("keeps links inside the project and leaves out links that leave it or point at nothing", async () => {
    await chmod(join(project, "node_modules/a/cli.js"), 0o755)
    await symlink("../a/cli.js", join(project, "node_modules/.bin/a"))
    await symlink(join(outer, "outside.txt"), join(project, "node_modules/.bin/absolute"))
    await symlink("../../../outside.txt", join(project, "node_modules/.bin/up"))
    await symlink("../missing/cli.js", join(project, "node_modules/.bin/dangling"))
    const links = { links: [] as [string, string][], executables: [] as string[] }
    const tree = await readTree(project, join(project, "node_modules"), links)
    expect(links).toEqual({ links: [["node_modules/.bin/a", "../a/cli.js"]], executables: ["node_modules/a/cli.js"] })
    expect(Object.keys(tree)).toEqual([".bin", "a"])
  })

  it("produces byte-identical msgpack output and link order compared to a serial traversal and propagates errors", async () => {
    await mkdir(join(project, "node_modules/b/sub"), { recursive: true })
    await mkdir(join(project, "node_modules/c"), { recursive: true })
    await writeFile(join(project, "node_modules/b/index.js"), "export const b = 1\n")
    await writeFile(join(project, "node_modules/b/index.js.map"), "{\"version\":3}")
    await writeFile(join(project, "node_modules/b/sub/bin.sh"), "#!/bin/sh\n")
    await chmod(join(project, "node_modules/b/sub/bin.sh"), 0o755)
    await writeFile(join(project, "node_modules/c/data.json"), "{\"ok\":true}")
    await chmod(join(project, "node_modules/a/cli.js"), 0o755)
    await symlink("../a/cli.js", join(project, "node_modules/.bin/a"))
    await symlink("../b/sub/bin.sh", join(project, "node_modules/.bin/b"))

    async function serialReadTree(root: string, dir: string, out: { links: [string, string][], executables: string[] }): Promise<SnapshotTree> {
      const tree: SnapshotTree = {}
      for (const entry of (await readdir(dir)).sort()) {
        const path = join(dir, entry)
        const stats = await lstat(path)
        if (stats.isSymbolicLink()) {
          const link = relative(root, path).split(sep).join("/")
          const target = await readlink(path)
          const exists = await stat(path).then(() => true, () => false)
          if (exists && linkStaysInside(link, target.split(sep).join("/"))) out.links.push([link, target])
        }
        else if (stats.isDirectory()) tree[entry] = { d: await serialReadTree(root, path, out) }
        else if (stats.isFile() && !entry.endsWith(".map")) {
          if (stats.mode & 0o111) out.executables.push(relative(root, path).split(sep).join("/"))
          tree[entry] = { f: { c: await readFile(path) } }
        }
      }
      return tree
    }

    const expectedLinks = { links: [] as [string, string][], executables: [] as string[] }
    const actualLinks = { links: [] as [string, string][], executables: [] as string[] }
    const expectedTree = await serialReadTree(project, join(project, "node_modules"), expectedLinks)
    const actualTree = await readTree(project, join(project, "node_modules"), actualLinks)
    expectedTree[snapshotLinksFile] = { f: { c: new TextEncoder().encode(JSON.stringify(expectedLinks)) } }
    actualTree[snapshotLinksFile] = { f: { c: new TextEncoder().encode(JSON.stringify(actualLinks)) } }

    expect(actualLinks).toEqual(expectedLinks)
    expect(encode({ d: { node_modules: { d: actualTree } } })).toEqual(encode({ d: { node_modules: { d: expectedTree } } }))
    await expect(readTree(project, join(project, "node_modules/missing-dir"), { links: [], executables: [] })).rejects.toThrow(/ENOENT/)
  })
})

describe("snapshot lockfiles", () => {
  it.skipIf(process.platform === "win32")("identifies npm ci's manifest mismatch without contacting the registry", async () => {
    await mkdir(join(project, "local-dep"))
    await writeFile(join(project, "local-dep/package.json"), '{"name":"local-dep","version":"1.0.0"}')
    const manifest = '{"private":true,"dependencies":{"local-dep":"file:./local-dep"}}\n'
    await writeFile(join(project, "package.json"), manifest)
    await expect(createNodeModulesSnapshot({ dir: project, lockfile: '{"lockfileVersion":3,"packages":{"":{}}}' })).rejects.toMatchObject({ code: "WEB_CONTAINER_SNAPSHOT_LOCKFILE_MISMATCH", fix: expect.stringContaining("frozenLockfile: false") })
    expect(await readFile(join(project, "package.json"), "utf8")).toBe(manifest)
  })

  const lockfile = JSON.stringify({
    packages: {
      "": { dependencies: { "vite-hub": "file:./tarballs/vite-hub-0.1.0.tgz", "vitehub-wasm-esbuild-wasm-0.28.2": "npm:esbuild-wasm@0.28.2" } },
      "node_modules/vite-hub": { resolved: "file:tarballs/vite-hub-0.1.0.tgz", integrity: "sha512-changes-on-every-build" },
      "node_modules/zod": { resolved: "https://registry.npmjs.org/zod/-/zod-4.6.5.tgz", integrity: "sha512-registry" },
    },
  })

  it("reads the wasm aliases that a lockfile pins, as optional dependencies or, in an older lockfile, regular ones", () => {
    expect(lockedAliases(lockfile)).toEqual({ "vitehub-wasm-esbuild-wasm-0.28.2": "npm:esbuild-wasm@0.28.2" })
    const optional = JSON.stringify({ packages: { "": { dependencies: { zod: "^4.6.5" }, optionalDependencies: { "vitehub-wasm-rolldown-binding-wasm32-wasi-1.3.0": "npm:@rolldown/binding-wasm32-wasi@1.3.0" } } } })
    expect(lockedAliases(optional)).toEqual({ "vitehub-wasm-rolldown-binding-wasm32-wasi-1.3.0": "npm:@rolldown/binding-wasm32-wasi@1.3.0" })
  })

  it("drops the integrity of packed tarballs only, so a rebuilt tarball still installs with npm ci", () => {
    const packages = JSON.parse(withoutTarballIntegrity(lockfile)).packages
    expect(packages["node_modules/vite-hub"].integrity).toBeUndefined()
    expect(packages["node_modules/zod"].integrity).toBe("sha512-registry")
  })
})
