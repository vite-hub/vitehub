import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import * as v from "valibot"

export interface WorkspacePackageInfo {
  dir: string
  name: string
  packageName: string
  private: boolean
}

interface PackageManifest {
  name?: string
  private?: boolean
}

const packageManifestSchema = v.object({
  name: v.optional(v.string()),
  private: v.optional(v.boolean()),
})

function readPackageManifest(path: string): PackageManifest {
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"))
  return v.parse(packageManifestSchema, raw)
}

export function isViteHubPackageName(name: string | undefined): name is string {
  return name === "vite-hub" || name === "create-vitehub" || Boolean(name?.startsWith("@vite-hub/"))
}

export function listWorkspacePackageInfos(workspaceRoot: string): WorkspacePackageInfo[] {
  const packagesDir = resolve(workspaceRoot, "packages")
  if (!existsSync(packagesDir)) {
    return []
  }

  return readdirSync(packagesDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map((entry) => {
      const dir = join(packagesDir, entry.name)
      const manifestPath = join(dir, "package.json")
      if (!existsSync(manifestPath)) {
        return undefined
      }

      const manifest = readPackageManifest(manifestPath)
      const packageName = manifest.name
      if (!isViteHubPackageName(packageName)) {
        return undefined
      }

      return {
        dir,
        name: entry.name,
        packageName,
        private: Boolean(manifest.private),
      } satisfies WorkspacePackageInfo
    })
    .filter((entry): entry is WorkspacePackageInfo => Boolean(entry))
    .sort((left, right) => left.name.localeCompare(right.name))
}

export function listWorkspacePackageNames(workspaceRoot: string, options: { includePrivate?: boolean } = {}): string[] {
  return listWorkspacePackageInfos(workspaceRoot)
    .filter(entry => options.includePrivate ? true : !entry.private)
    .map(entry => entry.name)
}
