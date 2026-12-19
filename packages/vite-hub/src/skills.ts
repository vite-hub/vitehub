import { revisionControl, skillRevisions } from "./skills/revisions.ts"
import { defineErrors } from "@vite-hub/runtime"
import { files as sourceFiles } from "@vite-hub/source/internal/files"
import { parseYAML } from "confbox/yaml"

import type { MaybePromise, Result } from "@vite-hub/runtime"
import type { FileSource, SourceContext } from "@vite-hub/source"

const skillErrors = /*#__PURE__*/ defineErrors({
  docs: "https://vitehub.dev/docs/development/diagnostics",
  codes: {
    // Definition errors. `defineSkill()` and `defineSkills()` throw them.
    SKILL_FILE_MISSING: {
      why: ({ root }: { root: string }) => `The skill${root ? ` in ${JSON.stringify(root)}` : ""} has no \`SKILL.md\`.`,
      fix: "Add a `SKILL.md` file with `name` and `description` in its frontmatter.",
    },
    SKILL_INVALID_CACHE: {
      why: ({ cache }: { cache: unknown }) => `The cache of skillsMcp() is ${JSON.stringify(cache)}, but MCP clients take only a \`ttlMs\` of 0 or more whole milliseconds and a \`cacheScope\` of "public" or "private".`,
      fix: "Pass `skillsMcp(skills, { cache: { ttlMs: 300_000, cacheScope: \"public\" } })`, or leave out `cache` to keep the results private and uncached.",
    },
    SKILL_INVALID_FRONTMATTER: {
      why: ({ problem }: { problem: string }) => `The frontmatter of \`SKILL.md\` is not valid: ${problem}`,
      fix: "Start `SKILL.md` with `---`, a `name` of lowercase letters, digits, and single hyphens (at most 64 characters) that matches the folder, a `description`, and `---`.",
    },
    SKILL_INVALID_PATH: {
      why: ({ path }: { path: string }) => `The skill file path ${JSON.stringify(path)} is not a relative path inside the skill, or is too long for a skill archive.`,
      fix: "Use paths such as `SKILL.md` or `references/api.md`, without `..`, `.`, empty segments, a leading `/`, or `\\`. Keep the part after the last `/` at most 100 bytes, and split a longer path at a `/` with at most 155 bytes before it.",
    },
    SKILL_DUPLICATE_NAME: {
      why: ({ name }: { name: string }) => `Two skills are named ${JSON.stringify(name)}.`,
      fix: "Give each skill a unique `name` in its frontmatter and folder.",
    },

    // Runtime errors. `skillsMcp()` returns them as `[error, undefined]`.
    SKILL_NOT_FOUND: {
      why: ({ uri }: { uri: string }) => `No skill or skill file at ${uri}.`,
      fix: "Read `skills/list` or `resources/list` for the current URIs, or run `vitehub served-skills list` for the names. A skill that the list function leaves out is not readable.",
    },
    SKILL_REVISION_MISMATCH: {
      why: ({ name, revision }: { name: string, revision: string }) => `The loader for skill ${JSON.stringify(name)} did not return revision ${JSON.stringify(revision)}.`,
      fix: "Load the requested revision and return the revision from the response with its files.",
    },
    SKILL_SETTINGS_UNAVAILABLE: {
      why: ({ action }: { action: "read" | "write" }) => `The skill settings store failed to ${action} which skills are off.`,
      fix: "Check the store that `skillSettings()` got, such as the KV binding of the app, and try again. The error cause has the store error.",
    },
  },
})

/** The codes of `vite-hub/skills`. Each has a row in the Errors table of https://vitehub.dev/docs/console/skills. */
export type SkillErrorCode = "SKILL_DUPLICATE_NAME" | "SKILL_FILE_MISSING" | "SKILL_INVALID_CACHE" | "SKILL_INVALID_FRONTMATTER" | "SKILL_INVALID_PATH" | "SKILL_NOT_FOUND" | "SKILL_REVISION_INVALID" | "SKILL_REVISION_MISMATCH" | "SKILL_SETTINGS_UNAVAILABLE"

/** One file of a skill. */
export interface SkillFile {
  /** Path inside the skill folder, such as `SKILL.md` or `references/api.md`. */
  readonly path: string
  readonly mimeType: string
  readonly bytes: Uint8Array<ArrayBuffer>
  /** Text supplied as a string, or decoded from UTF-8 bytes for a `SKILL.md`. */
  readonly text: string | undefined
}

/** An Agent Skill: a `SKILL.md` with `name` and `description` frontmatter, and the files next to it. */
export interface Skill {
  readonly name: string
  /** MCP directory path, such as `release/nested`. Defaults to `name` for custom skills. */
  readonly path?: string
  readonly description: string
  /** Every field of the `SKILL.md` frontmatter. */
  readonly frontmatter: Readonly<Record<string, unknown>>
  /** `SKILL.md` first, then the other files by path. */
  readonly files: readonly SkillFile[]
}

/** Files by path. A string is UTF-8 text, such as a `?raw` import. */
export type SkillFiles = Readonly<Record<string, string | Uint8Array>>

/** The skills to serve, or a function that returns the current ones on each request. */
export type SkillList<TSkill extends Skill = Skill> = readonly TSkill[] | (() => readonly TSkill[] | Promise<readonly TSkill[]>)

const skillFile = "SKILL.md"
const namePattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const encoder = new TextEncoder()
const decoder = new TextDecoder()
const markdownDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })

const mimeTypes: Readonly<Record<string, string>> = {
  css: "text/css",
  csv: "text/csv",
  gif: "image/gif",
  html: "text/html",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  js: "text/javascript",
  json: "application/json",
  md: "text/markdown",
  mjs: "text/javascript",
  pdf: "application/pdf",
  png: "image/png",
  svg: "image/svg+xml",
  txt: "text/plain",
  webp: "image/webp",
  yaml: "application/yaml",
  yml: "application/yaml",
}

function mimeTypeOf(path: string, text: boolean): string {
  const extension = /\.([^./]+)$/.exec(path)?.[1]?.toLowerCase()
  return (extension && mimeTypes[extension]) ?? (text ? "text/plain" : "application/octet-stream")
}

function isSafePath(path: string): boolean {
  return path !== "" && !path.includes("\\") && !path.includes("\0") && path.split("/").every(segment => segment !== "" && segment !== "." && segment !== "..")
}

function ustarPath(path: string): { prefix: Uint8Array, name: Uint8Array } | undefined {
  const bytes = encoder.encode(path)
  if (bytes.length <= 100) return { name: bytes, prefix: new Uint8Array() }
  for (let slash = bytes.indexOf(0x2F); slash !== -1 && slash <= 155; slash = bytes.indexOf(0x2F, slash + 1)) {
    if (bytes.length - slash - 1 <= 100) return { name: bytes.subarray(slash + 1), prefix: bytes.subarray(0, slash) }
  }
  return undefined
}

function toFile(path: string, content: string | Uint8Array): SkillFile {
  if (!isSafePath(path) || !ustarPath(path)) throw skillErrors.SKILL_INVALID_PATH({ path })
  let text = typeof content === "string" ? content : undefined
  const bytes = typeof content === "string" ? encoder.encode(content) : new Uint8Array(content)
  if (text === undefined && (path === skillFile || path.endsWith(`/${skillFile}`))) {
    try {
      text = markdownDecoder.decode(bytes)
    }
    catch (error) {
      throw skillErrors.SKILL_INVALID_FRONTMATTER({ cause: error, problem: "`SKILL.md` must be valid UTF-8 text." })
    }
  }
  return Object.freeze({ bytes, mimeType: mimeTypeOf(path, text !== undefined), path, text })
}

function frontmatterOf(markdown: string): Record<string, unknown> {
  const block = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(markdown.replace(/^﻿/, ""))?.[1]
  if (block === undefined) throw skillErrors.SKILL_INVALID_FRONTMATTER({ problem: "`SKILL.md` does not start with a `---` block." })
  let parsed: unknown
  try {
    parsed = parseYAML(block)
  }
  catch (error) {
    throw skillErrors.SKILL_INVALID_FRONTMATTER({ cause: error, problem: "the YAML does not parse." })
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw skillErrors.SKILL_INVALID_FRONTMATTER({ problem: "the block is not a YAML mapping." })
  }
  // SAFETY: A YAML mapping parses to a plain object with string keys.
  return parsed as Record<string, unknown>
}

function createSkill(files: SkillFiles, folder: string | undefined, path?: string): Skill {
  const entries = Object.entries(files).map(([path, content]) => toFile(path, content))
  const main = entries.find(entry => entry.path === skillFile)
  if (!main) throw skillErrors.SKILL_FILE_MISSING({ root: folder ?? "" })
  const frontmatter = frontmatterOf(main.text ?? decoder.decode(main.bytes))
  const { compatibility, description, metadata, name } = frontmatter
  if (typeof name !== "string" || name.length > 64 || !namePattern.test(name)) {
    throw skillErrors.SKILL_INVALID_FRONTMATTER({ problem: `\`name\` must be lowercase letters, digits, and single hyphens, at most 64 characters. It is ${JSON.stringify(name)}.` })
  }
  if (folder !== undefined && folder !== name) {
    throw skillErrors.SKILL_INVALID_FRONTMATTER({ problem: `\`name\` is ${JSON.stringify(name)}, but the folder is ${JSON.stringify(folder)}.` })
  }
  if (typeof description !== "string" || !description.trim() || description.length > 1024) {
    throw skillErrors.SKILL_INVALID_FRONTMATTER({ problem: "`description` must be a non-empty string of at most 1024 characters." })
  }
  if (compatibility !== undefined && (typeof compatibility !== "string" || !compatibility.trim() || compatibility.length > 500)) {
    throw skillErrors.SKILL_INVALID_FRONTMATTER({ problem: "`compatibility` must be a non-empty string of at most 500 characters." })
  }
  if (metadata !== undefined && (metadata === null || typeof metadata !== "object" || Array.isArray(metadata) || Object.values(metadata).some(value => typeof value !== "string"))) {
    throw skillErrors.SKILL_INVALID_FRONTMATTER({ problem: "`metadata` must map string keys to string values." })
  }
  for (const field of ["license", "allowed-tools"]) {
    if (frontmatter[field] !== undefined && typeof frontmatter[field] !== "string") {
      throw skillErrors.SKILL_INVALID_FRONTMATTER({ problem: `\`${field}\` must be a string.` })
    }
  }
  const others = entries.filter(entry => entry !== main).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  return Object.freeze({ description, files: Object.freeze([main, ...others]), frontmatter: Object.freeze(frontmatter), name, path: path ?? name })
}

/**
 * One skill from its files by path inside the skill folder. Throws when `SKILL.md`, its `name`, or its `description` is
 * missing, or when a path leaves the folder.
 *
 * ```ts
 * import skillMd from "./skills/release/SKILL.md?raw"
 * import checklist from "./skills/release/references/checklist.md?raw"
 *
 * export const release = defineSkill({ "SKILL.md": skillMd, "references/checklist.md": checklist })
 * ```
 */
export function defineSkill(files: SkillFiles): Skill {
  return createSkill(files, undefined)
}

/** Load all the files of an immutable revision in one request. */
export interface SkillSourceOptions {
  name: string
  revision: string
  /** Allow this Agent to select a published revision for new readers without a deployment. */
  revisions?: {
    agent: string
    store: SkillSettingsStore
    list: () => MaybePromise<readonly string[]>
  }
  load: (request: { revision: string, signal?: AbortSignal }) => Promise<{ revision: string, files: SkillFiles }>
}

/** A Source for `skills()`. Each reader loads and validates the whole folder on its first read. */
export function skillSource({ name, revision, load, revisions }: SkillSourceOptions): FileSource & { materialize: "startup" } {
  const readers = new WeakMap<SourceContext, Promise<FileSource>>()
  const selections = new WeakMap<SourceContext, Promise<string>>()
  const control = revisions && revisionControl(name, revision, revisions, open)

  async function open(id: string, signal?: AbortSignal) {
    const result = await load({ revision: id, signal })
    if (result.revision !== id) throw skillErrors.SKILL_REVISION_MISMATCH({ name, revision: id })
    const skill = createSkill(result.files, name)
    return sourceFiles(Object.fromEntries(skill.files.map(file => [file.path, file.text ?? file.bytes])))
  }

  function current(ctx: SourceContext) {
    if (!control) return Promise.resolve(revision)
    let selected = selections.get(ctx)
    if (!selected) {
      selected = control.read().then(state => state.revision).catch(error => {
        selections.delete(ctx)
        throw error
      })
      selections.set(ctx, selected)
    }
    return selected
  }

  function read(ctx: SourceContext) {
    let reader = readers.get(ctx)
    if (!reader) {
      reader = current(ctx).then(id => open(id, ctx.signal)).catch((error) => {
        readers.delete(ctx)
        throw error
      })
      readers.set(ctx, reader)
    }
    return reader
  }

  return {
    name: "skill",
    materialize: "startup",
    fingerprint: { name, revision, ...(control && { agent: control.agent }) },
    ...(control && { [skillRevisions]: control, cache: false as const }),
    async resolveRevision(ctx) { return { id: await current(ctx), immutable: true } },
    async getKeys(ctx) { return (await read(ctx)).getKeys(ctx) },
    async getItem(key, ctx) { return (await read(ctx)).getItem(key, ctx) },
  }
}

/**
 * Every skill in a set of files, such as an `import.meta.glob()` result. Each `SKILL.md` starts a skill, and the files
 * below its folder belong to it. Files outside every skill folder are left out. The folder name must equal the `name`.
 *
 * ```ts
 * export const skills = defineSkills(import.meta.glob("./skills/**", { query: "?raw", import: "default", eager: true }))
 * ```
 */
export function defineSkills(files: SkillFiles): Skill[] {
  const roots = Object.keys(files)
    .filter(key => key === skillFile || key.endsWith(`/${skillFile}`))
    .map(key => key.slice(0, -skillFile.length))
    .sort((a, b) => a.length - b.length)
  const grouped = new Map<string, Record<string, string | Uint8Array>>(roots.map(root => [root, {}]))
  for (const [key, content] of Object.entries(files)) {
    for (const root of roots) {
      if (key.startsWith(root)) grouped.get(root)![key.slice(root.length)] = content
    }
  }
  const byRoot = new Map<string, Skill>()
  for (const [root, entries] of grouped) {
    const enclosing = roots.find(candidate => candidate !== root && root.startsWith(candidate))
    const parent = enclosing === undefined ? undefined : byRoot.get(enclosing)
    const path = parent ? `${parent.path ?? parent.name}/${root.slice(enclosing!.length, -1)}` : undefined
    byRoot.set(root, createSkill(entries, root ? /([^/]+)\/$/.exec(root)?.[1] : undefined, path))
  }
  const skills = [...byRoot.values()]
  const names = new Set<string>()
  for (const skill of skills) {
    if (names.has(skill.name)) throw skillErrors.SKILL_DUPLICATE_NAME({ name: skill.name })
    names.add(skill.name)
  }
  return skills.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
}

const digests = new WeakMap<object, Promise<string>>()
const archives = new WeakMap<Skill, Promise<Uint8Array<ArrayBuffer>>>()

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
  return `sha256:${Array.from(hash, byte => byte.toString(16).padStart(2, "0")).join("")}`
}

function fileDigest(file: SkillFile): Promise<string> {
  let digest = digests.get(file)
  if (!digest) digests.set(file, digest = sha256(file.bytes))
  return digest
}

const blockSize = 512

function octal(value: number, length: number): Uint8Array {
  return encoder.encode(value.toString(8).padStart(length - 1, "0"))
}

function tar(files: readonly SkillFile[]): Uint8Array<ArrayBuffer> {
  const blocks = (size: number) => Math.ceil(size / blockSize) * blockSize
  const archive = new Uint8Array(files.reduce((total, file) => total + blockSize + blocks(file.bytes.byteLength), 2 * blockSize))
  let offset = 0
  for (const file of files) {
    const path = ustarPath(file.path)
    if (!isSafePath(file.path) || !path) throw skillErrors.SKILL_INVALID_PATH({ path: file.path })
    const header = archive.subarray(offset, offset + blockSize)
    header.set(path.name, 0)
    header.set(octal(0o644, 8), 100)
    header.set(octal(0, 8), 108)
    header.set(octal(0, 8), 116)
    header.set(octal(file.bytes.byteLength, 12), 124)
    header.set(octal(0, 12), 136)
    header.set(encoder.encode("        0"), 148)
    header.set(encoder.encode("ustar\u000000"), 257)
    header.set(path.prefix, 345)
    header.set(encoder.encode(`${header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, "0")}\u0000 `), 148)
    archive.set(file.bytes, offset + blockSize)
    offset += blockSize + blocks(file.bytes.byteLength)
  }
  return archive
}

async function tarGzip(skill: Skill): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await new Response(new Response(tar(skill.files)).body!.pipeThrough(new CompressionStream("gzip"))).arrayBuffer())
}

/**
 * A multi-file skill as one `.tar.gz`: the files of the folder with `SKILL.md` at the root of the archive and no wrapper
 * folder. The gzip encoder can vary across runtimes. Persist these bytes with any stored digest.
 */
export function skillArchive(skill: Skill): Promise<Uint8Array<ArrayBuffer>> {
  let archive = archives.get(skill)
  if (!archive) archives.set(skill, archive = tarGzip(skill))
  return archive
}

/** `sha256:<hex>` of what Discovery v0.2.0 serves for the skill: the `SKILL.md` of a one-file skill, else its archive. */
export function skillDigest(skill: Skill): Promise<string> {
  return skill.files.length === 1 ? fileDigest(skill.files[0]!) : archiveDigest(skill)
}

function archiveDigest(skill: Skill): Promise<string> {
  let digest = digests.get(skill)
  if (!digest) digests.set(skill, digest = skillArchive(skill).then(sha256))
  return digest
}

async function resolveSkills<TSkill extends Skill>(skills: SkillList<TSkill>): Promise<readonly TSkill[]> {
  return firstByName(typeof skills === "function" ? await skills() : skills)
}

function firstByName<T extends { name: string }>(list: readonly T[]): T[] {
  const names = new Set<string>()
  return list.filter((skill) => {
    if (names.has(skill.name)) return false
    names.add(skill.name)
    return true
  })
}

/** Metadata for both discovery indexes, computed when a skill is published. */
export interface SkillIndexEntry {
  readonly name: string
  readonly description: string
  /** Relative paths in `skill.files` order, starting with `SKILL.md`. */
  readonly files: readonly string[]
  /** Result of {@link skillDigest} for this version. */
  readonly digest: string
}

/** A discovery catalog that reads the files of one skill at a time. */
export interface SkillCatalog {
  /** Return metadata for the currently visible skills. */
  list(): MaybePromise<readonly SkillIndexEntry[]>
  /** Return the current skill, or `undefined` if it is missing or hidden. */
  get(name: string): MaybePromise<Skill | undefined>
  /**
   * Read only the `sha256:<hex>` digest for HEAD and conditional requests. Without a path, use the published gzip
   * bytes. With a path, use that file's bytes. Return `undefined` for a missing or hidden archive or file.
   */
  digest?(name: string, path?: string): MaybePromise<string | undefined>
  /** Return the published gzip bytes matching the index digest, or `undefined` for a missing or hidden skill. */
  archive(name: string): MaybePromise<Uint8Array<ArrayBuffer> | undefined>
}

/** Options of {@link serveSkills}. */
export interface ServeSkillsOptions {
  /** Path below the origin where the `/.well-known/` folders start, such as `/docs`. Defaults to the origin root. */
  base?: string
  /** `Cache-Control` of every answer. Defaults to `public, max-age=60`, so a change of the list reaches clients within a minute. */
  cacheControl?: string
}

const discoveryV2 = "/.well-known/agent-skills/"
const discoveryV1 = "/.well-known/skills/"
const schemaV2 = "https://schemas.agentskills.io/discovery/0.2.0/schema.json"

/**
 * Answer an Agent Skills Discovery request, or return `undefined` when the request is for another path. Serves the
 * v0.2.0 index, files, and archives at `/.well-known/agent-skills/`, and the v0.1.0 index and files at
 * `/.well-known/skills/`. A path below them that names no skill or file gets `404`, and a method other than `GET` or
 * `HEAD` gets `405`.
 *
 * ```ts [server/middleware/skills.ts]
 * import { defineHandler } from "nitro/h3"
 * import { serveSkills } from "vite-hub/skills"
 * import { skills } from "../skills"
 *
 * export default defineHandler(event => serveSkills(event.req, skills))
 * ```
 */
export async function serveSkills(request: Request, skills: SkillList | SkillCatalog, options: ServeSkillsOptions = {}): Promise<Response | undefined> {
  const base = (options.base ?? "").replace(/\/+$/, "")
  const pathname = new URL(request.url).pathname
  const v2 = pathname.startsWith(`${base}${discoveryV2}`)
  if (!v2 && !pathname.startsWith(`${base}${discoveryV1}`)) return undefined

  const headers = { "cache-control": options.cacheControl ?? "public, max-age=60", "content-security-policy": "default-src 'none'; sandbox", "x-content-type-options": "nosniff" }
  const head = request.method === "HEAD"
  const condition = request.headers.get("if-none-match")
  function respond(digest: string, type: string, body?: string | Uint8Array<ArrayBuffer>) {
    const etag = `"${digest}"`
    const matches = condition === "*" || condition?.split(",").some(tag => tag.trim().replace(/^W\//, "") === etag)
    if (!matches && !head && body === undefined) return
    return new Response(matches || head ? null : body, { headers: { ...headers, "content-type": type, etag }, status: matches ? 304 : 200 })
  }
  if (request.method !== "GET" && !head) return new Response(null, { headers: { ...headers, allow: "GET, HEAD" }, status: 405 })

  let path: string
  try {
    path = decodeURIComponent(pathname.slice(base.length + (v2 ? discoveryV2 : discoveryV1).length))
  }
  catch {
    return new Response(null, { headers, status: 404 })
  }
  if (path === "index.json") {
    const list = "get" in skills
      ? firstByName(await skills.list())
      : await Promise.all((await resolveSkills(skills)).map(async skill => ({
          description: skill.description,
          digest: await skillDigest(skill),
          files: skill.files.map(file => file.path),
          name: skill.name,
        })))
    const root = `${base}${discoveryV2}`
    const index = v2
      ? {
          $schema: schemaV2,
          skills: list.map(({ description, digest, files, name }) => ({
            description,
            digest,
            name,
            type: files.length === 1 ? "skill-md" : "archive",
            url: files.length === 1 ? `${root}${name}/${skillFile}` : `${root}${name}.tar.gz`,
          })),
        }
      : {
          skills: list.map(({ description, digest, files, name }) => ({
            description,
            files,
            name,
            version: digest.slice("sha256:".length, "sha256:".length + 12),
          })),
        }
    const body = `${JSON.stringify(index, null, 2)}\n`
    return respond(await sha256(encoder.encode(body)), "application/json", body)
  }

  const archive = v2 ? /^([^/]+)\.tar\.gz$/.exec(path)?.[1] : undefined
  const slash = path.indexOf("/")
  const name = archive ?? (slash > 0 ? path.slice(0, slash) : "")
  if (!name) return new Response(null, { headers, status: 404 })
  const filePath = archive ? undefined : path.slice(slash + 1)
  const type = filePath === undefined ? "application/gzip" : fileContentType(mimeTypeOf(filePath, true))
  if ("get" in skills && skills.digest && (head || condition)) {
    const digest = archive ? await skills.digest(name) : await skills.digest(name, filePath)
    if (!digest) return new Response(null, { headers, status: 404 })
    const cached = respond(digest, type)
    if (cached) return cached
  }
  if (archive && "archive" in skills) {
    const bytes = await skills.archive(name)
    return bytes ? respond(await sha256(bytes), type, bytes) : new Response(null, { headers, status: 404 })
  }
  const skill = "get" in skills ? await skills.get(name) : (await resolveSkills(skills)).find(entry => entry.name === name)
  if (skill?.name !== name) return new Response(null, { headers, status: 404 })
  if (archive) return respond(await archiveDigest(skill), type, await skillArchive(skill))
  const file = skill.files.find(entry => entry.path === filePath)
  if (!file) return new Response(null, { headers, status: 404 })
  return respond(await fileDigest(file), fileContentType(file.mimeType), file.bytes)
}

function fileContentType(mimeType: string): string {
  return mimeType === "text/markdown" ? "text/markdown; charset=utf-8" : "text/plain; charset=utf-8"
}

/** A skill in `skills/list` and `skills/get` of the MCP Skills extension. */
export interface McpSkill {
  /** `skill://<skill-path>/SKILL.md` */
  uri: string
  frontmatter: Readonly<Record<string, unknown>>
  resources: Array<{ uri: string, digest: string, size: number }>
}

/** A skill file in `resources/list`. */
export interface McpSkillResource {
  uri: string
  name: string
  title: string
  description?: string
  mimeType: string
  size: number
}

/** Completion and cache metadata for MCP skill results. Defaults to `ttlMs: 0` and `cacheScope: "private"`. */
export interface McpSkillResult {
  resultType: "complete"
  ttlMs: number
  cacheScope: "public" | "private"
}

/** Options of {@link skillsMcp}. */
export interface SkillsMcpOptions {
  /**
   * The cache hints of every result, such as `{ ttlMs: 300_000, cacheScope: "public" }` for a server without sign-in
   * that serves the same skills to everyone. A skill that a list function turns off stays in client caches for `ttlMs`.
   */
  cache?: { ttlMs: number, cacheScope: "public" | "private" }
}

/** A child of a skill directory in `resources/directory/read`: a file, or a directory with `mimeType` `inode/directory`. */
export interface McpSkillDirectoryEntry {
  uri: string
  name: string
  mimeType: string
  size?: number
}

/** The answer of `resources/read` for a skill file: `text` for a text file, else base64 `blob`. */
export interface McpSkillContents extends McpSkillResult {
  contents: [{ uri: string, mimeType: string, text: string } | { uri: string, mimeType: string, blob: string }]
}

/** The MCP Skills extension, for any MCP server library. See {@link skillsMcp}. */
export interface SkillsMcp {
  /** The extension id that the server announces in its capabilities. */
  readonly extension: "io.modelcontextprotocol/skills"
  /** The result of `skills/list`. */
  list: () => Promise<McpSkillResult & { skills: McpSkill[] }>
  /** The result of `skills/get` for `skill://<skill-path>` or `skill://<skill-path>/SKILL.md`. */
  get: (uri: string) => Promise<Result<McpSkillResult & { skill: McpSkill }, "SKILL_NOT_FOUND">>
  /** Every skill file, for `resources/list`. */
  resources: () => Promise<McpSkillResource[]>
  /** The result of `resources/read` for `skill://<skill-path>/<path>`. */
  read: (uri: string) => Promise<Result<McpSkillContents, "SKILL_NOT_FOUND">>
  /** The result of `resources/directory/read` for `skill://<skill-path>` or a folder inside it. */
  directory: (uri: string) => Promise<Result<McpSkillResult & { resources: McpSkillDirectoryEntry[] }, "SKILL_NOT_FOUND">>
}

const uriOf = (skill: Skill, path: string) => `skill://${skill.path ?? skill.name}/${path}`

async function mcpSkill(skill: Skill): Promise<McpSkill> {
  return {
    frontmatter: skill.frontmatter,
    resources: await Promise.all(skill.files.map(async file => ({ digest: await fileDigest(file), size: file.bytes.byteLength, uri: uriOf(skill, file.path) }))),
    uri: uriOf(skill, skillFile),
  }
}

function base64(bytes: Uint8Array & { toBase64?(): string }): string {
  if (bytes.toBase64) return bytes.toBase64()
  let binary = ""
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
  return btoa(binary)
}

/**
 * The MCP Skills extension (`io.modelcontextprotocol/skills`) as plain results, so any MCP server library can answer
 * `skills/list`, `skills/get`, `resources/list`, and `resources/read` for `skill://<skill-path>/<path>`. Each call reads the
 * list again, serving only entries and files belonging to the current skills.
 */
export function skillsMcp(skills: SkillList, options: SkillsMcpOptions = {}): SkillsMcp {
  const cache = options.cache
  if (cache && !(Number.isSafeInteger(cache.ttlMs) && cache.ttlMs >= 0 && (cache.cacheScope === "public" || cache.cacheScope === "private"))) throw skillErrors.SKILL_INVALID_CACHE({ cache })
  const mcpResult: McpSkillResult = { cacheScope: cache?.cacheScope ?? "private", resultType: "complete", ttlMs: cache?.ttlMs ?? 0 }
  return {
    extension: "io.modelcontextprotocol/skills",
    async directory(uri) {
      const children = new Map<string, McpSkillDirectoryEntry>()
      const folder = uri.replace(/\/+$/, "")
      for (const skill of await resolveSkills(skills)) {
        const root = uriOf(skill, "").slice(0, -1)
        if (folder !== root && !folder.startsWith(`${root}/`)) continue
        const inside = folder === root ? "" : `${folder.slice(root.length + 1)}/`
        for (const file of skill.files) {
          if (!file.path.startsWith(inside)) continue
          const [name = "", ...rest] = file.path.slice(inside.length).split("/")
          const child = uriOf(skill, inside + name)
          if (!children.has(child)) children.set(child, rest.length ? { mimeType: "inode/directory", name, uri: child } : { mimeType: file.mimeType, name, size: file.bytes.byteLength, uri: child })
        }
        if (children.size) break
      }
      if (!children.size) return [skillErrors.SKILL_NOT_FOUND({ uri }), undefined]
      return [undefined, { ...mcpResult, resources: [...children.values()].sort((a, b) => a.uri < b.uri ? -1 : 1) }]
    },
    async get(uri) {
      const skill = (await resolveSkills(skills)).find(entry => uri === uriOf(entry, skillFile) || uri === uriOf(entry, "").slice(0, -1))
      if (!skill) return [skillErrors.SKILL_NOT_FOUND({ uri }), undefined]
      return [undefined, { ...mcpResult, skill: await mcpSkill(skill) }]
    },
    async list() {
      return { ...mcpResult, skills: await Promise.all((await resolveSkills(skills)).map(mcpSkill)) }
    },
    async read(uri) {
      let file: SkillFile | undefined
      for (const skill of await resolveSkills(skills)) {
        file = skill.files.find(entry => uriOf(skill, entry.path) === uri)
        if (file) break
      }
      if (!file) return [skillErrors.SKILL_NOT_FOUND({ uri }), undefined]
      return [undefined, { ...mcpResult, contents: [file.text === undefined ? { blob: base64(file.bytes), mimeType: file.mimeType, uri } : { mimeType: file.mimeType, text: file.text, uri }] }]
    },
    async resources() {
      const resources = new Map<string, McpSkillResource>()
      for (const skill of await resolveSkills(skills)) {
        for (const file of skill.files) {
          const uri = uriOf(skill, file.path)
          if (resources.has(uri) && file.path !== skillFile) continue
          resources.set(uri, {
            ...(file.path === skillFile ? { description: skill.description } : {}),
            mimeType: file.mimeType,
            name: `${skill.path ?? skill.name}/${file.path}`,
            size: file.bytes.byteLength,
            title: file.path === skillFile ? `${skill.name} skill` : `${skill.name}: ${file.path}`,
            uri,
          })
        }
      }
      return [...resources.values()]
    },
  }
}

/**
 * Where {@link skillSettings} keeps the names of the skills that are off. The `kv` store of `vite-hub/kv` fits as it
 * is. Another store, such as a Database table, needs only these two methods.
 */
export interface SkillSettingsStore {
  get: (key: string) => Promise<Result<unknown, string>>
  set: (key: string, value: string[]) => Promise<Result<void, string>>
}

/** Options of {@link skillSettings}. */
export interface SkillSettingsOptions {
  store: SkillSettingsStore
  /** The key of the list of names that are off. Defaults to `vitehub:skills:disabled`. */
  key?: string
  /**
   * How long, in milliseconds, a server instance reuses what it read. A change on this instance applies at once; other
   * instances read it within this time. Defaults to `60_000`, the `Cache-Control` time of {@link serveSkills}.
   */
  ttlMs?: number
}

/** A skill and whether it is on. */
export interface SkillState<TSkill extends Skill = Skill> {
  skill: TSkill
  enabled: boolean
}

const settingsBrand: unique symbol = Symbol.for("vitehub.skills.settings")

/** Runtime switches for a skill list. See {@link skillSettings}. */
export interface SkillSettings<TSkill extends Skill = Skill> {
  readonly [settingsBrand]: true
  /** Every skill, on or off. */
  readonly skills: SkillList<TSkill>
  /**
   * The skills that are on, as a list function for {@link serveSkills} and {@link skillsMcp}. It rejects with
   * `SKILL_SETTINGS_UNAVAILABLE` when the store fails, so a request fails instead of serving a skill that is off.
   */
  enabled: () => Promise<TSkill[]>
  /** Every skill with its state, for a catalog or an admin page of the app. */
  list: () => Promise<Result<SkillState<TSkill>[], "SKILL_SETTINGS_UNAVAILABLE">>
  /** Turns one skill on or off for every server instance. */
  set: (name: string, enabled: boolean) => Promise<Result<SkillState<TSkill>, "SKILL_NOT_FOUND" | "SKILL_SETTINGS_UNAVAILABLE">>
}

/** True for the result of {@link skillSettings}. */
export function isSkillSettings(value: unknown): value is SkillSettings {
  return typeof value === "object" && value !== null && Reflect.get(value, settingsBrand) === true
}

/**
 * Lets someone turn skills on and off while the app runs, without a deploy. Every skill is on until someone turns it
 * off, so a new skill ships on. The store keeps only the names that are off.
 *
 * ```ts [server/skills.ts]
 * import { defineSkills, skillSettings } from "vite-hub/skills"
 * import { kv } from "vite-hub/kv"
 *
 * export default skillSettings(defineSkills(import.meta.glob("../skills/**", { query: "?raw", import: "default", eager: true })), { store: kv })
 * ```
 *
 * Pass `settings.enabled` to {@link serveSkills} and {@link skillsMcp}. With the file at `server/skills.ts`, the
 * Console section **Served skills** and `vitehub served-skills` show and change the switches.
 */
export function skillSettings<TSkill extends Skill>(skills: SkillList<TSkill>, options: SkillSettingsOptions): SkillSettings<TSkill> {
  const { store } = options
  const key = options.key ?? "vitehub:skills:disabled"
  const ttlMs = options.ttlMs ?? 60_000
  let updates: Promise<void> = Promise.resolve()
  let cached: { at: number, disabled: Promise<Result<Set<string>, "SKILL_SETTINGS_UNAVAILABLE">> } | undefined

  async function read(): Promise<Result<Set<string>, "SKILL_SETTINGS_UNAVAILABLE">> {
    const [error, value] = await store.get(key)
    if (error) return [skillErrors.SKILL_SETTINGS_UNAVAILABLE({ action: "read", cause: error }), undefined]
    return [undefined, new Set(Array.isArray(value) ? value.filter(name => typeof name === "string") : [])]
  }

  function disabled(): Promise<Result<Set<string>, "SKILL_SETTINGS_UNAVAILABLE">> {
    if (cached && Date.now() - cached.at < ttlMs) return cached.disabled
    const current = { at: Date.now(), disabled: read() }
    cached = current
    void current.disabled.then(([error]) => {
      if (error && cached === current) cached = undefined
    })
    return current.disabled
  }

  async function list(): Promise<Result<SkillState<TSkill>[], "SKILL_SETTINGS_UNAVAILABLE">> {
    const [error, off] = await disabled()
    if (error) return [error, undefined]
    return [undefined, (await resolveSkills(skills)).map(skill => ({ enabled: !off.has(skill.name), skill }))]
  }

  return {
    [settingsBrand]: true,
    enabled: async () => {
      const [error, states] = await list()
      if (error) throw error
      return states.filter(state => state.enabled).map(state => state.skill)
    },
    list,
    set(name, enabled) {
      const update = updates.then(async (): ReturnType<SkillSettings<TSkill>["set"]> => {
        const skill = (await resolveSkills(skills)).find(entry => entry.name === name)
        if (!skill) return [skillErrors.SKILL_NOT_FOUND({ uri: `skill://${name}` }), undefined]
        const [readError, off] = await read()
        if (readError) return [readError, undefined]
        if (enabled) off.delete(name)
        else off.add(name)
        const [writeError] = await store.set(key, [...off].sort())
        if (writeError) return [skillErrors.SKILL_SETTINGS_UNAVAILABLE({ action: "write", cause: writeError }), undefined]
        cached = { at: Date.now(), disabled: Promise.resolve([undefined, off]) }
        return [undefined, { enabled, skill }]
      })
      updates = update.then(() => {}, () => {})
      return update
    },
    skills,
  }
}
