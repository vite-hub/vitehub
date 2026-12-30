import { readFileSync } from "node:fs"
import { findPackageJSON } from "node:module"
import { dirname, isAbsolute } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { isRecord } from "@vite-hub/internal/object"
import type { Plugin } from "vite"

const bareImportFilter = /^[^./#\0:][^:]*$/

function readOptionalPeers(owner: string): Set<string> {
  const input: unknown = JSON.parse(readFileSync(owner, "utf8"))
  const optional = new Set<string>()
  if (!isRecord(input)) return optional
  if (isRecord(input.optionalDependencies)) {
    for (const name of Object.keys(input.optionalDependencies)) optional.add(name)
  }
  if (isRecord(input.peerDependenciesMeta)) {
    for (const [name, metadata] of Object.entries(input.peerDependenciesMeta)) {
      if (isRecord(metadata) && metadata.optional === true) optional.add(name)
    }
  }
  return optional
}

/** Honor each importing package's optional dependencies before Nitro rejects unresolved Worker imports. */
export function nitroOptionalPeers(config: { alias?: unknown } = {}): Plugin {
  const manifests = new Map<string, Set<string>>()
  const ownerByDir = new Map<string, string | null>()
  let cachedAliasRef: unknown
  let aliasExact: Set<string> | undefined
  let aliasPrefixes: string[] = []

  function isAliased(source: string): boolean {
    const alias = config.alias
    if (!alias || typeof alias !== "object") return false
    if (alias !== cachedAliasRef || aliasExact === undefined) {
      cachedAliasRef = alias
      const keys = Object.keys(alias)
      aliasExact = new Set(keys)
      aliasPrefixes = keys.map(key => `${key}/`)
    }
    return aliasExact.has(source) || aliasPrefixes.some(prefix => source.startsWith(prefix))
  }

  return {
    name: "vite-hub/nitro-optional-peers",
    resolveId: {
      filter: { id: bareImportFilter },
      async handler(source, importer, options) {
        if (!importer || (!isAbsolute(importer) && !importer.startsWith("file://")) || !bareImportFilter.test(source)) return
        if (isAliased(source)) return
        const slash = source.indexOf("/")
        const packageName = source.startsWith("@")
          ? (slash === -1 ? source : (() => {
              const second = source.indexOf("/", slash + 1)
              return second === -1 ? source : source.slice(0, second)
            })())
          : (slash === -1 ? source : source.slice(0, slash))
        const isFileUrl = importer.startsWith("file://")
        const dir = dirname(isFileUrl ? fileURLToPath(importer) : importer)
        const parent = isFileUrl ? importer : pathToFileURL(importer).href
        let owner = ownerByDir.get(dir)
        if (owner === undefined) {
          try {
            const found = findPackageJSON(parent)
            owner = found && /[\\/]package\.json$/.test(found) ? found : null
          }
          catch {
            owner = null
          }
          ownerByDir.set(dir, owner)
        }
        if (!owner) return
        let optional = manifests.get(owner)
        if (!optional) {
          optional = readOptionalPeers(owner)
          manifests.set(owner, optional)
        }
        if (!optional.has(packageName)) return
        try {
          findPackageJSON(`${packageName}/package.json`, parent)
        }
        catch (error) {
          if (!(error instanceof Error && "code" in error && error.code === "ERR_MODULE_NOT_FOUND")) return
          return await this.resolve(source, importer, { ...options, skipSelf: true }) ?? { id: source, external: true }
        }
      },
    },
  }
}
