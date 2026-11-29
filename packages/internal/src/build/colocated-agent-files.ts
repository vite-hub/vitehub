import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { cp, mkdir } from "node:fs/promises"
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path"

import { Minimatch } from "minimatch"

import { argumentExpression, dynamic, findCalls, scanModule, staticValue } from "./scan-module.ts"

export function flatAgentProjectSourceRoot(handler: string, serverDir: string | undefined, projectRoot: string | undefined): string | undefined {
  if (!serverDir || !projectRoot) return
  const path = relative(resolve(serverDir, "agents"), handler)
  if (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`)) return resolve(projectRoot)
}

export function resolveColocatedAgentWorkspaceRoot(handler: string): string | undefined {
  const directory = join(dirname(handler), "workspace")
  return existsSync(directory) && statSync(directory).isDirectory() ? directory : undefined
}

export function resolveDiscoveredAgentSourceRoot(definition: { handler: string, sourceRootDir?: string }) {
  const colocatedRoot = resolveColocatedAgentWorkspaceRoot(definition.handler)
  return {
    sourceRootDir: colocatedRoot ?? definition.sourceRootDir ?? dirname(definition.handler),
    projectSourceRoot: !colocatedRoot && definition.sourceRootDir !== undefined,
  }
}

const localSourceModule = /^(?:@vite-hub|vite-hub)\/source$/

interface LiteralLocalSource {
  /** The file, or the `glob()` folder, relative to the Source root. */
  path: string
  dot?: boolean
  ignore?: string[]
  include?: string[]
}

function stringList(value: unknown): string[] | undefined {
  if (typeof value === "string") return [value]
  if (Array.isArray(value) && value.every(item => typeof item === "string")) return value
}

/** The local Sources that an Agent file names with literal `file()` and `glob()` options from `vite-hub/source`. */
function literalLocalSources(handler: string): LiteralLocalSource[] {
  const module = scanModule(readFileSync(handler, "utf8"), handler)
  const helpers = new Map<string, "file" | "glob">()
  for (const statement of module.program.body) {
    if (statement.type !== "ImportDeclaration" || statement.importKind === "type" || !localSourceModule.test(String(statement.source.value))) continue
    for (const specifier of statement.specifiers) {
      if (specifier.type !== "ImportSpecifier" || specifier.importKind === "type") continue
      const name = specifier.imported.type === "Identifier" ? specifier.imported.name : specifier.imported.value
      if (name === "file" || name === "glob") helpers.set(specifier.local.name, name)
    }
  }
  return findCalls(module, helpers.keys()).flatMap((call): LiteralLocalSource[] => {
    const argument = argumentExpression(call.arguments[0])
    const input = argument ? staticValue(argument) : undefined
    if (input === dynamic || input === undefined || input === null) return []
    if (call.callee.type !== "Identifier") return []
    if (helpers.get(call.callee.name) === "file") {
      const path = typeof input === "string" ? input : typeof input === "object" && !Array.isArray(input) ? input.path : undefined
      return typeof path === "string" ? [{ path }] : []
    }
    if (typeof input === "string") {
      // The same split as `glob()`: the folders before the first wildcard are its folder.
      const parts = input.replaceAll("\\", "/").replace(/^\.\//, "").split("/").filter(Boolean)
      const wild = parts.findIndex(part => /[*?[\]{}()!]/.test(part))
      return wild === -1
        ? [{ path: parts.join("/") || "." }]
        : [{ include: [parts.slice(wild).join("/")], path: parts.slice(0, wild).join("/") || "." }]
    }
    if (typeof input !== "object" || Array.isArray(input)) return []
    const include = stringList(input.include)
    if (!include) return []
    return [{
      dot: input.dot === true,
      ignore: stringList(input.ignore),
      include,
      path: typeof input.cwd === "string" ? input.cwd : ".",
    }]
  })
}

function contains(root: string, path: string): boolean {
  const nested = relative(root, path)
  return !isAbsolute(nested) && nested !== ".." && !nested.startsWith(`..${sep}`)
}

/** The folder that holds the snapshot of a flat Agent's local Sources inside a retained build tree. */
export function flatAgentSourceSnapshotDir(retainedRoot: string, product: string, handler: string, projectRoot: string): string {
  const name = contains(projectRoot, handler) ? relative(projectRoot, handler) : basename(handler)
  return join(retainedRoot, ".vitehub", product, "agent-sources", name.replace(/\.(?:c|m)?[jt]s$/i, ""))
}

const localSecretFile = /^(?:\.env|\.dev\.vars)(?:\..*)?$/

function skippedSourceEntry(name: string): boolean {
  return name === "node_modules" || name === ".git" || localSecretFile.test(name)
}

/** The files below `folder` that the `glob()` patterns match, as `glob()` keys them. */
function matchedGlobFiles(folder: string, source: LiteralLocalSource & { include: string[] }): string[] {
  const include = source.include.map(pattern => new Minimatch(pattern.replaceAll("\\", "/"), { dot: source.dot }))
  const ignore = (source.ignore ?? []).map(pattern => new Minimatch(pattern.replaceAll("\\", "/"), { dot: true }))
  const files: string[] = []
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (skippedSourceEntry(entry.name)) continue
      const path = join(directory, entry.name)
      if (entry.isDirectory()) visit(path)
      if (!entry.isFile()) continue
      const key = relative(folder, path).split(sep).join("/")
      if (include.some(pattern => pattern.match(key)) && !ignore.some(pattern => pattern.match(key))) files.push(path)
    }
  }
  visit(folder)
  return files
}

/**
 * Copies the local Sources that a flat Agent names with literal `file()` and `glob()` options into `targetDir`, at
 * their paths under `projectRoot`. A deployment uses this folder as the Agent's Source root, so it ships these files
 * and not the whole project. A Source with computed options is not copied: it cannot read local files after deploy.
 */
export async function snapshotFlatAgentSources(handler: string, projectRoot: string, targetDir: string): Promise<void> {
  await mkdir(targetDir, { recursive: true })
  for (const source of literalLocalSources(handler)) {
    const from = resolve(projectRoot, source.path)
    if (!contains(projectRoot, from) || !existsSync(from)) continue
    const paths = source.include && statSync(from).isDirectory() ? matchedGlobFiles(from, { ...source, include: source.include }) : [from]
    for (const path of paths) {
      await cp(path, resolve(targetDir, relative(projectRoot, path)), { filter: entry => !skippedSourceEntry(basename(entry)), recursive: true })
    }
  }
}

interface EncodedColocatedAgentFile {
  content: string
  encoding: "base64"
}

function isFolderAgentEntry(file: string): boolean {
  if (!/^(?:agent|index)\.(?:c|m)?[jt]s$/i.test(basename(file))) return false
  return !(basename(file).toLowerCase().startsWith("agent.")
    && basename(dirname(file)) === "agents"
    && basename(dirname(dirname(file))) === "server")
}

function colocatedAgentFilesRoot(handler: string, directoryName: string): string | undefined {
  if (!isFolderAgentEntry(handler)) return
  const root = join(dirname(handler), directoryName)
  return existsSync(root) ? root : undefined
}

export function resolveColocatedAgentFilesRoot(handler: string, directoryName: string): string | undefined {
  const root = colocatedAgentFilesRoot(handler, directoryName)
  return root && statSync(root).isDirectory() ? root : undefined
}

export function readColocatedAgentFiles(
  handler: string,
  directoryName: string,
): Record<string, EncodedColocatedAgentFile> | undefined {
  const root = colocatedAgentFilesRoot(handler, directoryName)
  if (!root) return
  const rootStats = statSync(root)
  if (!rootStats.isDirectory()) return

  const files: Record<string, EncodedColocatedAgentFile> = {}
  const visit = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))) {
      const file = join(directory, entry.name)
      const target = relative(root, file).replace(/\\/g, "/")
      if (entry.isDirectory()) {
        visit(file)
        continue
      }
      if (!entry.isFile()) continue

      const content = readFileSync(file)
      files[target] = {
        content: content.toString("base64"),
        encoding: "base64",
      }
    }
  }

  visit(root)
  return Object.keys(files).length ? files : undefined
}
