import { createHash } from "node:crypto"
import { readdir } from "node:fs/promises"
import { basename, join } from "node:path"

export function sidecarFolder(base: string, pathname: string) {
  const hash = createHash("sha256").update(pathname).digest("hex")
  return join(base, ".vitehub", "blob-meta", hash.slice(0, 2), hash)
}

export async function sidecarFiles(base: string): Promise<string[]> {
  const entries = await readdir(join(base, ".vitehub", "blob-meta"), { recursive: true, withFileTypes: true })
  return entries.filter(entry => entry.isFile() && entry.name !== "layout-v2").map(entry => join(entry.parentPath, entry.name)).sort()
}

export async function generationSidecars(base: string): Promise<string[]> {
  return (await sidecarFiles(base)).filter(path => basename(path).startsWith("generation-"))
}
