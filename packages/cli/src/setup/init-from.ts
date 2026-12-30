import { Buffer } from "node:buffer"
import { existsSync } from "node:fs"
import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"

import { isLoopbackHostname } from "@vite-hub/internal/loopback"
import { decodePlaygroundDiff, isProjectPath, readPlaygroundHash, readZipFiles, workspacePageSlug } from "@vite-hub/internal/playground"
import { basename, dirname, extname, join, resolve, sep } from "pathe"
import * as v from "valibot"

import { cliErrorDiagnostics } from "../error-diagnostics.ts"
import { setupExitCodes, setupFailure } from "./envelope.ts"

import type { ViteHubCliContext } from "@vite-hub/internal/cli"
import type { PlaygroundDiff } from "@vite-hub/internal/playground"

const maxFiles = 500
const maxTotalBytes = 20 * 2 ** 20
const maxManifestBytes = 8 * 2 ** 20
const maxZipBytes = 20 * 2 ** 20
const maxPathDepth = 16
const maxDirectories = 200
const maxRedirects = 5
const fetchTimeoutMs = 15_000
const trustedAutoInstallOrigins = new Set(["https://vitehub.dev", "https://www.vitehub.dev"])

const manifestSchema = v.object({
  assets: v.optional(v.record(v.string(), v.string())),
  files: v.record(v.string(), v.string()),
  schemaVersion: v.literal(1),
})

const indexSchema = v.object({
  defaultExample: v.string(),
  schemaVersion: v.literal(1),
})

/** The files that `vitehub init --from` writes, and how they differ from the trusted base. */
export interface FromProject {
  /** Text files by project-relative path. */
  files: Record<string, string>
  /** Binary files by project-relative path. */
  assets: Record<string, Uint8Array>
  source: "url" | "zip"
  /** The example id of a URL source. */
  example?: string
  /** Paths of the share link that replace a file of the example. */
  edited: string[]
  /** Paths of the share link that the example does not have. */
  added: string[]
  /** Paths of the example that the share link deletes. */
  removed: string[]
  /** Why `init` does not run the package manager automatically for this source. */
  installSkippedReason?: string
  /** Whether the share link changed the `name` of `package.json`. */
  nameEdited: boolean
}

function failed(from: string, reason: string): Error {
  return setupFailure(cliErrorDiagnostics.SETUP_INIT_FROM_INVALID({ from, reason }), setupExitCodes.error)
}

const urlScheme = /^[a-z][a-z0-9+.-]+:/i

/** Whether `--from` names a URL (any scheme) and not a file path. A one letter scheme is a Windows drive. */
export function isFromUrl(from: string): boolean {
  return urlScheme.test(from)
}

function parsePageUrl(from: string): URL {
  let url: URL
  try {
    url = new URL(from)
  }
  catch {
    throw failed(from, "It is not a valid URL.")
  }
  const local = isLoopbackHostname(url.hostname)
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) throw failed(from, `The scheme ${url.protocol} is not allowed. Use https:, or http: on localhost.`)
  return url
}

/** The folder that a prompt offers: the example id of a URL, or the stem of a zip. */
export function defaultFromDir(from: string): string {
  const fallback = "vitehub-app"
  if (!isFromUrl(from)) return basename(from, extname(from)) || fallback
  try {
    const url = new URL(from)
    const named = url.searchParams.get("example") ?? url.searchParams.get("template")
    if (named) return named
    const stem = basename(url.pathname.replace(/\/$/, ""), ".json")
    return stem.split("--").at(-1) || fallback
  }
  catch {
    return fallback
  }
}

async function readLimited(response: Response, limit: number, from: string): Promise<Uint8Array> {
  const length = Number(response.headers.get("content-length"))
  if (Number.isFinite(length) && length > limit) throw failed(from, "The response is too big.")
  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.length > limit) throw failed(from, "The response is too big.")
    return bytes
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    size += chunk.value.byteLength
    if (size > limit) {
      await reader.cancel()
      throw failed(from, "The response is too big.")
    }
    chunks.push(chunk.value)
  }
  return Buffer.concat(chunks)
}

const notFound = Symbol("manifest not found")

async function fetchJson(start: URL, from: string, context: Pick<ViteHubCliContext, "fetch">, probe = false): Promise<unknown> {
  const doFetch = context.fetch ?? fetch
  let url = start
  for (let hop = 0; ; hop++) {
    let response: Response
    try {
      response = await doFetch(url, { redirect: "manual", signal: AbortSignal.timeout(fetchTimeoutMs) })
    }
    catch (error: unknown) {
      throw failed(from, `Could not fetch ${url.href}: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location")
      await response.body?.cancel()
      if (!location) throw failed(from, `${url.href} redirects without a location.`)
      const next = new URL(location, url)
      if (next.origin !== start.origin) throw failed(from, `${url.href} redirects to another origin, ${next.origin}. ViteHub follows redirects on the same origin only.`)
      if (hop >= maxRedirects) throw failed(from, `${start.href} redirects more than ${maxRedirects} times.`)
      url = next
      continue
    }
    if (!response.ok) {
      await response.body?.cancel()
      if (probe && response.status === 404) return notFound
      throw failed(from, `${url.href} answered ${response.status}.`)
    }
    try {
      return JSON.parse(new TextDecoder().decode(await readLimited(response, maxManifestBytes, from)))
    }
    catch (error: unknown) {
      throw failed(from, `${url.href} is not a usable manifest: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}

function parseManifest(data: unknown, url: URL, from: string): v.InferOutput<typeof manifestSchema> {
  const result = v.safeParse(manifestSchema, data)
  if (!result.success) throw failed(from, `${url.href} is not a project manifest: ${result.issues[0]?.message ?? "invalid"}.`)
  return result.output
}

function isPrivateName(name: string): boolean {
  if (name === ".env.example") return false
  return name === ".env" || name.startsWith(".env.") || name.startsWith(".dev.vars") || name === ".npmrc" || name === ".netrc" || /\.(?:pem|key|p12|pfx)$/.test(name)
}

const shareEditsInstallReason = "This share link modifies files from the base example, so dependencies were not installed automatically. Inspect the files, then run the install command yourself."
const thirdPartyOriginInstallReason = "Projects from third-party hosts are not installed automatically. Inspect the files, then run the install command yourself."
const zipInstallReason = "Local zip archives are not installed automatically. Inspect the files, then run the install command yourself."

function assertSafePath(path: string, from: string): void {
  const segments = path.split("/")
  if (!isProjectPath(path)) throw failed(from, `The path ${JSON.stringify(path)} is not inside the project.`)
  if (segments.length > maxPathDepth) throw failed(from, `The path ${JSON.stringify(path)} is deeper than ${maxPathDepth} levels.`)
  if (segments.some(segment => segment.toLowerCase() === ".git")) throw failed(from, `The path ${JSON.stringify(path)} is inside .git.`)
  if (isPrivateName(segments.at(-1)!.toLowerCase()) || isPrivateName(segments.at(-1)!)) throw failed(from, `The path ${JSON.stringify(path)} is a private file. ViteHub never writes secrets from a link.`)
}

const base64Pattern = /^[A-Za-z0-9+/]*={0,2}$/

function checkProject(project: Pick<FromProject, "files" | "assets">, from: string): void {
  const paths = [...Object.keys(project.files), ...Object.keys(project.assets)]
  if (paths.length > maxFiles) throw failed(from, `The project has ${paths.length} files. The most is ${maxFiles}.`)
  const seen = new Set<string>()
  const dirs = new Set<string>()
  for (const path of paths) {
    assertSafePath(path, from)
    const folded = path.toLowerCase()
    if (seen.has(folded)) throw failed(from, `Two paths collide on case-insensitive filesystems: ${JSON.stringify(path)}.`)
    seen.add(folded)
    const segments = folded.split("/")
    for (let depth = 1; depth < segments.length; depth++) dirs.add(segments.slice(0, depth).join("/"))
  }
  if (dirs.size > maxDirectories) throw failed(from, `The project creates ${dirs.size} folders. The most is ${maxDirectories}.`)
  for (const path of seen) {
    if (dirs.has(path)) throw failed(from, `The path ${JSON.stringify(path)} is both a file and a folder.`)
  }
  let total = 0
  for (const text of Object.values(project.files)) total += Buffer.byteLength(text)
  for (const bytes of Object.values(project.assets)) total += bytes.length
  if (total > maxTotalBytes) throw failed(from, `The project is ${total} bytes. The most is ${maxTotalBytes}.`)
  if (!Object.hasOwn(project.files, "package.json")) throw failed(from, "The project has no package.json.")
}

function readName(manifest: string | undefined): string | undefined {
  if (manifest === undefined) return undefined
  try {
    const parsed: unknown = JSON.parse(manifest)
    const result = v.safeParse(v.object({ name: v.optional(v.string()) }), parsed)
    return result.success ? result.output.name : undefined
  }
  catch {
    return undefined
  }
}

async function readCode(url: URL, from: string): Promise<PlaygroundDiff | undefined> {
  const code = readPlaygroundHash(url.hash)
  if (code === undefined) return undefined
  const diff = await decodePlaygroundDiff(code)
  if (!diff) throw failed(from, "The #code of the link is damaged, too big, or has an unsafe path. Nothing was written.")
  return diff
}

function assertExampleId(id: string, from: string) {
  if (!/^[\w.-]+$/.test(id)) throw failed(from, `The example id ${JSON.stringify(id)} is not valid.`)
}

async function locateManifest(url: URL, from: string, example: string | undefined, context: Pick<ViteHubCliContext, "fetch">) {
  if (url.pathname.endsWith(".json")) return { manifestUrl: url, data: await fetchJson(url, from, context) }
  if (example !== undefined) assertExampleId(example, from)
  const parts = url.pathname.split("/").filter(Boolean)
  for (let split = 0; split <= parts.length; split++) {
    const base = parts.slice(0, split).join("/")
    const projects = new URL(`${base ? `/${base}` : ""}/_tutorials/projects/`, url.origin)
    const slug = workspacePageSlug(parts.slice(split).join("/"))
    const candidate = new URL(`${slug}${example === undefined ? "" : `--${example}`}.json`, projects)
    const data = await fetchJson(candidate, from, context, true)
    if (data === notFound) continue
    if (example !== undefined) return { manifestUrl: candidate, data }
    const index = v.safeParse(indexSchema, data)
    if (!index.success) throw failed(from, `The example list of ${slug} is not valid.`)
    const id = index.output.defaultExample
    assertExampleId(id, from)
    const manifestUrl = new URL(`${slug}--${id}.json`, projects)
    return { manifestUrl, data: await fetchJson(manifestUrl, from, context) }
  }
  throw failed(from, "The project manifest answered 404 at every possible app base.")
}

async function fromUrl(from: string, context: Pick<ViteHubCliContext, "fetch">): Promise<FromProject> {
  const url = parsePageUrl(from)
  const diff = await readCode(url, from)
  const { manifestUrl, data } = await locateManifest(url, from, url.searchParams.get("example") ?? url.searchParams.get("template") ?? diff?.template, context)
  const manifest = parseManifest(data, manifestUrl, from)
  const files: Record<string, string> = { ...manifest.files }
  const assets: Record<string, Uint8Array> = {}
  for (const [path, data] of Object.entries(manifest.assets ?? {})) {
    if (!base64Pattern.test(data)) throw failed(from, `The asset ${JSON.stringify(path)} is not base64.`)
    assets[path] = Buffer.from(data, "base64")
  }
  for (const path of [...Object.keys(manifest.files), ...Object.keys(manifest.assets ?? {})]) assertSafePath(path, from)
  const edited: string[] = []
  const added: string[] = []
  const removed: string[] = []
  for (const [path, text] of Object.entries(diff?.files ?? {})) {
    assertSafePath(path, from)
    if (!Object.hasOwn(manifest.files, path) && !Object.hasOwn(assets, path)) added.push(path)
    else if (manifest.files[path] !== text) edited.push(path)
    files[path] = text
    delete assets[path]
  }
  for (const path of diff?.deleted ?? []) {
    assertSafePath(path, from)
    if (Object.hasOwn(files, path) || Object.hasOwn(assets, path)) removed.push(path)
    delete files[path]
    delete assets[path]
  }
  const baseManifest = manifest.files["package.json"]
  const hasEdits = edited.length > 0 || added.length > 0 || removed.length > 0
  const installSkippedReason = hasEdits
    ? shareEditsInstallReason
    : !trustedAutoInstallOrigins.has(url.origin)
        ? thirdPartyOriginInstallReason
        : undefined
  const project: FromProject = {
    added,
    assets,
    edited,
    files,
    ...(installSkippedReason === undefined ? {} : { installSkippedReason }),
    nameEdited: readName(files["package.json"]) !== readName(baseManifest),
    removed,
    source: "url",
  }
  const example = basename(manifestUrl.pathname, ".json").split("--").slice(1).join("--")
  if (example) project.example = example
  checkProject(project, from)
  return project
}

async function fromZip(from: string, context: Pick<ViteHubCliContext, "rootDir">): Promise<FromProject> {
  const file = resolve(context.rootDir, from)
  if (!existsSync(file)) throw failed(from, `The file ${file} does not exist.`)
  const info = await stat(file)
  if (!info.isFile()) throw failed(from, `${file} is not a file.`)
  if (info.size > maxZipBytes) throw failed(from, `The zip is ${info.size} bytes. The most is ${maxZipBytes}.`)
  let entries: Record<string, Uint8Array>
  try {
    entries = await readZipFiles(await readFile(file), { fileBytes: maxTotalBytes, files: maxFiles, totalBytes: maxTotalBytes })
  }
  catch (error: unknown) {
    throw failed(from, error instanceof Error ? error.message : String(error))
  }
  const paths = Object.keys(entries)
  const folder = paths[0]?.split("/")[0]
  if (folder && Object.hasOwn(entries, `${folder}/package.json`) && paths.every(path => path.startsWith(`${folder}/`))) {
    assertSafePath(folder, from)
    entries = Object.fromEntries(Object.entries(entries).map(([path, bytes]) => [path.slice(folder.length + 1), bytes]))
  }
  const { "package.json": packageBytes, ...assets } = entries
  if (!packageBytes) throw failed(from, "The project has no package.json.")
  let packageJson: string
  try {
    packageJson = new TextDecoder("utf-8", { fatal: true }).decode(packageBytes)
  }
  catch {
    throw failed(from, "package.json is not UTF-8.")
  }
  const project: FromProject = { added: [], assets, edited: [], files: { "package.json": packageJson }, installSkippedReason: zipInstallReason, nameEdited: false, removed: [], source: "zip" }
  checkProject(project, from)
  return project
}

/** Reads the project of `--from`: a playground page URL, a manifest URL, or a local `.zip`. Writes nothing. */
export function readFromProject(from: string, context: Pick<ViteHubCliContext, "fetch" | "rootDir">): Promise<FromProject> {
  return isFromUrl(from) ? fromUrl(from, context) : fromZip(from, context)
}

/**
 * Writes the project to a staging folder, names the package, then copies it into `root` and never overwrites a file.
 * `root` must be empty or missing.
 */
export async function writeFromProject(project: FromProject, root: string, packageName: string): Promise<void> {
  const work = await mkdtemp(join(tmpdir(), "vitehub-from-"))
  try {
    const stage = join(work, "app")
    await mkdir(stage)
    const inside = (base: string, path: string): string => {
      const target = resolve(base, path)
      if (!target.startsWith(`${resolve(base)}${sep}`)) throw failed(root, `The path ${path} leaves the project.`)
      return target
    }
    const put = async (path: string, data: string | Uint8Array): Promise<void> => {
      const target = inside(stage, path)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, data)
    }
    for (const [path, text] of Object.entries(project.files)) {
      if (path === "package.json" && !project.nameEdited) {
        const manifest: unknown = JSON.parse(text)
        if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) throw failed(root, "package.json is not an object.")
        await put(path, `${JSON.stringify({ ...manifest, name: packageName }, null, 2)}\n`)
      }
      else {
        await put(path, text)
      }
    }
    for (const [path, bytes] of Object.entries(project.assets)) await put(path, bytes)
    await mkdir(root, { recursive: true })
    for (const entry of await readdir(stage)) await cp(inside(stage, entry), inside(root, entry), { errorOnExist: true, force: false, recursive: true })
  }
  finally {
    await rm(work, { force: true, recursive: true })
  }
}
