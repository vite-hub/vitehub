import { execFile } from "node:child_process"
import { access, cp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"
import { gzipSync } from "node:zlib"
import { encode } from "@msgpack/msgpack"
import { invariant } from "@vite-hub/internal/invariant"
import { jsonRecord, openJsonObject } from "@vite-hub/internal/valibot"
import * as v from "valibot"

import { webContainerErrorDiagnostics } from "./error-diagnostics.ts"
import { snapshotLinksFile, type SnapshotLinks } from "./links.ts"
import { aliasName, lockedAliases, lockedFiles, sameRecord, withoutAliases, withoutFilePackages, withoutTarballIntegrity } from "./lockfile.ts"
import { readTree } from "./tree.ts"

const run = promisify(execFile)
const npmFlags = ["--ignore-scripts", "--no-audit", "--no-fund", "--no-progress"]

const wasmBuilds = new Map([
  ["esbuild", "esbuild-wasm"],
  ["lightningcss", "lightningcss-wasm"],
  ["@libsql/client", "@libsql/client-wasm"],
])
const wasmBindings = new Map([["rolldown", "@rolldown/binding-wasm32-wasi"]])

const manifestSchema = openJsonObject({
  dependencies: v.optional(jsonRecord(v.string())),
  optionalDependencies: v.optional(jsonRecord(v.string())),
})

export interface CreateNodeModulesSnapshotOptions {
  /** A folder with the `package.json` (and `.npmrc`) of the app. The install writes `node_modules` here and preserves `package.json`. */
  dir: string
  /** Keep `devDependencies`. @default false */
  dev?: boolean
  /**
   * The `lockfile` of an earlier snapshot of this app. The install then runs `npm ci`, so the same lockfile gives the
   * same `node_modules` and the same snapshot bytes. Without it, npm resolves the versions and returns a new lockfile.
   */
  lockfile?: string
  /**
   * With `false`, a `lockfile` that no longer matches the app is updated with `npm install`, which keeps the versions it
   * can, instead of an error. @default true
   */
  frozenLockfile?: boolean
}

export interface NodeModulesSnapshot {
  /** The binary snapshot for `bootWebContainer({ snapshot })`. */
  snapshot: Uint8Array
  /** The `package-lock.json` of the install. Keep it and pass it back as `lockfile` to get the same snapshot. */
  lockfile: string
}

/**
 * Installs the dependencies of an app on this machine as npm in a WebContainer does, and returns a snapshot that holds
 * only `node_modules`. Mount it with `bootWebContainer({ snapshot })`, so the container skips `npm install`.
 *
 * Native binaries are left out: the install uses `--cpu=wasm32`, swaps packages for their wasm builds, and adds the
 * wasm binding of rolldown. Install scripts do not run. Source maps are dropped.
 * The snapshot cannot hold symlinks or executable bits, so it lists them, and `bootWebContainer` restores them.
 * It is encoded with msgpack directly: @webcontainer/snapshot runs out of memory on large trees
 * (https://github.com/stackblitz/webcontainer-core/issues/2187).
 * Creation requires a POSIX host (Linux, macOS, or WSL); Windows npm shims cannot be restored as POSIX bin links.
 */
export async function createNodeModulesSnapshot(options: CreateNodeModulesSnapshotOptions): Promise<NodeModulesSnapshot> {
  if (process.platform === "win32") throw webContainerErrorDiagnostics.WEB_CONTAINER_SNAPSHOT_POSIX_REQUIRED()
  const { dir } = options
  const modules = join(dir, "node_modules")
  const manifestPath = join(dir, "package.json")
  const lockPath = join(dir, "package-lock.json")
  const originalManifest = await readFile(manifestPath)
  const rawManifest: unknown = JSON.parse(originalManifest.toString("utf8"))
  const manifest: Manifest = v.parse(manifestSchema, rawManifest)
  const frozen = options.lockfile !== undefined && options.frozenLockfile !== false
  let aliases = options.lockfile === undefined ? {} : lockedAliases(options.lockfile)
  if (frozen && options.lockfile !== undefined) {
    for (const file of lockedFiles(options.lockfile)) {
      const found = await access(join(dir, file)).then(() => true, () => false)
      if (!found) throw webContainerErrorDiagnostics.WEB_CONTAINER_SNAPSHOT_LOCKFILE_MISMATCH({ file, wasm: false })
    }
  }
  try {
    if (options.lockfile !== undefined) await writeFile(lockPath, frozen ? options.lockfile : withoutFilePackages(options.lockfile))
    else await rm(lockPath, { force: true })

    let wasmTargets: WasmPackageTarget[] = []
    for (let round = 0; ; round++) {
      await writeFile(manifestPath, `${JSON.stringify({ ...manifest, dependencies: withoutAliases(manifest.dependencies), optionalDependencies: { ...withoutAliases(manifest.optionalDependencies), ...aliases } }, null, 2)}\n`)
      await rm(modules, { recursive: true, force: true })
      try {
        await run("npm", [frozen ? "ci" : "install", "--cpu=wasm32", "--include=optional", ...options.dev ? [] : ["--omit=dev"], ...npmFlags], { cwd: dir, maxBuffer: 64 * 2 ** 20 })
      }
      catch (error) {
        if (frozen && error instanceof Error && "stderr" in error && typeof error.stderr === "string"
          && error.stderr.includes("code EUSAGE")
          && error.stderr.includes("`npm ci` can only install packages when your package.json and package-lock.json or npm-shrinkwrap.json are in sync.")) {
          throw webContainerErrorDiagnostics.WEB_CONTAINER_SNAPSHOT_LOCKFILE_MISMATCH({ cause: error, wasm: false })
        }
        throw error
      }
      const scanned = await neededAliases(modules)
      wasmTargets = scanned.targets
      if (sameRecord(scanned.needed, aliases)) break
      if (frozen) throw webContainerErrorDiagnostics.WEB_CONTAINER_SNAPSHOT_LOCKFILE_MISMATCH({ wasm: true })
      invariant(round <= 1, "the second install pins every wasm alias, so the wasm builds settle on one set of versions")
      aliases = scanned.needed
    }

    for (const { path, target, version, wasm } of wasmTargets) {
      const alias = join(modules, aliasName(target, version))
      const destination = wasm ? path : join(path, "node_modules", target)
      if (wasm) await rm(path, { recursive: true, force: true })
      await cp(alias, destination, { recursive: true, verbatimSymlinks: true })
    }
    for (const alias of Object.keys(aliases)) await rm(join(modules, alias), { recursive: true, force: true })

    const links: SnapshotLinks = { links: [], executables: [] }
    const tree = await readTree(dir, modules, links)
    tree[snapshotLinksFile] = { f: { c: new TextEncoder().encode(JSON.stringify(links)) } }
    return { snapshot: encode({ d: { node_modules: { d: tree } } }), lockfile: withoutTarballIntegrity(await readFile(lockPath, "utf8")) }
  }
  finally {
    await writeFile(manifestPath, originalManifest)
  }
}

interface Manifest {
  dependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  [field: string]: unknown
}



interface WasmPackageTarget {
  path: string
  target: string
  version: string
  wasm: boolean
}

async function neededAliases(modules: string): Promise<{ needed: Record<string, string>, targets: WasmPackageTarget[] }> {
  const needed: Record<string, string> = {}
  const matched = (await packageDirs(modules)).flatMap(({ name, path }) => {
    const wasm = wasmBuilds.get(name)
    const target = wasm ?? wasmBindings.get(name)
    return target ? [{ path, target, wasm: Boolean(wasm) }] : []
  })
  const targets = await Promise.all(matched.map(async (item) => {
    const version = await packageVersion(item.path)
    return { ...item, version }
  }))
  for (const item of targets) needed[aliasName(item.target, item.version)] = `npm:${item.target}@${item.version}`
  return { needed, targets }
}


/**
 * Compresses a snapshot with gzip and splits it into parts of at most `partBytes`, for hosts that limit the size of a
 * static file, such as the 25 MiB of Cloudflare Workers assets. `fetchSnapshot` joins the parts again.
 */
export function packSnapshot(data: Uint8Array, options: { partBytes?: number } = {}): Uint8Array[] {
  const partBytes = options.partBytes ?? 20 * 2 ** 20
  if (!Number.isSafeInteger(partBytes) || partBytes <= 0) throw webContainerErrorDiagnostics.WEB_CONTAINER_SNAPSHOT_PART_BYTES_INVALID()
  const compressed = gzipSync(data, { level: 9 })
  const parts: Uint8Array[] = []
  for (let offset = 0; offset < compressed.byteLength; offset += partBytes) parts.push(compressed.subarray(offset, offset + partBytes))
  return parts
}

async function packageVersion(path: string): Promise<string> {
  const manifest: unknown = JSON.parse(await readFile(join(path, "package.json"), "utf8"))
  const version = manifest && typeof manifest === "object" && "version" in manifest ? manifest.version : undefined
  invariant(typeof version === "string", `npm writes a version into every installed package.json, but ${path}/package.json has none`)
  return version
}

async function packageDirs(modules: string): Promise<{ name: string, path: string }[]> {
  const entries = await readdir(modules, { withFileTypes: true }).catch((error) => {
    if (error.code === "ENOENT") return []
    throw error
  })
  const groups = await Promise.all(entries.map(async (entry) => {
    if (!entry.isDirectory() || entry.name.startsWith(".")) return []
    const path = join(modules, entry.name)
    const packages = entry.name.startsWith("@")
      ? (await readdir(path, { withFileTypes: true })).filter(scoped => scoped.isDirectory()).map(scoped => ({ name: `${entry.name}/${scoped.name}`, path: join(path, scoped.name) }))
      : [{ name: entry.name, path }]
    const children = await Promise.all(packages.map(item => packageDirs(join(item.path, "node_modules"))))
    return packages.flatMap((item, index) => [item, ...children[index]!])
  }))
  return groups.flat()
}
