import { unpackTar } from "modern-tar"

import { webContainerErrorDiagnostics } from "./error-diagnostics.ts"
import { linkStaysInside } from "./links.ts"
import type { WebContainerFiles, WebContainerSymlink } from "./index.ts"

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

type ArchiveFiles = Map<string, Uint8Array | WebContainerSymlink>

function checkAliases(files: ArchiveFiles, path: string, target: string) {
  const resolved = path.split("/").slice(0, -1)
  const pending = target.split("/").reverse()
  let followed = 0
  while (pending.length) {
    const part = pending.pop()
    if (!part || part === ".") continue
    if (part === "..") {
      if (!resolved.pop()) throw webContainerErrorDiagnostics.WEB_CONTAINER_FILE_PATH_INVALID({ path: `${path} -> ${target}`, reason: "outside-root" })
      continue
    }
    resolved.push(part)
    const entry = files.get(resolved.join("/"))
    if (!entry || !("symlink" in entry)) continue
    if (++followed > 40) throw webContainerErrorDiagnostics.WEB_CONTAINER_FILE_PATH_INVALID({ path: `${path} -> ${target}`, reason: "outside-root" })
    resolved.pop()
    for (const segment of entry.symlink.split("/").reverse()) pending.push(segment)
  }
}

export async function readArchive(data: Response | ArrayBuffer | Uint8Array): Promise<WebContainerFiles> {
  const entries = await unpackTar(await inflate(await readBytes(data)), { strict: true })
  const files: ArchiveFiles = new Map()
  for (const { header, data: contents } of entries) {
    if (header.type !== "file" && header.type !== "symlink" && header.type !== "link") continue
    const path = relativePath(header.name)
    if (!path) continue
    if (header.type === "file") {
      files.set(path, contents ?? new Uint8Array())
      continue
    }
    const target = header.linkname ?? ""
    if (header.type === "symlink") {
      if (!linkStaysInside(path, target)) throw webContainerErrorDiagnostics.WEB_CONTAINER_FILE_PATH_INVALID({ path: `${path} -> ${target}`, reason: "outside-root" })
      files.set(path, { symlink: target })
      continue
    }
    const source = files.get(relativePath(target))
    if (!(source instanceof Uint8Array)) throw webContainerErrorDiagnostics.WEB_CONTAINER_FILE_PATH_INVALID({ path: `${path} -> ${target}`, reason: "outside-root" })
    files.set(path, source)
  }
  for (const [path, entry] of files) {
    if ("symlink" in entry) checkAliases(files, path, entry.symlink)
  }
  return Object.fromEntries(files)
}
