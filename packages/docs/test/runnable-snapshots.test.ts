import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { resolve } from "node:path"

import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { noWorkspaceVersions, resolveDependencies } from "../src/runnable/build.ts"
import { buildTutorialSnapshots, localDependencies, missingSnapshotDevServer, readManifest, readTutorialSnapshots, snapshotDependencies, sortPackedManifest, tutorialLockfile, tutorialSnapshotInputs } from "../src/runnable/snapshots.ts"
import { dependencyKey } from "../src/runnable/steps.ts"

let dir: string
beforeEach(async () => { dir = await mkdtemp(resolve(tmpdir(), "runnable-snapshots-")) })
afterEach(() => rm(dir, { recursive: true, force: true }))

const tutorials = { "first-agent": { parts: ["first-agent.abc.0.bin"], sha256: "abc" } }

describe("reading tutorial snapshots", () => {
  it("disables cached snapshots and their public assets when explicitly requested", async () => {
    await mkdir(resolve(dir, "snapshots"))
    await writeFile(resolve(dir, "snapshots/old.0.bin"), "stale dependencies")
    await writeFile(resolve(dir, "snapshots.json"), JSON.stringify({ inputs: "current", tutorials }))
    await writeFile(resolve(dir, "first-agent-starter.zip"), "starter")

    expect(await readTutorialSnapshots(dir, { inputs: "current" })).toEqual(tutorials)
    expect(await readTutorialSnapshots(dir, { inputs: "current", disabled: true })).toBeUndefined()
    expect(await readdir(dir)).toEqual(["first-agent-starter.zip"])
    expect(await readFile(resolve(dir, "first-agent-starter.zip"), "utf8")).toBe("starter")
    expect(await readTutorialSnapshots(dir, { inputs: "current" })).toBeUndefined()
  })

  it("ignores snapshots that were built from other dependencies, so the workspace installs instead", async () => {
    await writeFile(resolve(dir, "snapshots.json"), JSON.stringify({ inputs: "before", tutorials }))
    expect(await readTutorialSnapshots(dir, { inputs: "after" })).toBeUndefined()
    await writeFile(resolve(dir, "snapshots.json"), JSON.stringify({ "first-agent": ["/_tutorials/snapshots/old.0.bin"] }))
    expect(await readTutorialSnapshots(dir, { inputs: "after" })).toBeUndefined()
  })
})

describe("tutorial snapshot inputs", () => {
  const source = { slug: "first-agent", page: "/docs/getting-started/first-agent", fixture: "first-agent" }
  const versions = { catalogs: { default: { zod: "4.6.5" } }, packages: { "vite-hub": "0.1.0" } }

  async function layout() {
    await mkdir(resolve(dir, "fixtures/first-agent"), { recursive: true })
    await mkdir(resolve(dir, "packages/vite-hub"), { recursive: true })
    await writeFile(resolve(dir, "pnpm-workspace.yaml"), "packages:\n  - \"packages/*\"\n")
    await writeFile(resolve(dir, "fixtures/first-agent/package.json"), JSON.stringify({ dependencies: { "vite-hub": "workspace:*" } }))
    await writeFile(resolve(dir, "packages/vite-hub/package.json"), JSON.stringify({ name: "vite-hub", dependencies: { zod: "catalog:" } }))
    await writeFile(resolve(dir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n")
    await writeFile(tutorialLockfile(resolve(dir, "fixtures"), "first-agent"), "{}\n")
  }
  const inputs = (catalogs = versions, workspace = true) => tutorialSnapshotInputs({
    tutorials: [source],
    workspaceRoot: workspace ? dir : undefined,
    fixturesDir: resolve(dir, "fixtures"),
    versions: catalogs,
  })

  it("keeps the npm lockfile beside the fixture folder", () => {
    expect(tutorialLockfile("/app/fixtures", "first-agent")).toBe(resolve("/app/fixtures/first-agent.package-lock.json"))
  })

  it("stays the same for the same files", async () => {
    await layout()
    expect(await inputs()).toBe(await inputs())
  })

  it.each([
    ["the fixture manifest", "fixtures/first-agent/package.json"],
    ["a workspace package manifest", "packages/vite-hub/package.json"],
    ["the workspace lockfile", "pnpm-lock.yaml"],
    ["the fixture lockfile", "fixtures/first-agent.package-lock.json"],
  ])("changes with %s", async (_, path) => {
    await layout()
    const before = await inputs()
    await writeFile(resolve(dir, path), "{\"changed\":true}\n")
    expect(await inputs()).not.toBe(before)
  })

  it("changes with the devDependencies that include names", async () => {
    await layout()
    const included = await tutorialSnapshotInputs({ tutorials: [{ ...source, include: ["@emulators/ai"] }], workspaceRoot: dir, fixturesDir: resolve(dir, "fixtures"), versions })
    expect(included).not.toBe(await inputs())
  })

  it("changes with a catalog version", async () => {
    await layout()
    expect(await inputs({ ...versions, catalogs: { default: { zod: "4.7.0" } } })).not.toBe(await inputs())
  })

  it("reads no workspace files without a pnpm workspace", async () => {
    await layout()
    const before = await inputs(versions, false)
    await writeFile(resolve(dir, "pnpm-lock.yaml"), "lockfileVersion: '10.0'\n")
    await writeFile(resolve(dir, "packages/vite-hub/package.json"), "{\"changed\":true}\n")
    expect(await inputs(versions, false)).toBe(before)
  })
})

describe("fixture manifests", () => {
  it("reads the fields of a package.json that a snapshot uses, and nothing from invalid JSON", () => {
    const manifest = readManifest(JSON.stringify({
      name: "kv",
      scripts: { dev: "vite" },
      dependencies: { "vite-hub": "workspace:*", "broken": 1 },
      peerDependencies: { vue: "^3.5.0", h3: "^2.0.0" },
      peerDependenciesMeta: { h3: { optional: true } },
    }))
    expect(manifest).toMatchObject({ name: "kv", private: false, dependencies: { "vite-hub": "workspace:*" }, devDependencies: {}, peerDependencies: { vue: "^3.5.0", h3: "^2.0.0" } })
    expect([...manifest.optionalPeers]).toEqual(["h3"])
    expect(readManifest("not json")).toMatchObject({ name: undefined, dependencies: {} })
    expect(readManifest("[]")).toMatchObject({ name: undefined, dependencies: {} })
  })

  it("finds a dev server only when the snapshot omits it", () => {
    const manifest = readManifest(JSON.stringify({ scripts: { dev: "vite --host" }, devDependencies: { vite: "^8.0.0" } }))
    expect(missingSnapshotDevServer(manifest, snapshotDependencies(manifest, { fixture: "app" }))).toBe("vite")
    expect(missingSnapshotDevServer(manifest, snapshotDependencies(manifest, { fixture: "app", include: ["vite"] }))).toBeUndefined()
    expect(missingSnapshotDevServer(readManifest('{"scripts":{"dev":"node server.mjs"}}'), {})).toBeUndefined()
  })
})

describe("workspace dependencies of a fixture", () => {
  const versions = { catalogs: {}, packages: { "@vite-hub/kv": "0.0.7", "vite-hub": "0.0.7" } }
  const isPublic = (name: string) => name in versions.packages

  it("packs a dependency named like a public workspace package, whatever its specifier", () => {
    expect(localDependencies({ "@vite-hub/kv": "*", "vite-hub": "workspace:*", "zod": "*", "nuxt": "^4.7.0" }, isPublic)).toEqual(["@vite-hub/kv", "vite-hub"])
    expect(localDependencies({ "@vite-hub/kv": "*" }, () => false)).toEqual([])
  })

  it("writes an installable npm range for a workspace package with the specifier *", () => {
    expect(resolveDependencies({ "@vite-hub/kv": "*", "vite-hub": "workspace:*", "zod": "*" }, versions)).toEqual({ "@vite-hub/kv": "^0.0.7", "vite-hub": "^0.0.7", "zod": "*" })
  })
})

describe("devDependencies in a snapshot", () => {
  const manifest = readManifest(JSON.stringify({
    dependencies: { nuxt: "^4.7.0" },
    devDependencies: { "@emulators/ai": "0.14.0", "@emulators/core": "0.14.0", "typescript": "^6.0.3" },
  }))

  it("installs the devDependencies that include names, and they count for snapshot sharing", () => {
    expect(snapshotDependencies(manifest, { fixture: "agent", include: ["@emulators/ai", "@emulators/core"] })).toEqual({ "nuxt": "^4.7.0", "@emulators/ai": "0.14.0", "@emulators/core": "0.14.0" })
    expect(snapshotDependencies(manifest, { fixture: "agent" })).toEqual({ nuxt: "^4.7.0" })
    const source = JSON.stringify({ dependencies: manifest.dependencies, devDependencies: manifest.devDependencies })
    expect(dependencyKey(source, ["@emulators/ai"])).not.toBe(dependencyKey(source))
    expect(dependencyKey(source, ["@emulators/ai", "@emulators/core"])).toBe(dependencyKey(source, ["@emulators/core", "@emulators/ai"]))
  })

  it("fails the build when include names a package that is not in devDependencies", async () => {
    expect(() => snapshotDependencies(manifest, { fixture: "agent", include: ["nuxt"] })).toThrow(expect.objectContaining({ code: "DOCS_RUNNABLE_INCLUDE_MISSING" }))
    expect(() => snapshotDependencies(manifest, { fixture: "agent", include: ["constructor"] })).toThrow(expect.objectContaining({ code: "DOCS_RUNNABLE_INCLUDE_MISSING" }))
    await mkdir(resolve(dir, "fixtures/agent"), { recursive: true })
    await writeFile(resolve(dir, "fixtures/agent/package.json"), JSON.stringify({ scripts: { dev: "nuxt dev" }, dependencies: { nuxt: "^4.7.0" }, devDependencies: { typescript: "^6.0.3" } }))
    await expect(buildTutorialSnapshots({
      tutorials: [{ slug: "agent", page: "/templates/agent", fixture: "agent", include: ["@emulators/ai"] }],
      fixturesDir: resolve(dir, "fixtures"),
      versions: noWorkspaceVersions,
      outDir: resolve(dir, "out"),
      workDir: resolve(dir, "work"),
    })).rejects.toMatchObject({ code: "DOCS_RUNNABLE_INCLUDE_MISSING", message: expect.stringContaining("@emulators/ai") })
  })
})

describe("building tutorial snapshots", () => {
  it("builds no snapshot for a fixture without dependencies, which has no node_modules", async () => {
    await mkdir(resolve(dir, "fixtures/first-server"), { recursive: true })
    await writeFile(resolve(dir, "fixtures/first-server/package.json"), JSON.stringify({ type: "module", scripts: { dev: "node server.mjs" } }))
    const snapshots = await buildTutorialSnapshots({
      tutorials: [{ slug: "first-server", page: "/docs/try/first-server", fixture: "first-server" }],
      fixturesDir: resolve(dir, "fixtures"),
      versions: noWorkspaceVersions,
      outDir: resolve(dir, "out"),
      workDir: resolve(dir, "work"),
    })
    expect(snapshots).toEqual({})
    expect(JSON.parse(await readFile(resolve(dir, "out/snapshots.json"), "utf8")).tutorials).toEqual({})
  })
})

describe("packed manifests", () => {
  it("sorts the dependency fields of a packed package.json, so the order of pnpm pack does not reach the snapshot", async () => {
    const { execFileSync } = await import("node:child_process")
    const pack = (dependencies: Record<string, string>) => {
      const source = resolve(dir, "source")
      execFileSync("rm", ["-rf", source])
      execFileSync("mkdir", ["-p", resolve(source, "package")])
      return writeFile(resolve(source, "package/package.json"), JSON.stringify({ name: "vite-hub", dependencies, files: ["dist"] }))
        .then(() => execFileSync("tar", ["-czf", resolve(dir, "vite-hub.tgz"), "-C", source, "package"]))
        .then(() => sortPackedManifest(resolve(dir, "vite-hub.tgz"), resolve(dir, "scratch")))
        .then(() => {
          execFileSync("rm", ["-rf", resolve(dir, "out")])
          execFileSync("mkdir", ["-p", resolve(dir, "out")])
          execFileSync("tar", ["-xzf", resolve(dir, "vite-hub.tgz"), "-C", resolve(dir, "out")])
          return readFile(resolve(dir, "out/package/package.json"), "utf8")
        })
    }
    const first = await pack({ "@vite-hub/runtime": "0.1.0", "@vite-hub/blob": "0.1.0", "zod": "4.6.5" })
    const second = await pack({ "zod": "4.6.5", "@vite-hub/blob": "0.1.0", "@vite-hub/runtime": "0.1.0" })
    expect(first).toBe(second)
    expect(Object.keys(JSON.parse(first).dependencies)).toEqual(["@vite-hub/blob", "@vite-hub/runtime", "zod"])
    expect(JSON.parse(first).files).toEqual(["dist"])
  })
})
