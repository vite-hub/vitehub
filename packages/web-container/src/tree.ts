import { lstat, readFile, readdir, readlink, stat } from "node:fs/promises"
import { join, relative, sep } from "node:path"

import { linkStaysInside, type SnapshotLinks } from "./links.ts"

/** The binary snapshot format that `WebContainer#mount()` reads: msgpack of `{ d: { [name]: { d } | { f: { c } } } }`. */
export type SnapshotTree = Record<string, { d: SnapshotTree } | { f: { c: Uint8Array } }>

const maxTreeConcurrency = 32

function createLimit(limit: number) {
  let active = 0
  const waiting: Array<() => void> = []
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active >= limit) await new Promise<void>(resolve => waiting.push(resolve))
    active++
    try {
      return await task()
    }
    finally {
      active--
      waiting.shift()?.()
    }
  }
}

interface WalkResult {
  executables: string[]
  links: [string, string][]
  tree: SnapshotTree
}

type EntryResult =
  | { kind: "dir", name: string, result: WalkResult }
  | { kind: "file", name: string, contents: Uint8Array, executable?: string }
  | { kind: "link", link?: [string, string] }
  | { kind: "skip" }

async function walkTree(root: string, dir: string, run: ReturnType<typeof createLimit>): Promise<WalkResult> {
  const dirents = await run(() => readdir(dir, { withFileTypes: true }))
  dirents.sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0)

  const results = await Promise.all(dirents.map(async (dirent): Promise<EntryResult> => {
    const entry = dirent.name
    const path = join(dir, entry)
    if (dirent.isDirectory()) {
      return { kind: "dir", name: entry, result: await walkTree(root, path, run) }
    }
    if (dirent.isSymbolicLink()) {
      return await run(async () => {
        const link = relative(root, path).split(sep).join("/")
        const target = await readlink(path)
        const exists = await stat(path).then(() => true, () => false)
        return { kind: "link", link: exists && linkStaysInside(link, target.split(sep).join("/")) ? [link, target] : undefined }
      })
    }
    if (dirent.isFile()) {
      if (entry.endsWith(".map")) return { kind: "skip" }
      return await run(async () => {
        const [stats, contents] = await Promise.all([lstat(path), readFile(path)])
        const executable = stats.mode & 0o111 ? relative(root, path).split(sep).join("/") : undefined
        return { kind: "file", name: entry, contents, executable }
      })
    }
    const stats = await run(() => lstat(path))
    if (stats.isSymbolicLink()) {
      return await run(async () => {
        const link = relative(root, path).split(sep).join("/")
        const target = await readlink(path)
        const exists = await stat(path).then(() => true, () => false)
        return { kind: "link", link: exists && linkStaysInside(link, target.split(sep).join("/")) ? [link, target] : undefined }
      })
    }
    if (stats.isDirectory()) return { kind: "dir", name: entry, result: await walkTree(root, path, run) }
    if (stats.isFile() && !entry.endsWith(".map")) {
      const contents = await run(() => readFile(path))
      const executable = stats.mode & 0o111 ? relative(root, path).split(sep).join("/") : undefined
      return { kind: "file", name: entry, contents, executable }
    }
    return { kind: "skip" }
  }))

  const tree: SnapshotTree = {}
  const links: [string, string][] = []
  const executables: string[] = []
  for (const item of results) {
    if (item.kind === "dir") {
      tree[item.name] = { d: item.result.tree }
      links.push(...item.result.links)
      executables.push(...item.result.executables)
    }
    else if (item.kind === "file") {
      if (item.executable) executables.push(item.executable)
      tree[item.name] = { f: { c: item.contents } }
    }
    else if (item.kind === "link" && item.link) {
      links.push(item.link)
    }
  }
  return { executables, links, tree }
}

/** Reads `dir` into a snapshot tree with bounded concurrency and deterministic ordering. Symlinks and executable files go into `links`, relative to `root`. Source maps are left out. */
export async function readTree(root: string, dir: string, links: SnapshotLinks): Promise<SnapshotTree> {
  const result = await walkTree(root, dir, createLimit(maxTreeConcurrency))
  links.links.push(...result.links)
  links.executables.push(...result.executables)
  return result.tree
}
