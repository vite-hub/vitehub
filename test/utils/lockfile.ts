import { readFile } from "node:fs/promises"
import { resolve } from "node:path"

import { parseAllDocuments } from "yaml"

import { repoRoot } from "./repo"

type LockDependency = { version: string } | string
export type LockEntry = {
  dependencies?: Record<string, LockDependency>
  optionalDependencies?: Record<string, LockDependency>
}
export type Lockfile = {
  importers: Record<string, LockEntry>
  snapshots: Record<string, LockEntry>
}

export async function readLockfile(): Promise<Lockfile> {
  return parseAllDocuments(await readFile(resolve(repoRoot, "pnpm-lock.yaml"), "utf8")).at(-1)?.toJS()
}

export function productionDependencies(entry: LockEntry | undefined): [string, string][] {
  return Object.entries({ ...entry?.dependencies, ...entry?.optionalDependencies })
    .map(([name, dependency]) => [name, typeof dependency === "string" ? dependency : dependency.version])
}

export function installedVersions(lockfile: Lockfile, importer: string): Map<string, Set<string>> {
  const versions = new Map<string, Set<string>>()
  const seen = new Set<string>()
  const visit = (from: string, entry: LockEntry | undefined) => {
    for (const [name, version] of productionDependencies(entry)) {
      if (version.startsWith("link:")) {
        const workspaceImporter = resolve(repoRoot, from, version.slice("link:".length)).slice(repoRoot.length + 1)
        if (seen.has(workspaceImporter)) continue
        seen.add(workspaceImporter)
        visit(workspaceImporter, lockfile.importers[workspaceImporter])
        continue
      }
      const key = `${name}@${version}`
      if (seen.has(key)) continue
      seen.add(key)
      versions.set(name, (versions.get(name) ?? new Set()).add(version.replace(/\(.*$/, "")))
      visit(from, lockfile.snapshots[key])
    }
  }
  visit(importer, lockfile.importers[importer])
  return versions
}
