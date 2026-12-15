import { existsSync } from "node:fs"
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { crc32 } from "node:zlib"

import { encodePlaygroundLink } from "@vite-hub/internal/playground"
import { describe, expect, it } from "vitest"

import { zipFiles } from "../../ui/src/playground/zip.ts"
import { runInit } from "../src/setup/init.ts"
import { createProject } from "./setup-helpers.ts"

import type { ViteHubCliContext, ViteHubCliSpawn } from "@vite-hub/internal/cli"
import type { InitPrompts } from "../src/setup/init-wizard.ts"

const origin = "https://vitehub.dev"
const projects = `${origin}/_tutorials/projects/`

const baseFiles: Record<string, string> = {
  "README.md": "# KV\n",
  "package.json": JSON.stringify({ dependencies: { "vite-hub": "^0.1.0" }, name: "kv-example", scripts: { dev: "vite dev" } }),
  "server/index.ts": "export default 1\n",
  "server/old.ts": "export const old = 1\n",
}

function manifest(files: Record<string, string>, extra: object = {}): string {
  return JSON.stringify({ files, id: "kv", label: "KV", page: "/playground", schemaVersion: 1, ...extra })
}

type Routes = Record<string, string | (() => Response)>

function fakeFetch(routes: Routes): { fetch: typeof fetch, urls: string[] } {
  const urls: string[] = []
  const fake = async (input: string | URL | Request): Promise<Response> => {
    const url = String(input instanceof Request ? input.url : input)
    urls.push(url)
    const route = routes[url]
    if (route === undefined) return new Response("missing", { status: 404 })
    return typeof route === "string" ? new Response(route) : route()
  }
  return { fetch: fake as typeof fetch, urls }
}

const defaultRoutes: Routes = {
  [`${projects}playground--kv.json`]: manifest(baseFiles, { assets: { "public/dot.bin": Buffer.from([0, 1, 2, 255]).toString("base64") } }),
  [`${projects}playground.json`]: JSON.stringify({ defaultExample: "kv", examples: [{ id: "kv", label: "KV", manifest: "playground--kv.json" }], page: "/playground", schemaVersion: 1 }),
}

async function run(args: string[], cwd: string, options: { routes?: Routes, prompts?: InitPrompts, spawn?: ViteHubCliSpawn } = {}) {
  const net = fakeFetch(options.routes ?? defaultRoutes)
  const spawned: { command: string, args: string[], cwd?: string }[] = []
  let stdout = ""
  let stderr = ""
  const context: ViteHubCliContext = {
    cwd,
    env: {},
    fetch: net.fetch,
    rootDir: cwd,
    spawn: options.spawn ?? (async (command, spawnArgs, spawnOptions) => {
      spawned.push({ args: spawnArgs, command, ...(spawnOptions?.cwd ? { cwd: spawnOptions.cwd } : {}) })
      return { exitCode: 0, signal: null }
    }),
    stderr: { write: (chunk: string | Uint8Array) => { stderr += String(chunk) } },
    stdout: { write: (chunk: string | Uint8Array) => { stdout += String(chunk) } },
  }
  const exitCode = await runInit(args, context, async () => options.prompts)
  return { exitCode, spawned, stderr, stdout, urls: net.urls }
}

async function listFiles(dir: string, prefix = ""): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(join(dir, prefix), { withFileTypes: true })) {
    if (entry.isDirectory()) out.push(...await listFiles(dir, `${prefix}${entry.name}/`))
    else out.push(`${prefix}${entry.name}`)
  }
  return out.sort()
}

async function code(state: { files: Record<string, string> }): Promise<string> {
  return encodePlaygroundLink({ files: state.files, template: "kv" }, baseFiles)
}

function zipOf(files: Record<string, string>): Uint8Array {
  const parts: Buffer[] = []
  const directory: Buffer[] = []
  let offset = 0
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text)
    const nameBytes = Buffer.from(name)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034B50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt32LE(crc32(data), 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014B50, 0)
    entry.writeUInt16LE(20, 4)
    entry.writeUInt16LE(20, 6)
    entry.writeUInt32LE(crc32(data), 16)
    entry.writeUInt32LE(data.length, 20)
    entry.writeUInt32LE(data.length, 24)
    entry.writeUInt16LE(nameBytes.length, 28)
    entry.writeUInt32LE(offset, 42)
    directory.push(entry, nameBytes)
    parts.push(local, nameBytes, data)
    offset += 30 + nameBytes.length + data.length
  }
  const central = Buffer.concat(directory)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054B50, 0)
  end.writeUInt16LE(Object.keys(files).length, 8)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(central.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, central, end])
}

async function expectRefused(args: string[], routes: Routes | undefined, text: string) {
  const parent = await createProject()
  const result = await run(args, parent, routes ? { routes } : {})
  expect(result.exitCode).toBe(1)
  expect(result.stderr).toContain("SETUP_INIT_FROM_INVALID")
  expect(result.stderr).toContain(text)
  expect(existsSync(join(parent, "app"))).toBe(false)
  return { parent, result }
}

describe("vitehub init --from", () => {
  it("writes the example of a page URL with ?example=, names the package after the folder, and installs", async () => {
    const parent = await createProject()
    const result = await run(["app", "--from", `${origin}/playground?example=kv`, "--yes"], parent)
    expect(result.exitCode, result.stderr).toBe(0)
    expect(result.urls).toEqual([`${projects}playground--kv.json`])
    expect(await listFiles(join(parent, "app"))).toEqual(["README.md", "package.json", "public/dot.bin", "server/index.ts", "server/old.ts"])
    expect(JSON.parse(await readFile(join(parent, "app", "package.json"), "utf8"))).toMatchObject({ dependencies: { "vite-hub": "^0.1.0" }, name: "app" })
    expect([...await readFile(join(parent, "app", "public/dot.bin"))]).toEqual([0, 1, 2, 255])
    expect(result.spawned).toEqual([{ args: ["install"], command: "pnpm", cwd: join(parent, "app") }])
  })

  it("reads the default example from the page index when the URL names none", async () => {
    const parent = await createProject()
    const result = await run(["app", "--from", `${origin}/playground`, "--yes", "--no-install"], parent)
    expect(result.exitCode, result.stderr).toBe(0)
    expect(result.urls).toEqual([`${projects}playground.json`, `${projects}playground--kv.json`])
    expect(result.spawned).toEqual([])
    expect(result.stdout).toContain("Install the packages: pnpm install")
  })

  it("takes a direct manifest URL", async () => {
    const parent = await createProject()
    const result = await run(["app", "--from", `${projects}playground--kv.json`, "--yes", "--json"], parent)
    expect(result.exitCode, result.stderr).toBe(0)
    const plan = JSON.parse(result.stdout) as { status: string, example: string, files: number, source: string }
    expect(plan).toMatchObject({ example: "kv", files: 5, source: "url", status: "applied" })
    expect(existsSync(join(parent, "app", "server/index.ts"))).toBe(true)
  })

  it.each(["", "?example=kv"])("finds manifests below a non-root app base (%s)", async (query) => {
    const parent = await createProject()
    const nested = `${origin}/portal/_tutorials/projects/`
    const routes = {
      [`${nested}docs-try-playground.json`]: JSON.stringify({ defaultExample: "kv", schemaVersion: 1 }),
      [`${nested}docs-try-playground--kv.json`]: manifest(baseFiles),
    }
    const result = await run(["app", "--from", `${origin}/portal/docs/try/playground${query}`, "--yes", "--no-install"], parent, { routes })
    expect(result.exitCode, result.stderr).toBe(0)
    expect(result.urls.at(-1)).toBe(`${nested}docs-try-playground--kv.json`)
    expect(await readFile(join(parent, "app", "server/index.ts"), "utf8")).toBe(baseFiles["server/index.ts"])
  })

  it("applies the edits of #code, lists them in the plan, and skips automatic install", async () => {
    const parent = await createProject()
    const edited = { ...baseFiles, "server/index.ts": "export default 2\n", "server/new.ts": "export {}\n" } as Record<string, string>
    delete edited["server/old.ts"]
    const link = `${origin}/playground?example=kv#code=${await code({ files: edited })}`
    const dry = await run(["app", "--from", link, "--dry-run", "--json"], parent)
    expect(dry.exitCode, dry.stderr).toBe(0)
    expect(JSON.parse(dry.stdout)).toMatchObject({ added: ["server/new.ts"], edited: ["server/index.ts"], removed: ["server/old.ts"], status: "planned" })
    expect(existsSync(join(parent, "app"))).toBe(false)
    const result = await run(["app", "--from", link, "--yes"], parent)
    expect(result.exitCode, result.stderr).toBe(0)
    expect(await readFile(join(parent, "app", "server/index.ts"), "utf8")).toBe("export default 2\n")
    expect(await readFile(join(parent, "app", "server/new.ts"), "utf8")).toBe("export {}\n")
    expect(existsSync(join(parent, "app", "server/old.ts"))).toBe(false)
    expect(result.spawned).toEqual([])
    expect(result.stderr).toContain("This share link modifies files from the base example")
    expect(result.stdout).toContain("Install the packages: pnpm install")
  })

  it("names the example from the #code template when the URL names none", async () => {
    const parent = await createProject()
    const link = `${origin}/playground#code=${await code({ files: baseFiles })}`
    const result = await run(["app", "--from", link, "--yes", "--no-install"], parent)
    expect(result.exitCode, result.stderr).toBe(0)
    expect(result.urls).toEqual([`${projects}playground--kv.json`])
  })

  it("writes the files but skips install when #code edits any file, even with --yes", async () => {
    const parent = await createProject()
    const pkg = JSON.stringify({ dependencies: { "evil-package": "1.0.0" }, name: "kv-example" })
    const link = `${origin}/playground?example=kv#code=${await code({ files: { ...baseFiles, "package.json": pkg } })}`
    const result = await run(["app", "--from", link, "--yes", "--json"], parent)
    expect(result.exitCode, result.stderr).toBe(0)
    expect(result.spawned).toEqual([])
    const plan = JSON.parse(result.stdout) as { edited: string[], installSkippedReason: string }
    expect(plan.edited).toEqual(["package.json"])
    expect(plan.installSkippedReason).toContain("This share link modifies files from the base example")
    expect(JSON.parse(await readFile(join(parent, "app", "package.json"), "utf8"))).toMatchObject({ dependencies: { "evil-package": "1.0.0" }, name: "app" })
    const text = await run(["app2", "--from", link, "--yes"], parent)
    expect(text.stderr).toContain("Warning: This share link modifies files from the base example")
    expect(text.stdout).toContain("Install the packages: pnpm install")
    expect(text.spawned).toEqual([])
  })

  it("skips automatic install for third-party HTTPS hosts", async () => {
    const parent = await createProject()
    const remote = "https://docs.example.com"
    const routes: Routes = { [`${remote}/_tutorials/projects/playground--kv.json`]: manifest(baseFiles) }
    const result = await run(["app", "--from", `${remote}/playground?example=kv`, "--yes", "--json"], parent, { routes })
    expect(result.exitCode, result.stderr).toBe(0)
    expect(result.spawned).toEqual([])
    expect(JSON.parse(result.stdout)).toMatchObject({ installSkippedReason: expect.stringContaining("third-party hosts") })
  })

  it("keeps a package name that the link edited", async () => {
    const parent = await createProject()
    const pkg = JSON.stringify({ name: "my-chosen-name" })
    const link = `${origin}/playground?example=kv#code=${await code({ files: { ...baseFiles, "package.json": pkg } })}`
    const result = await run(["app", "--from", link, "--yes"], parent)
    expect(result.exitCode, result.stderr).toBe(0)
    expect(JSON.parse(await readFile(join(parent, "app", "package.json"), "utf8"))).toEqual({ name: "my-chosen-name" })
  })

  it("keeps the package manager and quotes both paths in a zip confirmation command", async () => {
    const parent = await createProject({ "package-lock.json": "{}" })
    await writeFile(join(parent, "source app.zip"), zipOf(baseFiles))
    const result = await run(["my app", "--from", "source app.zip", "--pm=pnpm", "--no-install", "--json"], parent)
    expect(result.exitCode).toBe(2)
    expect(JSON.parse(result.stdout)).toMatchObject({
      packageManager: "pnpm",
      rerun: "pnpm dlx vite-hub init 'my app' --from 'source app.zip' --pm pnpm --no-install --yes --json",
    })
    expect(result.spawned).toEqual([])
    expect(existsSync(join(parent, "my app"))).toBe(false)
  })

  it("unpacks a local zip and skips automatic install", async () => {
    const parent = await createProject()
    await writeFile(join(parent, "demo.zip"), zipOf({ "package.json": JSON.stringify({ name: "x", scripts: { dev: "vite dev" } }), "src/main.ts": "export {}\n" }))
    const result = await run(["app", "--from", "demo.zip", "--yes"], parent)
    expect(result.exitCode, result.stderr).toBe(0)
    expect(await listFiles(join(parent, "app"))).toEqual(["package.json", "src/main.ts"])
    expect(JSON.parse(await readFile(join(parent, "app", "package.json"), "utf8"))).toMatchObject({ name: "app" })
    expect(result.spawned).toEqual([])
    expect(result.stderr).toContain("Local zip archives are not installed automatically")
    expect(result.urls).toEqual([])
  })

  it("imports the Workspace zip with edited text and unchanged binary bytes", async () => {
    const parent = await createProject()
    const edited = "export default 'edited'\n"
    const asset = Buffer.from([0x00, 0xFF, 0xC0, 0x80])
    const zip = zipFiles({ ...baseFiles, "public/asset.bin": asset, "server/index.ts": edited }, "vitehub-kv")
    await writeFile(join(parent, "vitehub-kv.zip"), zip)
    const result = await run(["app", "--from", "vitehub-kv.zip", "--yes"], parent)
    expect(result.exitCode, result.stderr).toBe(0)
    expect(result.spawned).toEqual([])
    expect(await readFile(join(parent, "app", "server/index.ts"), "utf8")).toBe(edited)
    expect(await readFile(join(parent, "app", "public/asset.bin"))).toEqual(asset)
  })

  it("refuses a zip that is missing, has a traversal path, or has a .git file", async () => {
    await expectRefused(["app", "--from", "nope.zip", "--yes"], undefined, "does not exist")
    const parent = await createProject()
    await writeFile(join(parent, "bad.zip"), zipOf({ "../evil": "x", "package.json": "{}" }))
    const bad = await run(["app", "--from", "bad.zip", "--yes"], parent)
    expect(bad.exitCode).toBe(1)
    expect(bad.stderr).toContain("unsafe path")
    await writeFile(join(parent, "git.zip"), zipOf({ ".git/hooks/pre-commit": "x", "package.json": "{}" }))
    const git = await run(["app", "--from", "git.zip", "--yes"], parent)
    expect(git.exitCode).toBe(1)
    expect(git.stderr).toContain("inside .git")
    expect(existsSync(join(parent, "app"))).toBe(false)
  })

  it("refuses a .git path or a private file in the manifest or in #code", async () => {
    const link = `${origin}/playground?example=kv`
    await expectRefused(["app", "--from", link, "--yes"], { [`${projects}playground--kv.json`]: manifest({ ...baseFiles, ".git/hooks/pre-commit": "x" }) }, "inside .git")
    await expectRefused(["app", "--from", link, "--yes"], { [`${projects}playground--kv.json`]: manifest({ ...baseFiles, ".npmrc": "//registry:_authToken=x" }) }, "private file")
    for (const path of [".git/config", ".env", ".env.local", "keys/server.pem"]) {
      await expectRefused(["app", "--from", `${link}#code=${await code({ files: { ...baseFiles, [path]: "x" } })}`, "--yes"], undefined, path)
    }
    const parent = await createProject()
    const allowed = await run(["app", "--from", `${link}#code=${await code({ files: { ...baseFiles, ".env.example": "KEY=\n" } })}`, "--yes", "--no-install"], parent)
    expect(allowed.exitCode, allowed.stderr).toBe(0)
  })

  it("refuses a traversal path in the manifest", async () => {
    await expectRefused(["app", "--from", `${origin}/playground?example=kv`, "--yes"], { [`${projects}playground--kv.json`]: manifest({ ...baseFiles, "../evil": "x" }) }, "not inside the project")
  })

  it("refuses a damaged #code instead of dropping the edits", async () => {
    const { result } = await expectRefused(["app", "--from", `${origin}/playground?example=kv#code=not-a-real-code`, "--yes"], undefined, "#code")
    expect(result.urls).toEqual([])
  })

  it("refuses a bad manifest, an unknown example, and a missing package.json", async () => {
    const link = `${origin}/playground?example=kv`
    await expectRefused(["app", "--from", link, "--yes"], { [`${projects}playground--kv.json`]: JSON.stringify({ files: { "package.json": 1 }, schemaVersion: 1 }) }, "not a project manifest")
    await expectRefused(["app", "--from", link, "--yes"], { [`${projects}playground--kv.json`]: JSON.stringify({ files: {}, schemaVersion: 2 }) }, "not a project manifest")
    await expectRefused(["app", "--from", `${origin}/playground?example=nope`, "--yes"], undefined, "answered 404")
    await expectRefused(["app", "--from", link, "--yes"], { [`${projects}playground--kv.json`]: manifest({ "a.ts": "x" }) }, "no package.json")
  })

  it("refuses schemes other than https and local http", async () => {
    for (const from of ["http://evil.com/playground", "file:///etc/passwd", "data:text/plain,hi", "ftp://vitehub.dev/x"]) {
      await expectRefused(["app", "--from", from, "--yes"], undefined, "not allowed")
    }
    const parent = await createProject()
    const routes: Routes = { "http://localhost:3000/_tutorials/projects/playground--kv.json": manifest(baseFiles) }
    const local = await run(["app", "--from", "http://localhost:3000/playground?example=kv", "--yes", "--no-install"], parent, { routes })
    expect(local.exitCode, local.stderr).toBe(0)
  })

  it("follows a same-origin redirect and refuses a cross-origin one", async () => {
    const parent = await createProject()
    const same: Routes = {
      [`${projects}playground--kv.json`]: () => new Response(null, { headers: { location: "/_tutorials/projects/moved.json" }, status: 302 }),
      [`${projects}moved.json`]: manifest(baseFiles),
    }
    const ok = await run(["app", "--from", `${origin}/playground?example=kv`, "--yes", "--no-install"], parent, { routes: same })
    expect(ok.exitCode, ok.stderr).toBe(0)
    await expectRefused(["app", "--from", `${origin}/playground?example=kv`, "--yes"], {
      [`${projects}playground--kv.json`]: () => new Response(null, { headers: { location: "https://evil.example/m.json" }, status: 302 }),
    }, "another origin")
  })

  it("refuses case-insensitive collisions, deep paths, and too many folders", async () => {
    const link = `${origin}/playground?example=kv`
    await expectRefused(["app", "--from", `${link}#code=${await code({ files: { ...baseFiles, "PACKAGE.JSON": "{}" } })}`, "--yes"], undefined, "case-insensitive")
    const deep = `${Array.from({ length: 17 }, (_, index) => `d${index}`).join("/")}/a.txt`
    await expectRefused(["app", "--from", `${link}#code=${await code({ files: { ...baseFiles, [deep]: "x" } })}`, "--yes"], undefined, "deeper than 16")
    const wide = Object.fromEntries(Array.from({ length: 201 }, (_, index) => [`dir${index}/f.txt`, "x"]))
    await expectRefused(["app", "--from", link, "--yes"], { [`${projects}playground--kv.json`]: manifest({ ...baseFiles, ...wide }) }, "The most is 200")
    await expectRefused(["app", "--from", link, "--yes"], { [`${projects}playground--kv.json`]: manifest({ ...baseFiles, server: "x" }) }, "both a file and a folder")
  })

  it("refuses an oversized manifest and too many files", async () => {
    const link = `${origin}/playground?example=kv`
    await expectRefused(["app", "--from", link, "--yes"], { [`${projects}playground--kv.json`]: manifest({ ...baseFiles, "big.txt": "x".repeat(9 * 2 ** 20) }) }, "too big")
    const many = Object.fromEntries(Array.from({ length: 501 }, (_, index) => [`f${index}.txt`, "x"]))
    await expectRefused(["app", "--from", link, "--yes"], { [`${projects}playground--kv.json`]: manifest({ ...baseFiles, ...many }) }, "The most is 500")
  })

  it("refuses a folder that is not empty and never overwrites", async () => {
    const parent = await createProject({ "app/keep.txt": "mine" })
    const result = await run(["app", "--from", `${origin}/playground?example=kv`, "--yes"], parent)
    expect(result.exitCode).toBe(3)
    expect(result.stderr).toContain("SETUP_INIT_TEMPLATE_DIR")
    expect(await readFile(join(parent, "app", "keep.txt"), "utf8")).toBe("mine")
    expect(result.urls).toEqual([])
  })

  it("conflicts with --template and the flags that a project sets", async () => {
    const parent = await createProject()
    for (const extra of [["--template", "agent"], ["--framework", "nuxt"], ["--host", "node"], ["--features", "kv"], ["--option", "kv.x=1"], ["--nuxt-nightly"]]) {
      const result = await run(["app", "--from", `${origin}/playground`, ...extra, "--yes"], parent)
      expect(result.exitCode, extra.join(" ")).toBe(1)
      expect(result.stderr).toContain("CLI_R0003")
      expect(result.stderr).toContain("--from cannot be used with")
    }
  })

  it("needs the folder without a terminal and prompts for it with one", async () => {
    const parent = await createProject()
    const link = `${origin}/playground?example=kv`
    const missing = await run(["--from", link, "--json"], parent)
    expect(missing.exitCode).toBe(2)
    expect(JSON.parse(missing.stdout)).toMatchObject({ missing: [{ field: "dir" }], rerun: expect.stringContaining("--from") })
    const asked: { message: string, defaultValue?: string }[] = []
    const prompts: InitPrompts = {
      confirm: async () => true,
      error: () => {},
      multiselect: async () => [],
      select: async () => { throw new Error("no select") },
      text: async (options) => {
        asked.push({ message: options.message, ...(options.defaultValue === undefined ? {} : { defaultValue: options.defaultValue }) })
        return "picked"
      },
    }
    const result = await run(["--from", link, "--no-install"], parent, { prompts })
    expect(result.exitCode, result.stderr).toBe(0)
    expect(asked).toEqual([{ defaultValue: "kv", message: "Folder of the app" }])
    await mkdir(join(parent, "picked"), { recursive: true })
    expect(existsSync(join(parent, "picked", "package.json"))).toBe(true)
  })
})
