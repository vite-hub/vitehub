import { readFile } from "node:fs/promises"
import { resolve } from "node:path"

import { describe, expect, it } from "vitest"
import { parseAllDocuments } from "yaml"

import { repoRoot } from "./utils/repo"
import { installedVersions, productionDependencies, readLockfile } from "./utils/lockfile"

type Catalogs = { catalogs: Record<string, Record<string, string>> }
type Manifest = { dependencies?: Record<string, string>, optionalDependencies?: Record<string, string> }

describe("AI SDK packages", () => {
  it("installs one version of each AI SDK package with @vite-hub/agent", async () => {
    const lockfile = await readLockfile()
    const versions = installedVersions(lockfile, "packages/agent")
    expect(versions.has("ai")).toBe(true)
    const duplicates = [...versions].filter(([name, set]) => name.startsWith("@ai-sdk/") && set.size > 1)
      .map(([name, set]) => `${name}: ${[...set].sort().join(", ")}`)
    expect(duplicates).toEqual([])
  })

  it("pins the AI SDK packages of @vite-hub/agent to the versions that its AI SDK dependencies pin", async () => {
    const lockfile = await readLockfile()
    const { catalogs }: Catalogs = parseAllDocuments(await readFile(resolve(repoRoot, "pnpm-workspace.yaml"), "utf8")).at(-1)?.toJS()
    const manifest: Manifest = JSON.parse(await readFile(resolve(repoRoot, "packages/agent/package.json"), "utf8"))
    const ranges = new Map(Object.entries({ ...manifest.dependencies, ...manifest.optionalDependencies })
      .filter(([name]) => name === "ai" || name.startsWith("@ai-sdk/"))
      .map(([name, specifier]) => [name, specifier.startsWith("catalog:") ? catalogs[specifier.slice("catalog:".length)]![name]! : specifier]))
    const installed = new Map(productionDependencies(lockfile.importers["packages/agent"]))
    const mismatches = [...ranges.keys()].flatMap(name => productionDependencies(lockfile.snapshots[`${name}@${installed.get(name)}`])
      .filter(([dependency, version]) => ranges.has(dependency) && ranges.get(dependency) !== version.replace(/\(.*$/, ""))
      .map(([dependency, version]) => `${dependency}: @vite-hub/agent asks ${ranges.get(dependency)}, ${name} pins ${version}`))
    expect(mismatches).toEqual([])
  })
})
