import { createHash } from "node:crypto"

import { parse as parseYaml } from "tinyaml/yaml"

/** Where a derived file, such as a translation, came from: a Workspace path and the SHA-256 of its bytes then. */
export interface WorkspaceDerivedFrom {
  path: string
  digest: string
}

/** A derived file whose source changed or is gone since it was made. */
export interface WorkspaceStaleFile {
  path: string
  derivedFrom: WorkspaceDerivedFrom
  /** `changed`: the source has other bytes now. `missing`: the source is gone. */
  reason: "changed" | "missing"
  /** The digest of the source now. Write it as `derivedFrom.digest` after you update the file. */
  sourceDigest?: string
}

/** The digest that `derivedFrom.digest` holds: `sha256-` and the hex SHA-256 of the file bytes. */
export function lineageDigest(bytes: Uint8Array): string {
  return `sha256-${createHash("sha256").update(bytes).digest("hex")}`
}

const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/
const markdown = new Set(["markdown", "md", "mdx"])

function derivedFrom(parsed: unknown): WorkspaceDerivedFrom | undefined {
  const value: unknown = Object(parsed) === parsed ? Reflect.get(Object(parsed), "derivedFrom") : undefined
  if (Object(value) !== value) return undefined
  const path: unknown = Reflect.get(Object(value), "path")
  const digest: unknown = Reflect.get(Object(value), "digest")
  return typeof path === "string" && path && typeof digest === "string" && digest ? { digest, path } : undefined
}

function parsed(parse: (source: string) => unknown, source: string): WorkspaceDerivedFrom | undefined {
  try {
    return derivedFrom(parse(source))
  }
  catch {
    return undefined
  }
}

/**
 * Reads `derivedFrom` of a file: the YAML frontmatter of Markdown (`.md`, `.markdown`, `.mdx`),
 * a YAML file (`.yaml`, `.yml`), or the top-level key of a JSON file (`.json`).
 * Returns undefined for other files and for files without it.
 */
export function readDerivedFrom(path: string, bytes: Uint8Array): WorkspaceDerivedFrom | undefined {
  const extension = path.slice(path.lastIndexOf(".") + 1).toLowerCase()
  if (extension !== "json" && extension !== "yaml" && extension !== "yml" && !markdown.has(extension)) return undefined
  let text: string
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  }
  catch {
    return undefined
  }
  if (extension === "json") return parsed(JSON.parse, text)
  if (extension === "yaml" || extension === "yml") return parsed(parseYaml, text)
  const head = frontmatter.exec(text)
  return head ? parsed(parseYaml, head[1]!) : undefined
}

/** The derived files of a file set whose source changed or is gone, sorted by path. */
export function staleDerivedFiles(files: ReadonlyMap<string, Uint8Array>): WorkspaceStaleFile[] {
  const stale: WorkspaceStaleFile[] = []
  const digests = new Map<string, string>()
  for (const [path, bytes] of files) {
    const derivedFrom = readDerivedFrom(path, bytes)
    if (!derivedFrom) continue
    const source = files.get(derivedFrom.path)
    if (!source) {
      stale.push({ derivedFrom, path, reason: "missing" })
      continue
    }
    const sourceDigest = digests.get(derivedFrom.path) ?? lineageDigest(source)
    digests.set(derivedFrom.path, sourceDigest)
    if (sourceDigest !== derivedFrom.digest) stale.push({ derivedFrom, path, reason: "changed", sourceDigest })
  }
  return stale.sort((left, right) => left.path < right.path ? -1 : 1)
}
