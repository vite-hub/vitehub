import { readFile } from "node:fs/promises"
import { isAbsolute, relative, resolve } from "node:path"
import { gzipSync } from "node:zlib"
import * as v from "valibot"

import { normalizeSourcePath } from "../core/path.ts"
import { collectGlobFiles, globFilePath, resolveGlobInput } from "../sources/glob.ts"
import { createPathMatcher } from "../sources/path.ts"

import type { ViteDevServer } from "vite"
import type { GlobInput } from "../sources/glob.ts"

/** Prefix of the generated modules' ids. `\0` keeps other plugins from resolving or transforming them. */
export const BUNDLED_GLOB_ID = "\0vitehub-source-glob:"
/** Matches those ids, for Rolldown's hook filters. */
export const BUNDLED_GLOB_ID_PATTERN = /^\0vitehub-source-glob:/

interface Node {
  type: string
  start: number
  end: number
  [key: string]: unknown
}

export interface GlobCall {
  start: number
  end: number
  /** The call's options, or undefined when they are not literals and the files stay on disk. */
  input?: GlobInput
  /** Where `files()` comes from: the module the app imported `glob` from (`vite-hub/source`, say). */
  filesModule: string
}

const GLOB_MODULE = /^(?:@vite-hub|vite-hub)\/source$/
const OPTION_KEYS = new Set(["cwd", "dot", "followSymlinks", "ignore", "include", "keyCache", "prefix"])

function isNode(value: unknown): value is Node {
  return typeof value === "object" && value !== null && typeof (value as Node).type === "string"
}

function walk(node: Node, visit: (node: Node) => void) {
  visit(node)
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) value.forEach(child => isNode(child) && walk(child, visit))
    else if (isNode(value)) walk(value, visit)
  }
}

function literal(node: Node | undefined): unknown {
  if (!node) return undefined
  if (node.type === "Literal") return node.value
  if (node.type === "TemplateLiteral" && (node.expressions as Node[]).length === 0) return ((node.quasis as Node[])[0]!.value as { cooked: string }).cooked
  if (node.type === "ArrayExpression") {
    const items = (node.elements as (Node | null)[]).map(element => (element ? literal(element) : undefined))
    return items.every(item => typeof item === "string") ? items : undefined
  }
  return undefined
}

function globInput(node: Node | undefined): GlobInput | undefined {
  const value = literal(node)
  if (typeof value === "string") return value
  if (node?.type !== "ObjectExpression") return undefined
  const options: Record<string, unknown> = {}
  for (const property of node.properties as Node[]) {
    if (property.type !== "Property" || property.computed || property.kind !== "init") return undefined
    const key = property.key as Node
    const name = key.type === "Identifier" ? key.name : key.value
    if (typeof name !== "string" || !OPTION_KEYS.has(name)) return undefined
    const option = literal(property.value as Node)
    if (option === undefined) return undefined
    options[name] = option
  }
  return typeof options.include === "string" || Array.isArray(options.include) ? options as unknown as GlobInput : undefined
}

/** Every `glob()` call in a module, by the names `glob` was imported under. */
export function findGlobCalls(program: Node): GlobCall[] {
  const imported = new Map<string, string>()
  for (const statement of program.body as Node[]) {
    if (statement.type !== "ImportDeclaration") continue
    const source = (statement.source as Node).value
    if (typeof source !== "string" || !GLOB_MODULE.test(source)) continue
    for (const specifier of statement.specifiers as Node[]) {
      const name = (specifier.imported as Node | undefined)?.name ?? (specifier.imported as Node | undefined)?.value
      if (specifier.type === "ImportSpecifier" && name === "glob") imported.set((specifier.local as Node).name as string, source)
    }
  }
  if (imported.size === 0) return []
  const calls: GlobCall[] = []
  walk(program, (node) => {
    if (node.type !== "CallExpression") return
    const callee = node.callee as Node
    const filesModule = callee.type === "Identifier" ? imported.get(callee.name as string) : undefined
    if (!filesModule) return
    const args = node.arguments as Node[]
    calls.push({ start: node.start, end: node.end, input: args.length === 1 ? globInput(args[0]) : undefined, filesModule })
  })
  return calls
}

/** In dev the files of a `glob()` stay on disk and are not modules, so reload the module with the call when one of them changes. */
export function createDevGlobReload(root: string, watcher: ViteDevServer["watcher"]) {
  const tracked = new Map<string, { environment: string, module: string, matches: ((file: string) => boolean)[] }>()
  return {
    track(environment: string, module: string, calls: GlobCall[]) {
      const key = `${environment}\0${module}`
      const matches: ((file: string) => boolean)[] = []
      for (const call of calls) {
        if (call.input === undefined) continue
        const { cwd = ".", dot = false, ignore = [], include } = resolveGlobInput(call.input)
        const directory = resolve(root, isAbsolute(cwd) ? cwd : normalizeSourcePath(cwd))
        const fromRoot = relative(root, directory).replaceAll("\\", "/")
        if (fromRoot === ".." || fromRoot.startsWith("../") || isAbsolute(fromRoot)) continue
        watcher.add(directory)
        const included = createPathMatcher(include, dot)
        const ignored = createPathMatcher(["**/.git/**", "**/node_modules/**", ...[ignore].flat()])
        matches.push((file) => {
          const path = relative(directory, file).replaceAll("\\", "/")
          return path !== ".." && !path.startsWith("../") && included(path) && !ignored(path)
        })
      }
      if (matches.length) tracked.set(key, { environment, module, matches })
      else tracked.delete(key)
    },
    reload(server: Pick<ViteDevServer, "environments">, file: string) {
      const affected = new Set<string>()
      for (const [key, { environment, module, matches }] of tracked) {
        if (module === file) tracked.delete(key)
        else if (matches.some(match => match(file))) affected.add(environment)
      }
      for (const environment of affected) server.environments[environment]?.hot.send({ type: "full-reload" })
    },
  }
}

/** The id of the module that holds what one call matches. */
export function bundledGlobId(call: GlobCall & { input: GlobInput }): string {
  return BUNDLED_GLOB_ID + encodeURIComponent(JSON.stringify({ filesModule: call.filesModule, input: call.input }))
}

/** The module with each call whose options are literals swapped for its bundled files. */
export function rewriteGlobCalls(code: string, calls: GlobCall[]): string {
  let output = code
  const imports: string[] = []
  const bundled = calls.filter((call): call is GlobCall & { input: GlobInput } => call.input !== undefined)
  bundled.forEach((call, index) => imports.push(`import __vitehubGlob${index} from ${JSON.stringify(bundledGlobId(call))};`))
  for (const [index, call] of [...bundled.entries()].reverse()) {
    output = output.slice(0, call.start) + `__vitehubGlob${index}` + output.slice(call.end)
  }
  return imports.length ? `${imports.join("\n")}\n${output}` : output
}

/** The files a call matches, read as glob() reads them, and the paths to watch. */
export async function collectBundledGlob(input: GlobInput, rootDir: string) {
  const options = resolveGlobInput(input)
  const { paths, keys } = await collectGlobFiles(rootDir, options)
  const entries: Record<string, Uint8Array> = {}
  const watched: string[] = []
  for (const key of keys) {
    const path = await globFilePath(key, paths, options.followSymlinks === true)
    if (!path) continue
    entries[key] = new Uint8Array(await readFile(path))
    watched.push(path)
  }
  return { entries, prefix: options.prefix, watched }
}

/**
 * The generated module: the matched files, served through files(). Their bytes are one gzip blob in base64, and each
 * key reads its range of the blob, which the server inflates on the first read. A host compiles a short string
 * instead of every file as JavaScript when the server starts. Cloudflare Workers compile every module of the bundle
 * when an isolate starts (https://github.com/cloudflare/workerd/issues/8442).
 */
export function renderBundledGlob(filesModule: string, entries: Record<string, Uint8Array>, prefix?: string): string {
  const lines: string[] = []
  let offset = 0
  for (const [key, bytes] of Object.entries(entries)) {
    lines.push(`  ${JSON.stringify(key)}: file(${offset}, ${offset + bytes.length}),`)
    offset += bytes.length
  }
  const packed = gzipSync(Buffer.concat(Object.values(entries)), { level: 9 }).toString("base64")
  return [
    `import { files } from ${JSON.stringify(filesModule)}`,
    `let unpacked`,
    `async function unpack(base64) {`,
    `  const zlib = globalThis.process?.getBuiltinModule?.("node:zlib")`,
    `  const buffer = globalThis.process?.getBuiltinModule?.("node:buffer")`,
    `  if (zlib && buffer) {`,
    `    const bytes = zlib.gunzipSync(buffer.Buffer.from(base64, "base64"))`,
    `    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)`,
    `  }`,
    `  const binary = atob(base64)`,
    `  const gzip = new Uint8Array(binary.length)`,
    `  for (let index = 0; index < binary.length; index++) gzip[index] = binary.charCodeAt(index)`,
    `  return new Uint8Array(await new Response(new Response(gzip).body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer())`,
    `}`,
    `const file = (start, end) => {`,
    `  const load = async () => (await (unpacked ??= unpack(${JSON.stringify(packed)}))).slice(start, end)`,
    `  return Object.defineProperty(load, Symbol.for("vitehub.source.bundled-file"), { value: load })`,
    `}`,
    `export default files({`,
    ...lines,
    `}${prefix ? `, { prefix: ${JSON.stringify(prefix)} }` : ""})`,
    ``,
  ].join("\n")
}

const globSourceOptionsSchema = v.object({
  cwd: v.optional(v.string()),
  dot: v.optional(v.boolean()),
  followSymlinks: v.optional(v.boolean()),
  ignore: v.optional(v.union([v.string(), v.array(v.string())])),
  include: v.union([v.string(), v.array(v.string())]),
  keyCache: v.optional(v.boolean()),
  prefix: v.optional(v.string()),
})

const bundledGlobPayloadSchema = v.object({
  filesModule: v.string(),
  input: v.union([v.string(), globSourceOptionsSchema]),
})

/** Loads a generated module by its id. */
export async function loadBundledGlob(id: string, rootDir: string): Promise<{ code: string, watched: string[] }> {
  const raw: unknown = JSON.parse(decodeURIComponent(id.slice(BUNDLED_GLOB_ID.length)))
  const { filesModule, input } = v.parse(bundledGlobPayloadSchema, raw)
  const { entries, prefix, watched } = await collectBundledGlob(input, rootDir)
  return { code: renderBundledGlob(filesModule, entries, prefix), watched }
}
