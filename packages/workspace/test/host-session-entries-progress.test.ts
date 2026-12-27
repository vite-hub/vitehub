import { posix } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { unknownExecutionAuthority } from "@vite-hub/runtime"

import { defineWorkspace } from "../src/core/define.ts"
import { createWorkspace } from "../src/core/workspace.ts"

import type {
  WorkspacePrepareSessionProgressEvent,
  WorkspaceSessionHost,
  WorkspaceSessionHostFileEntry,
} from "../src/core/types.ts"

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function memoryHost(): WorkspaceSessionHost {
  const files = new Map<string, Uint8Array>()
  const directories = new Set<string>(["/"])
  const normalize = (path: string) => posix.resolve("/", path)
  const parentDirectories = (path: string) => {
    let parent = posix.dirname(normalize(path))
    while (!directories.has(parent)) {
      directories.add(parent)
      parent = posix.dirname(parent)
    }
  }

  return {
    executionAuthority: unknownExecutionAuthority,
    fs: {
      async exists(path) {
        const target = normalize(path)
        return files.has(target) || directories.has(target)
      },
      async list(path, options) {
        const root = normalize(path)
        const prefix = root === "/" ? "/" : `${root}/`
        const excluded = options?.exclude?.map(normalize) || []
        const isExcluded = (target: string) => excluded.some(item => target === item || target.startsWith(`${item}/`))
        const entries: WorkspaceSessionHostFileEntry[] = []
        for (const directory of directories) {
          if (directory === root || !directory.startsWith(prefix) || isExcluded(directory)) continue
          const relative = directory.slice(prefix.length)
          if (!options?.recursive && relative.includes("/")) continue
          entries.push({ path: directory, type: "directory" })
        }
        for (const [file, content] of files) {
          if (!file.startsWith(prefix) || isExcluded(file)) continue
          const relative = file.slice(prefix.length)
          if (!options?.recursive && relative.includes("/")) continue
          entries.push({ path: file, size: content.byteLength, type: "file" })
        }
        return entries.sort((left, right) => left.path.localeCompare(right.path))
      },
      async mkdir(path) {
        const target = normalize(path)
        parentDirectories(target)
        directories.add(target)
      },
      async readFile(path) {
        const content = files.get(normalize(path))
        if (!content) throw new Error(`Missing host file: ${path}`)
        return content
      },
      async rm(path, options) {
        const target = normalize(path)
        files.delete(target)
        directories.delete(target)
        if (!options?.recursive) return
        const prefix = target === "/" ? "/" : `${target}/`
        for (const file of files.keys()) {
          if (file.startsWith(prefix)) files.delete(file)
        }
        for (const directory of directories) {
          if (directory !== "/" && directory.startsWith(prefix)) directories.delete(directory)
        }
      },
      async writeFile(path, content) {
        const target = normalize(path)
        parentDirectories(target)
        files.set(target, content)
      },
    },
    async exec(command, args = [], options = {}) {
      if (command === "test") {
        const raw = args[1] || ""
        const target = normalize(raw.startsWith("/") ? raw : `${options.cwd || "/"}/${raw}`)
        return { code: args[0] === "-d" && directories.has(target) ? 0 : 1, stderr: "", stdout: "" }
      }
      return { code: 0, stderr: "", stdout: "" }
    },
  }
}

function workspace() {
  return createWorkspace({
    ...defineWorkspace({ store: { driver: "memory" } }),
    name: "docs",
  })
}

describe("workspace.prepare.entries progress", () => {
  it("reports visited directories, entries, and listing time on completion without spurious updates", async () => {
    let now = 1_000_000
    vi.spyOn(Date, "now").mockImplementation(() => now)

    const docs = workspace()
    await docs.writeFile("README.md", "hello")
    await docs.writeFile("guides/intro.md", "intro")
    await docs.writeFile("guides/deep/page.md", "page")

    const originalList = docs.list.bind(docs)
    vi.spyOn(docs, "list").mockImplementation(async (path, options) => {
      now += 15
      return await originalList(path, options)
    })

    const events: WorkspacePrepareSessionProgressEvent[] = []
    const session = await docs.startSession({
      host: memoryHost(),
      onProgress: (event) => {
        if (event.id === "workspace.prepare.entries") events.push(event)
      },
    })
    await session.close()

    expect(events).toEqual([
      expect.objectContaining({
        data: { paths: null },
        id: "workspace.prepare.entries",
        label: "Resolving workspace entries",
        status: "started",
      }),
      expect.objectContaining({
        data: {
          directories: 3,
          entries: 5,
          listingMs: 45,
          paths: null,
        },
        durationMs: 45,
        id: "workspace.prepare.entries",
        label: "Resolving workspace entries",
        status: "completed",
      }),
    ])
  })

  it("reports live directory, entry, and listing time updates while walking directories without spamming on a slow observer", async () => {
    let now = 1_000_000
    vi.spyOn(Date, "now").mockImplementation(() => now)

    const docs = workspace()
    const nested = Array.from({ length: 8 }, (_, index) => `dir-${index}`).join("/")
    await docs.writeFile(`${nested}/file.md`, "content")

    const originalList = docs.list.bind(docs)
    vi.spyOn(docs, "list").mockImplementation(async (path, options) => {
      now += 2_000
      return await originalList(path, options)
    })

    const updates: Array<Record<string, unknown> | undefined> = []
    let completed: WorkspacePrepareSessionProgressEvent | undefined
    const session = await docs.startSession({
      host: memoryHost(),
      onProgress: (event) => {
        if (event.id !== "workspace.prepare.entries") return
        if (event.status === "updating") {
          updates.push(event.data)
          now += 6_000
        }
        if (event.status === "completed") completed = event
      },
    })
    await session.close()

    expect(updates).toEqual([
      { directories: 3, entries: 3, listingMs: 6_000, paths: null },
      { directories: 6, entries: 6, listingMs: 12_000, paths: null },
    ])
    expect(completed).toMatchObject({
      data: {
        directories: 9,
        entries: 9,
        listingMs: 18_000,
        paths: null,
      },
      status: "completed",
    })
  })

  it("reports growing listing time while waiting on a single slow directory listing", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)

    const docs = workspace()
    await docs.writeFile("README.md", "hello")
    await docs.writeFile("notes.md", "notes")

    const originalList = docs.list.bind(docs)
    let releaseList!: () => void
    const listGate = new Promise<void>((resolve) => {
      releaseList = resolve
    })
    vi.spyOn(docs, "list").mockImplementation(async (path, options) => {
      await listGate
      return await originalList(path, options)
    })

    const events: WorkspacePrepareSessionProgressEvent[] = []
    const starting = docs.startSession({
      host: memoryHost(),
      onProgress: (event) => {
        if (event.id === "workspace.prepare.entries") events.push(event)
      },
    })

    await vi.advanceTimersByTimeAsync(5_000)
    await vi.advanceTimersByTimeAsync(5_000)

    expect(events).toEqual([
      expect.objectContaining({ status: "started" }),
      expect.objectContaining({
        data: { directories: 0, entries: 0, listingMs: 5_000, paths: null },
        durationMs: 5_000,
        status: "updating",
      }),
      expect.objectContaining({
        data: { directories: 0, entries: 0, listingMs: 10_000, paths: null },
        durationMs: 10_000,
        status: "updating",
      }),
    ])

    await vi.advanceTimersByTimeAsync(2_000)
    releaseList()
    const session = await starting
    await session.close()

    await vi.advanceTimersByTimeAsync(10_000)

    expect(events).toHaveLength(4)
    expect(events[3]).toMatchObject({
      data: { directories: 1, entries: 2, listingMs: 12_000, paths: null },
      durationMs: 12_000,
      status: "completed",
    })
  })

  it("includes visited counts and listing time when listing fails", async () => {
    let now = 1_000_000
    vi.spyOn(Date, "now").mockImplementation(() => now)

    const docs = workspace()
    await docs.writeFile("a/one.md", "one")
    await docs.writeFile("b/two.md", "two")

    const originalList = docs.list.bind(docs)
    vi.spyOn(docs, "list").mockImplementation(async (path, options) => {
      now += 1_500
      if (path === "b") throw new Error("Store timed out")
      return await originalList(path, options)
    })

    const events: WorkspacePrepareSessionProgressEvent[] = []
    await expect(docs.startSession({
      disposableTarget: true,
      host: memoryHost(),
      onProgress: (event) => {
        if (event.id === "workspace.prepare.entries") events.push(event)
      },
    })).rejects.toThrow("Store timed out")

    expect(events.at(-1)).toMatchObject({
      data: {
        directories: 2,
        entries: 3,
        error: "Store timed out",
        listingMs: 4_500,
        paths: null,
      },
      durationMs: 4_500,
      error: "Store timed out",
      status: "failed",
    })
  })
})
