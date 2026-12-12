import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createNodeModulesSnapshot } from "../src/snapshot.ts"

const npm = vi.hoisted(() => vi.fn())
vi.mock("node:child_process", async () => {
  const { promisify } = await import("node:util")
  return { execFile: Object.assign(vi.fn(), { [promisify.custom]: npm }) }
})

let dir: string
const manifest = '{\n\t"private": true, "dependencies": { "esbuild": "0.28.2" }\n}\n'
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "snapshot-install-"))
  await writeFile(join(dir, "package.json"), manifest)
  npm.mockReset()
  npm.mockImplementation(async (_command: string, args: string[]) => {
    const installed = JSON.parse(await readFile(join(dir, "package.json"), "utf8"))
    const config = await readFile(join(dir, ".npmrc"), "utf8").catch(() => "")
    const omitOptional = (config.includes("optional=false") || config.includes("omit=optional") && !args.some(arg => arg.startsWith("--omit="))) && !args.includes("--include=optional")
    for (const name of Object.keys({ ...installed.dependencies, ...omitOptional ? {} : installed.optionalDependencies })) {
      const path = join(dir, "node_modules", name)
      await mkdir(path, { recursive: true })
      await writeFile(join(path, "package.json"), JSON.stringify({ name: name.startsWith("vitehub-wasm-") ? "esbuild-wasm" : name, version: "0.28.2" }))
    }
    await writeFile(join(dir, "package-lock.json"), JSON.stringify({ packages: { "": installed } }))
  })
})
afterEach(() => rm(dir, { recursive: true, force: true }))

describe.skipIf(process.platform === "win32")("snapshot installs", () => {
  it.each(["prototype", "constructor"])("installs the local dependency named %s from the temporary manifest", async (name) => {
    const dependencies = { [name]: `file:./${name}-1.0.0.tgz` }
    const source = JSON.stringify({ private: true, dependencies })
    await writeFile(join(dir, "package.json"), source)

    const { lockfile, snapshot } = await createNodeModulesSnapshot({ dir })
    const lock: unknown = JSON.parse(lockfile)
    expect(lock).toMatchObject({ packages: { "": { dependencies } } })
    expect(snapshot.byteLength).toBeGreaterThan(0)
    await expect(readFile(join(dir, "node_modules", name, "package.json"), "utf8")).resolves.toContain(JSON.stringify(name))
    await expect(readFile(join(dir, "package.json"), "utf8")).resolves.toBe(source)
  })

  it("installs a wasm alias and restores the caller's exact manifest", async () => {
    const result = await createNodeModulesSnapshot({ dir })
    const root = JSON.parse(result.lockfile).packages[""]
    expect(root.optionalDependencies).toHaveProperty("vitehub-wasm-esbuild-wasm-0.28.2", "npm:esbuild-wasm@0.28.2")
    expect(root.dependencies).not.toHaveProperty("vitehub-wasm-esbuild-wasm-0.28.2")
    expect(JSON.parse(await readFile(join(dir, "node_modules/esbuild/package.json"), "utf8")).name).toBe("esbuild-wasm")
    expect(await readFile(join(dir, "package.json"), "utf8")).toBe(manifest)
    const pinned = await createNodeModulesSnapshot({ dir, lockfile: result.lockfile })
    expect(npm.mock.calls.at(-1)?.[1][0]).toBe("ci")
    expect(pinned.snapshot).toEqual(result.snapshot)
    expect(await readFile(join(dir, "package.json"), "utf8")).toBe(manifest)
  })

  it("restores the caller's manifest when npm fails after aliases have been added", async () => {
    const error = new Error("registry unavailable")
    npm.mockImplementationOnce(async () => {
      await mkdir(join(dir, "node_modules/esbuild"), { recursive: true })
      await writeFile(join(dir, "node_modules/esbuild/package.json"), '{"version":"0.28.2"}')
    }).mockRejectedValueOnce(error)
    await expect(createNodeModulesSnapshot({ dir })).rejects.toBe(error)
    expect(await readFile(join(dir, "package.json"), "utf8")).toBe(manifest)
  })

  it.each([
    { config: "omit=optional", dev: false },
    { config: "omit=optional", dev: true },
    { config: "optional=false", dev: false },
    { config: "optional=false", dev: true },
  ])("installs wasm aliases despite .npmrc setting $config (dev: $dev), including with npm ci", async ({ config, dev }) => {
    await writeFile(join(dir, ".npmrc"), `${config}\n`)
    const result = await createNodeModulesSnapshot({ dir, dev })
    expect(JSON.parse(await readFile(join(dir, "node_modules/esbuild/package.json"), "utf8")).name).toBe("esbuild-wasm")
    const pinned = await createNodeModulesSnapshot({ dir, dev, lockfile: result.lockfile })
    expect(npm.mock.calls.at(-1)?.[1][0]).toBe("ci")
    expect(pinned.snapshot).toEqual(result.snapshot)
    expect(await readFile(join(dir, "package.json"), "utf8")).toBe(manifest)
    expect(await readFile(join(dir, ".npmrc"), "utf8")).toBe(`${config}\n`)
  })

  it("reports a confirmed wasm alias mismatch separately", async () => {
    await expect(createNodeModulesSnapshot({ dir, lockfile: '{"packages":{"":{}}}' })).rejects.toMatchObject({ code: "WEB_CONTAINER_SNAPSHOT_LOCKFILE_MISMATCH", fix: expect.stringContaining("frozenLockfile: false") })
    expect(await readFile(join(dir, "package.json"), "utf8")).toBe(manifest)
  })

  it("reports a lockfile that installs a file: package the app no longer has, before npm ci", async () => {
    const lockfile = JSON.stringify({ packages: { "": {}, "node_modules/@vite-hub/forge": { version: "0.1.0", resolved: "file:tarballs/vite-hub-forge-0.1.0.tgz" } } })
    const calls = npm.mock.calls.length
    await expect(createNodeModulesSnapshot({ dir, lockfile })).rejects.toMatchObject({ code: "WEB_CONTAINER_SNAPSHOT_LOCKFILE_MISMATCH", message: expect.stringContaining("The lockfile installs tarballs/vite-hub-forge-0.1.0.tgz, which the app does not have."), fix: expect.stringContaining("frozenLockfile: false") })
    expect(npm.mock.calls.length).toBe(calls)
    expect(await readFile(join(dir, "package.json"), "utf8")).toBe(manifest)

    const seen: unknown[] = []
    const install = npm.getMockImplementation()!
    npm.mockImplementation(async (command: string, args: string[]) => {
      seen.push(JSON.parse(await readFile(join(dir, "package-lock.json"), "utf8")).packages)
      await install(command, args)
    })
    await createNodeModulesSnapshot({ dir, lockfile, frozenLockfile: false })
    expect(npm.mock.calls.at(-1)?.[1][0]).toBe("install")
    expect(seen[0]).toEqual({ "": {} })
  })

  it.each([
    "npm error code ETIMEDOUT\nnpm error registry unavailable",
    "npm error code EUSAGE\nnpm error The npm ci command can only install with an existing package-lock.json",
  ])("propagates unrelated npm failures: %s", async (stderr) => {
    const error = Object.assign(new Error("npm failed"), { stderr })
    npm.mockRejectedValueOnce(error)
    await expect(createNodeModulesSnapshot({ dir, lockfile: '{"packages":{"":{}}}' })).rejects.toBe(error)
    expect(await readFile(join(dir, "package.json"), "utf8")).toBe(manifest)
  })

  it("restores the manifest and preserves a failure after npm succeeds", async () => {
    const lockfile = '{"packages":{"":{"dependencies":{"vitehub-wasm-esbuild-wasm-0.28.2":"npm:esbuild-wasm@0.28.2"}}}}'
    npm.mockImplementationOnce(async () => {
      await mkdir(join(dir, "node_modules/esbuild"), { recursive: true })
      await writeFile(join(dir, "node_modules/esbuild/package.json"), '{"version":"0.28.2"}')
    })
    await expect(createNodeModulesSnapshot({ dir, lockfile })).rejects.toMatchObject({ code: "ENOENT" })
    expect(await readFile(join(dir, "package.json"), "utf8")).toBe(manifest)
  })

  it("preserves directory scan errors instead of reporting stale wasm aliases", async () => {
    const lockfile = '{"packages":{"":{"dependencies":{"vitehub-wasm-esbuild-wasm-0.28.2":"npm:esbuild-wasm@0.28.2"}}}}'
    npm.mockImplementationOnce(() => writeFile(join(dir, "node_modules"), "not a directory"))
    await expect(createNodeModulesSnapshot({ dir, lockfile })).rejects.toMatchObject({ code: "ENOTDIR" })
    expect(await readFile(join(dir, "package.json"), "utf8")).toBe(manifest)
  })
})
