import { unpackTar } from "modern-tar"

import { webContainerErrorDiagnostics } from "./error-diagnostics.ts"
import { linkStaysInside } from "./links.ts"
import type { WebContainerFiles } from "./index.ts"

const gzipMagic = [0x1F, 0x8B]

async function readBytes(data: Response | ArrayBuffer | Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  if (data instanceof Response && !data.ok) throw webContainerErrorDiagnostics.WEB_CONTAINER_ARCHIVE_FAILED({ status: data.status, url: data.url })
  const response = data instanceof Response ? data : new Response(data instanceof Uint8Array ? new Uint8Array(data) : data)
  return new Uint8Array(await response.arrayBuffer())
}

async function inflate(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  if (bytes[0] !== gzipMagic[0] || bytes[1] !== gzipMagic[1]) return bytes
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer())
}

function relativePath(name: string): string {
  if (name.startsWith("/") || name.split("/").includes("..")) throw webContainerErrorDiagnostics.WEB_CONTAINER_FILE_PATH_INVALID({ path: name, reason: "outside-root" })
  return name.split("/").filter(part => part && part !== ".").join("/")
}

/**
 * Reads a tar or tar.gz archive, such as the built output of a Node server, into files for `bootWebContainer({ files })`.
 * Symlinks stay symlinks. Directories are left out, because files create them. Throws `WEB_CONTAINER_FILE_PATH_INVALID`
 * for an entry with an absolute path or `..`, and for a link that points outside the archive.
 */
export async function unpackArchive(data: Response | ArrayBuffer | Uint8Array): Promise<WebContainerFiles> {
  const entries = await unpackTar(await inflate(await readBytes(data)), { strict: true })
  const files: WebContainerFiles = {}
  for (const { header, data: contents } of entries) {
    if (header.type !== "file" && header.type !== "symlink" && header.type !== "link") continue
    const path = relativePath(header.name)
    if (!path) continue
    if (header.type === "file") {
      files[path] = contents ?? new Uint8Array()
      continue
    }
    const target = header.linkname ?? ""
    if (header.type === "symlink") {
      if (!linkStaysInside(path, target)) throw webContainerErrorDiagnostics.WEB_CONTAINER_FILE_PATH_INVALID({ path: `${path} -> ${target}`, reason: "outside-root" })
      files[path] = { symlink: target }
      continue
    }
    const source = files[relativePath(target)]
    if (typeof source !== "string" && !(source instanceof Uint8Array)) throw webContainerErrorDiagnostics.WEB_CONTAINER_FILE_PATH_INVALID({ path: `${path} -> ${target}`, reason: "outside-root" })
    files[path] = source
  }
  return files
}
