import { EventEmitter } from "node:events"
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { parseAst } from "vite"
import { describe, expect, it, vi } from "vitest"
import { VITEHUB_NITRO_CONFIG_CONTEXT, VITEHUB_PROJECT_ROOT } from "@vite-hub/internal/build/vite"
import { features } from "@vite-hub/internal/features"
import { readSourceOrigin } from "@vite-hub/internal/object"
import { startViteHubHints, VITEHUB_NUXT_HINTS } from "@vite-hub/internal/hints"

import { tempRoot } from "../support/temp-root.ts"
import { files, glob } from "../../src/index.ts"
import { BUNDLED_GLOB_ID, collectBundledGlob, findGlobCalls, loadBundledGlob, renderBundledGlob, rewriteGlobCalls } from "../../src/internal/bundle-glob.ts"
import { resolveGlobInput } from "../../src/sources/glob.ts"
import { hubSource } from "../../src/vite.ts"

import type { FileSource } from "../../src/core/types.ts"

async function project() {
  const root = await tempRoot("vitehub-source-glob-bundle-", tmpdir())
  const docs = join(root, "content/docs")
  await mkdir(join(docs, "guide"), { recursive: true })
  await mkdir(join(docs, "node_modules/pkg"), { recursive: true })
  await writeFile(join(docs, "index.md"), "# Home\n")
  await writeFile(join(docs, "guide/setup.md"), "# Setup — ✓\n")
  await writeFile(join(docs, "guide/draft.md"), "# Draft\n")
  await writeFile(join(docs, ".hidden.md"), "# Hidden\n")
  await writeFile(join(docs, "node_modules/pkg/readme.md"), "# Dependency\n")
  await writeFile(join(docs, "logo.png"), new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0, 255]))
  await writeFile(join(docs, "bom.txt"), "\uFEFFbyte order mark\n")
  const outside = await tempRoot("vitehub-source-glob-bundle-outside-", tmpdir())
  await writeFile(join(outside, "secret.md"), "secret")
  await symlink(join(outside, "secret.md"), join(docs, "linked.md"))
  return root
}

const parse = (code: string, options?: Parameters<typeof parseAst>[1]) => parseAst(code, options) as unknown as Parameters<typeof findGlobCalls>[0]

async function served(source: FileSource<string>, rootDir: string) {
  const ctx = { rootDir }
  const items = []
  for (const key of await source.getKeys(ctx)) {
    const item = await source.getItem(key, ctx).catch(() => undefined)
    if (item) items.push({ key, path: item.path, content: [...new Uint8Array(item.content as Uint8Array)] })
  }
  return items
}

describe("glob() patterns", () => {
  it("reads the folders before the first wildcard as cwd", () => {
    expect(resolveGlobInput("content/docs/**/*.md")).toEqual({ cwd: "content/docs", include: "**/*.md" })
    expect(resolveGlobInput("./docs/*.{md,mdx}")).toEqual({ cwd: "docs", include: "*.{md,mdx}" })
    expect(resolveGlobInput("**/*.md")).toEqual({ cwd: ".", include: "**/*.md" })
    expect(resolveGlobInput("content\\docs")).toEqual({ cwd: "content/docs", include: "**/*" })
    expect(resolveGlobInput({ include: "*.md", cwd: "docs" })).toEqual({ include: "*.md", cwd: "docs" })
  })

  it("serves the same keys from a pattern as from its options", async () => {
    const root = await project()
    const ctx = { rootDir: root }
    const keys = await glob("content/docs/**/*.md").getKeys(ctx)
    expect(keys).toEqual(["guide/draft.md", "guide/setup.md", "index.md"])
    expect(keys).toEqual(await glob({ cwd: "content/docs", include: "**/*.md" }).getKeys(ctx))
  })
})

describe("glob() bundled by the build", () => {
  it.each(["docs", "handbook"])("bundles and reads the %s starter before its Markdown directory exists", async (name) => {
    const root = await tempRoot("vitehub-source-starter-", tmpdir())
    const code = features.source.definition!.template(name)
    const [call] = findGlobCalls(parse(code))
    const input = call?.input
    if (input === undefined) throw new Error("Expected a literal glob in the Source starter")
    expect((await collectBundledGlob(input, root)).entries).toEqual({})
    expect(await glob(input).getKeys({ rootDir: root })).toEqual([])

    await mkdir(join(root, name))
    await writeFile(join(root, name, "index.md"), "# Home\n")
    await writeFile(join(root, "outside.md"), "# Outside\n")
    const { entries, prefix } = await collectBundledGlob(input, root)
    const disk = await served(glob(input), root)
    expect(disk).toHaveLength(1)
    expect(await served(files(entries, { prefix }), "/no-file-system")).toEqual(disk)
  })

  it.each([
    ["a pattern", "content/docs/**/*"],
    ["ignore and prefix", { cwd: "content/docs", include: "**/*", ignore: "guide/draft.md", prefix: "docs" }],
    ["dot files", { cwd: "content/docs", include: "**/*.md", dot: true }],
    ["followed symbolic links", { cwd: "content/docs", include: "**/*.md", followSymlinks: true }],
  ] as const)("serves what glob() reads from disk, with %s", async (_name, input) => {
    const root = await project()
    const { entries, prefix } = await collectBundledGlob(input, root)
    const bundled = await served(files(entries, { prefix }), "/no-file-system")
    expect(bundled).toEqual(await served(glob(input), root))
    expect(bundled.length).toBeGreaterThan(0)
  })

  it("leaves out what glob() would not read: node_modules, dot files, links outside the root", async () => {
    const root = await project()
    const { entries } = await collectBundledGlob("content/docs/**/*.md", root)
    expect(Object.keys(entries)).toEqual(["guide/draft.md", "guide/setup.md", "index.md"])
  })

  it("generates a module that loads the same bytes, text and binary", async () => {
    const root = await project()
    const id = BUNDLED_GLOB_ID + encodeURIComponent(JSON.stringify({ filesModule: "vite-hub/source", input: "content/docs/**/*" }))
    const { code, watched } = await loadBundledGlob(id, root)
    expect(code.split("\n")[0]).toBe(`import { files } from "vite-hub/source"`)
    expect(code).toMatch(/"index\.md": file\(\d+, \d+\)/)
    expect(code).toMatch(/"logo\.png": file\(\d+, \d+\)/)
    expect(code).not.toContain("# Home")
    expect(watched).toContain(join(root, "content/docs/index.md"))

    const body = code.split("\n").slice(1).join("\n").replace("export default ", "return ")
    const fromDisk = await served(glob("content/docs/**/*"), root)
    const source = new Function("files", body)(files) as FileSource<string>
    expect(readSourceOrigin(source)?.kind).toBe("files")
    expect(await served(source, "/no-file-system")).toEqual(fromDisk)
    const getBuiltinModule = vi.spyOn(process, "getBuiltinModule").mockReturnValue(undefined)
    const withoutZlib = new Function("files", body)(files) as FileSource<string>
    expect(await served(withoutZlib, "/no-file-system")).toEqual(fromDisk)
    expect(getBuiltinModule).toHaveBeenCalledWith("node:zlib")
    vi.restoreAllMocks()
  })
})

describe("glob() calls in a module", () => {
  it("reloads the module of a glob() call in dev when a file in its folder changes", async () => {
    const root = await tempRoot("vitehub-source-glob-dev-", tmpdir())
    const plugin = hubSource()
    const transform = (plugin.transform as { handler: (this: unknown, code: string, id: string) => unknown }).handler
    const configureServer = plugin.configureServer as (server: unknown) => void
    const watcher = new EventEmitter()
    const send = vi.fn()
    const add = vi.fn()
    const app = join(root, "app")
    configureServer({ config: { root: app, [VITEHUB_PROJECT_ROOT]: root, logger: { error: vi.fn() } }, watcher: Object.assign(watcher, { add }), environments: { nitro: { hot: { send } } } })
    const module = join(root, "server/content.ts")
    const code = `import { glob } from "vite-hub/source"\nexport const docs = glob({ cwd: "docs", include: "**/*.md" })`
    const environment = { name: "nitro", config: { consumer: "server", command: "serve", root: app } }
    expect(transform.call({ parse, environment }, code, module)).toBeUndefined()
    expect(add).toHaveBeenCalledWith(join(root, "docs"))
    for (const event of ["change", "add", "unlink"]) watcher.emit(event, join(root, "docs/guide/intro.md"))
    for (const path of ["docs-old/intro.md", "docs/logo.svg", "docs/.data/notes.md", "docs/node_modules/pkg/readme.md"]) watcher.emit("change", join(root, path))
    expect(send.mock.calls).toEqual(Array.from({ length: 3 }, () => [{ type: "full-reload" }]))
    send.mockClear()
    transform.call({ parse, environment }, code.replace('"docs"', String.raw`"content\\posts"`), module)
    watcher.emit("change", join(root, "docs/old.md"))
    expect(send).not.toHaveBeenCalled()
    watcher.emit("change", join(root, "content/posts/new.md"))
    expect(send).toHaveBeenCalledOnce()
  })

  it("rewrites literal calls in a legacy SSR build hook without an environment", async () => {
    const plugin = hubSource()
    const transform = (plugin.transform as { handler: (this: unknown, code: string, id: string, options?: { ssr?: boolean }) => unknown }).handler
    const config = plugin.config as (config: { build: { ssr: boolean } }, env: { command: "build" | "serve", mode: string }) => unknown
    await config({ build: { ssr: true } }, { command: "build", mode: "production" })
    const code = `import { glob } from "vite-hub/source"\nexport const docs = glob("docs/**/*.md")`
    const output = transform.call({ parse }, code, "/project/server/content.ts", { ssr: true }) as { code: string } | undefined
    expect(output?.code).toContain(`import __vitehubGlob0 from`)
  })

  it("reports a glob() with options that are not literals as a hint with its place", async () => {
    const root = await tempRoot("vitehub-source-glob-hint-", tmpdir())
    const plugin = hubSource()
    const transform = (plugin.transform as { handler: (this: unknown, code: string, id: string) => unknown }).handler
    const warn = vi.fn()
    const environment = { config: { consumer: "server", command: "build", root, logger: { warn } } }
    const code = `import { glob } from "vite-hub/source"\nconst cwd = "docs"\nexport const docs = glob({ cwd })`
    transform.call({ parse, environment }, code, join(root, "server/content.ts"))
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("SOURCE_GLOB_OPTIONS_NOT_LITERAL"))
    const hints = JSON.parse(await readFile(join(root, ".vitehub/hints.json"), "utf8"))
    expect(hints.hints).toEqual([expect.objectContaining({ code: "SOURCE_GLOB_OPTIONS_NOT_LITERAL", sources: ["server/content.ts:3:21"] })])
  })

  it("reports the hint in a legacy SSR build without an environment", async () => {
    const root = await tempRoot("vitehub-source-glob-legacy-hint-", tmpdir())
    const plugin = hubSource()
    const transform = (plugin.transform as { handler: (this: unknown, code: string, id: string, options?: { ssr?: boolean }) => unknown }).handler
    const config = plugin.config as (config: { build: { ssr: boolean } }, env: { command: "build" | "serve", mode: string }) => unknown
    await config({ build: { ssr: true } }, { command: "build", mode: "production" })
    const warn = vi.fn()
    const rollupWarn = vi.fn()
    await (plugin.configResolved as (config: unknown) => Promise<void>)({ root, command: "build", logger: { warn }, plugins: [], base: "/", build: { ssr: true } })
    const code = `import { glob } from "vite-hub/source"\nconst cwd = "docs"\nexport const docs = glob({ cwd })`
    transform.call({ parse, warn: rollupWarn }, code, join(root, "server/content.ts"), { ssr: true })
    expect(rollupWarn).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("SOURCE_GLOB_OPTIONS_NOT_LITERAL"))
    const hints = JSON.parse(await readFile(join(root, ".vitehub/hints.json"), "utf8"))
    expect(hints.hints).toEqual([expect.objectContaining({ code: "SOURCE_GLOB_OPTIONS_NOT_LITERAL", sources: ["server/content.ts:3:21"] })])
  })

  it("keeps legacy SSR build state when Nitro config runs afterward", async () => {
    const plugin = hubSource()
    const transform = (plugin.transform as { handler: (this: unknown, code: string, id: string, options?: { ssr?: boolean }) => unknown }).handler
    const config = plugin.config as (config: { build: { ssr: boolean }, [VITEHUB_NITRO_CONFIG_CONTEXT]?: boolean }, env: { command: "build" | "serve", mode: string }) => unknown
    await config({ build: { ssr: true } }, { command: "build", mode: "production" })
    await config({ build: { ssr: false }, [VITEHUB_NITRO_CONFIG_CONTEXT]: true }, { command: "serve", mode: "development" })
    const code = `import { glob } from "vite-hub/source"\nexport const docs = glob("docs/**/*.md")`
    const output = transform.call({ parse }, code, "/project/server/content.ts", { ssr: true }) as { code: string } | undefined
    expect(output?.code).toContain(`import __vitehubGlob0 from`)
  })

  it("rewrites literal calls in Nitro's own build, which Nuxt 4.7 runs after its Vite builds", async () => {
    const plugin = hubSource()
    const transform = (plugin.transform as { handler: (this: unknown, code: string, id: string, options?: { ssr?: boolean }) => unknown }).handler
    const config = plugin.config as (config: { build?: { ssr: boolean }, [VITEHUB_NITRO_CONFIG_CONTEXT]?: boolean }, env: { command: "build" | "serve", mode: string }) => unknown
    await config({ [VITEHUB_NITRO_CONFIG_CONTEXT]: true }, { command: "build", mode: "production" })
    await config({}, { command: "build", mode: "production" })
    const code = `import { glob } from "vite-hub/source"\nexport default async function (): Promise<ReturnType<typeof glob>> { return glob("docs/**/*.md") }`
    const output = transform.call({ parse }, code, "/project/server/content.ts", { ssr: true }) as { code: string } | undefined
    expect(output?.code).toContain(`import __vitehubGlob0 from`)
    expect(output?.code).toContain(": Promise<ReturnType<typeof glob>>")
  })

  it("reports Nitro transform hints in the active report without a Vite build", async () => {
    const root = await tempRoot("vitehub-source-glob-nitro-hint-", tmpdir())
    const plugin = hubSource()
    const transform = (plugin.transform as { handler: (this: unknown, code: string, id: string, options?: { ssr?: boolean }) => unknown }).handler
    const config = plugin.config as (config: unknown, env: { command: "build", mode: string }) => unknown
    const warn = vi.fn()
    const deferHint = vi.fn()
    const replayConfig = { root, logger: { warn }, [VITEHUB_NITRO_CONFIG_CONTEXT]: true, [VITEHUB_NUXT_HINTS]: deferHint }
    await config(replayConfig, { command: "build", mode: "production" })
    await (plugin.configResolved as (config: unknown) => Promise<void>)(replayConfig)
    startViteHubHints({ root, command: "build" })
    const code = `import { glob } from "vite-hub/source"\nconst cwd = "docs"\nexport const docs = glob({ cwd })`
    expect(transform.call({ parse }, code, join(root, "server/content.ts"), { ssr: true })).toBeUndefined()
    expect(deferHint).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("SOURCE_GLOB_OPTIONS_NOT_LITERAL"))
    const hints = JSON.parse(await readFile(join(root, ".vitehub/hints.json"), "utf8"))
    expect(hints.hints).toEqual([expect.objectContaining({ code: "SOURCE_GLOB_OPTIONS_NOT_LITERAL", sources: ["server/content.ts:3:21"] })])
  })

  it("leaves Nitro's own development transforms unchanged", async () => {
    const plugin = hubSource()
    const transform = (plugin.transform as { handler: (this: unknown, code: string, id: string, options?: { ssr?: boolean }) => unknown }).handler
    const config = plugin.config as (config: { [VITEHUB_NITRO_CONFIG_CONTEXT]?: boolean }, env: { command: "build" | "serve", mode: string }) => unknown
    await config({ [VITEHUB_NITRO_CONFIG_CONTEXT]: true }, { command: "serve", mode: "development" })
    const code = `import { glob } from "vite-hub/source"\nexport const docs = glob("docs/**/*.md")`
    expect(transform.call({ parse }, code, "/project/server/content.ts", { ssr: true })).toBeUndefined()
  })

  it("leaves legacy SSR development transforms unchanged", async () => {
    const plugin = hubSource()
    const transform = (plugin.transform as { handler: (this: unknown, code: string, id: string, options?: { ssr?: boolean }) => unknown }).handler
    const config = plugin.config as (config: { build: { ssr: boolean } }, env: { command: "build" | "serve", mode: string }) => unknown
    await config({ build: { ssr: false } }, { command: "serve", mode: "development" })
    const code = `import { glob } from "vite-hub/source"\nexport const docs = glob("docs/**/*.md")`
    expect(transform.call({ parse }, code, "/project/server/content.ts", { ssr: true })).toBeUndefined()
  })

  it("finds calls by the names glob was imported under, with literal options", () => {
    const calls = findGlobCalls(parse(`
      import { glob, glob as g } from "vite-hub/source"
      import { glob as other } from "./not-vitehub"
      const dir = "docs"
      export const a = glob("content/docs/**/*.md")
      export const b = g({ cwd: \`docs\`, include: ["**/*.md"], dot: true })
      export const c = glob({ cwd: dir, include: "**/*" })
      export const d = other("x/**")
    `))
    expect(calls.map(call => [call.input, call.filesModule])).toEqual([
      ["content/docs/**/*.md", "vite-hub/source"],
      [{ cwd: "docs", include: ["**/*.md"], dot: true }, "vite-hub/source"],
      [undefined, "vite-hub/source"],
    ])
  })

  it("swaps calls with literal options for their bundled module and leaves the others", () => {
    const code = `import { glob } from "@vite-hub/source"\nconst dir = "docs"\nexport const a = glob("docs/**/*.md")\nexport const b = glob({ cwd: dir, include: "*" })\n`
    const output = rewriteGlobCalls(code, findGlobCalls(parse(code)))
    expect(output).toContain(`export const a = __vitehubGlob0\n`)
    expect(output).toContain(`export const b = glob({ cwd: dir, include: "*" })`)
    expect(output.split("\n")[0]).toBe(`import __vitehubGlob0 from ${JSON.stringify(BUNDLED_GLOB_ID + encodeURIComponent(JSON.stringify({ filesModule: "@vite-hub/source", input: "docs/**/*.md" })))};`)
  })

  it("ignores modules that do not import glob from ViteHub", () => {
    expect(findGlobCalls(parse(`export const a = glob("docs/**")`))).toEqual([])
  })
})

describe("files()", () => {
  it("puts prefix before every path, like glob()", async () => {
    await expect(files({ "a.md": "a" }, { prefix: "docs" }).getItem("a.md", { rootDir: "/" })).resolves.toMatchObject({ key: "a.md", path: "docs/a.md" })
  })
})

it("renders an empty match as an empty Source", async () => {
  const code = renderBundledGlob("vite-hub/source", {})
  const body = code.split("\n").slice(1).join("\n").replace("export default ", "return ")
  const source = new Function("files", body)(files) as FileSource<string>
  await expect(source.getKeys({ rootDir: "/" })).resolves.toEqual([])
})
