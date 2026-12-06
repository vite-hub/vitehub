import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, relative, sep } from "node:path"

import { getViteHubErrorShape } from "@vite-hub/runtime"
import fc from "fast-check"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

import { hostilePath, propertyRuns } from "../../internal/test-utils/property.ts"
import { defineWorkspace } from "../src/core/define.ts"
import { registerWorkspace, resetWorkspaceRegistry } from "../src/core/registry.ts"
import { useWorkspace } from "../src/core/use-tools.ts"
import { createLocalWorkspaceStore } from "../src/storage/local.ts"

import type { WorkspaceContent, WorkspaceEntry, WorkspaceStore } from "../src/core/types.ts"
import type { WritableWorkspaceFacade } from "../src/index.ts"

vi.setConfig({ hookTimeout: 120_000, testTimeout: 1_800_000 })

const optInRuns = Boolean(process.env.VITEHUB_PROPERTY_RUNS?.trim())
const runs = (fast: number) => {
  const configured = propertyRuns()
  return { ...configured, numRuns: optInRuns ? configured.numRuns : fast }
}

let base: string
let place = 0

beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), "vitehub-workspace-model-"))
})

afterAll(async () => {
  resetWorkspaceRegistry()
  await rm(base, { force: true, recursive: true })
})

const portablePaths = ["a", "b", "a/b", "a/c.txt", "a/b/c", "b/a", "x y"] as const
const edgePaths = ["../a", "a/../b", "/a", "a/", "./a", "a//b", "a\\b", ".git/x", ".vitehub/x", "", "C:/a", "a\u0000", "a/.", "a/..", ".. /a", "%2e%2e/a", "../outside/secret.txt", "a/../../outside/secret.txt"] as const

const path = fc.oneof(
  { arbitrary: fc.constantFrom(...portablePaths), weight: 8 },
  { arbitrary: fc.constantFrom(...edgePaths), weight: 2 },
)

const content: fc.Arbitrary<WorkspaceContent> = fc.oneof(
  fc.string({ maxLength: 6 }),
  fc.uint8Array({ maxLength: 6 }),
)

type Command =
  | { kind: "write", path: string, content: WorkspaceContent }
  | { kind: "append", path: string, text: string }
  | { kind: "read" | "readBinary" | "stat" | "exists", path: string }
  | { kind: "list", path: string, recursive: boolean }
  | { kind: "glob", pattern: string }
  | { kind: "mkdir", path: string, recursive: boolean }
  | { kind: "rm", path: string, recursive: boolean, force: boolean }
  | { kind: "copy" | "move", from: string, to: string, overwrite: boolean }

const command: fc.Arbitrary<Command> = fc.oneof(
  { arbitrary: fc.record({ kind: fc.constant("write"), path, content }), weight: 6 },
  { arbitrary: fc.record({ kind: fc.constant("append"), path, text: fc.string({ maxLength: 4 }) }), weight: 2 },
  { arbitrary: fc.record({ kind: fc.constantFrom("read", "readBinary", "stat", "exists"), path }), weight: 4 },
  { arbitrary: fc.record({ kind: fc.constant("list"), path, recursive: fc.boolean() }), weight: 2 },
  { arbitrary: fc.record({ kind: fc.constant("glob"), pattern: fc.constantFrom("**", "*", "a/**", "**/*.txt", "a/*", "{a,b}/**", "../**", "/a") }), weight: 1 },
  { arbitrary: fc.record({ kind: fc.constant("mkdir"), path, recursive: fc.boolean() }), weight: 3 },
  { arbitrary: fc.record({ kind: fc.constant("rm"), path, recursive: fc.boolean(), force: fc.boolean() }), weight: 3 },
  { arbitrary: fc.record({ kind: fc.constantFrom("copy", "move"), from: path, to: path, overwrite: fc.boolean() }), weight: 3 },
)

type Outcome = { value: unknown } | { error: string }

async function outcome(run: () => Promise<unknown>): Promise<Outcome> {
  try {
    return { value: await run() }
  }
  catch (error) {
    return { error: getViteHubErrorShape(error)?.code ?? String(error) }
  }
}

const entry = ({ path, type, size, mediaType }: WorkspaceEntry) => ({ path, type, size, mediaType })
const statEntry = (stat: WorkspaceEntry) => ({ ...entry(stat), digest: stat.digest })

function apply(fs: WritableWorkspaceFacade["fs"], step: Command): Promise<unknown> {
  switch (step.kind) {
    case "write": return fs.writeFile(step.path, step.content).then(() => undefined)
    case "append": return fs.appendFile(step.path, step.text)
    case "read": return fs.readFile(step.path)
    case "readBinary": return fs.readFile(step.path, { encoding: "binary" }).then(bytes => [...bytes])
    case "stat": return fs.stat(step.path).then(statEntry)
    case "exists": return fs.exists(step.path)
    case "list": return fs.list(step.path, { recursive: step.recursive }).then(entries => entries.map(entry))
    case "glob": return fs.glob(step.pattern).then(entries => entries.map(entry))
    case "mkdir": return fs.mkdir(step.path, { recursive: step.recursive })
    case "rm": return fs.rm(step.path, { recursive: step.recursive, force: step.force })
    case "copy": return fs.copyPath(step.from, step.to, { overwrite: step.overwrite })
    case "move": return fs.movePath(step.from, step.to, { overwrite: step.overwrite })
  }
}

async function walk(root: string, current = root): Promise<string[]> {
  const found: string[] = []
  for (const dirent of await readdir(current, { withFileTypes: true })) {
    const absolute = join(current, dirent.name)
    const path = relative(root, absolute).split(sep).join("/")
    if (path === ".vitehub") continue
    found.push(`${dirent.isDirectory() ? "d" : "f"} ${path}`)
    if (dirent.isDirectory()) found.push(...await walk(root, absolute))
  }
  return found
}

interface Place {
  dir: string
  root: string
  outside: string
}

async function newPlace(): Promise<Place> {
  const dir = join(base, String(place++))
  const root = join(dir, "root")
  const outside = join(dir, "outside")
  await mkdir(root, { recursive: true })
  await mkdir(outside)
  await writeFile(join(outside, "secret.txt"), "private")
  return { dir, root, outside }
}

const siblings = ["outside", "root", "root.meta.json"]

async function expectOutsideUnchanged({ dir, outside }: Place) {
  expect((await readdir(dir)).filter(name => !siblings.includes(name))).toEqual([])
  expect(await readdir(outside)).toEqual(["secret.txt"])
  expect(await readFile(join(outside, "secret.txt"), "utf8")).toBe("private")
}

async function expectContained(at: Place, listed: WorkspaceEntry[]) {
  await expectOutsideUnchanged(at)
  const { root } = at
  expect((await walk(root)).sort()).toEqual(listed.map(entry => `${entry.type === "directory" ? "d" : "f"} ${entry.path}`).sort())
}

async function play(commands: Command[], expectedPaths?: string[]) {
  const at = await newPlace()
  const id = place
  const memory = useWorkspace(registerWorkspace(`memory-${id}`, defineWorkspace({ store: { driver: "memory" } })).name, { mode: "write" }).fs
  const local = useWorkspace(registerWorkspace(`local-${id}`, defineWorkspace({ store: { driver: "local", root: at.root, locks: "process" } })).name, { mode: "write" }).fs
  try {
    for (const [index, step] of commands.entries()) {
      const expected = await outcome(() => apply(memory, step))
      const actual = await outcome(() => apply(local, step))
      expect(actual, `step ${index} ${JSON.stringify(step)}`).toEqual(expected)
    }
    const tree = async (fs: typeof memory) => await Promise.all((await fs.list("", { recursive: true })).map(async item => statEntry(await fs.stat(item.path))))
    const localTree = await tree(local)
    expect(localTree).toEqual(await tree(memory))
    if (expectedPaths) expect(localTree.map(item => item.path)).toEqual(expectedPaths)
    for (const dir of ["", ...localTree.filter(item => item.type === "directory").map(item => item.path)]) {
      const children = async (fs: typeof memory) => (await fs.list(dir, { recursive: false })).map(item => item.path)
      expect(await children(local), `children of "${dir}"`).toEqual(await children(memory))
    }
    await expectContained(at, localTree)
  }
  finally {
    resetWorkspaceRegistry()
    await rm(at.dir, { force: true, recursive: true })
  }
}

async function preservesNames(names: string[]): Promise<boolean> {
  const root = await mkdtemp(join(base, "spellings-"))
  try {
    for (const name of names) await writeFile(join(root, name), "", { flag: "wx" })
    return (await readdir(root)).sort().join("\n") === [...names].sort().join("\n")
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false
    throw error
  }
  finally {
    await rm(root, { force: true, recursive: true })
  }
}

describe("Workspace local and memory storages", () => {
  it("give the same results for the same file operations, and keep every path inside the root", async () => {
    await fc.assert(fc.asyncProperty(fc.array(command, { maxLength: 24 }), commands => play(commands)), runs(60))
  })

  it("orders distinct spellings that compare equal in both Stores", async ({ skip }) => {
    const decomposed = "e\u0301"
    const composed = "\u00E9"
    if (!await preservesNames([decomposed, composed])) skip()
    await play([
      { kind: "write", path: composed, content: "first" },
      { kind: "write", path: decomposed, content: "second" },
    ], [decomposed, composed])
  })
})

describe("Local Workspace Store paths", () => {
  it("never reads or writes outside the root, whatever path a caller passes", async () => {
    const at = await newPlace()
    const store: WorkspaceStore = createLocalWorkspaceStore(at.root, { locks: "process" })
    try {
      await fc.assert(fc.asyncProperty(hostilePath, content, async (path, content) => {
        await outcome(() => store.writeFile(path, { path, content }))
        await outcome(() => store.mkdir(path, { recursive: true }))
        await outcome(() => store.stat(path))
        await outcome(() => store.readFile(path))
        await outcome(() => store.list(path, { recursive: true }))
        for (const escape of [`../outside/secret.txt`, `${path}/../../outside/secret.txt`, `${at.outside}/secret.txt`]) {
          expect(await outcome(() => store.readFile(escape)), `read ${JSON.stringify(escape)}`).not.toMatchObject({ value: expect.anything() })
          expect(await outcome(() => store.stat(escape)), `stat ${JSON.stringify(escape)}`).not.toMatchObject({ value: expect.anything() })
        }
        await outcome(() => store.writeFileConditional!(path, { path, content }, null))
        await outcome(() => store.rm(path, { recursive: true, force: true }))
        await outcome(() => store.removeEmptyDirectory!(path))
        await expectOutsideUnchanged(at)
      }), runs(200))
    }
    finally {
      await rm(at.dir, { force: true, recursive: true })
    }
  })
})
