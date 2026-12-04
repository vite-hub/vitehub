import { existsSync } from "node:fs"
import { execFile as execFileCallback } from "node:child_process"
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { delimiter, dirname, join, relative, resolve } from "node:path"
import { promisify } from "node:util"
import { pathToFileURL } from "node:url"

import { build } from "vite"
import { afterAll, describe, expect, it } from "vitest"

import {
  acquireDenoDeploymentLock,
  assertSupportedRelocatedImports,
  denoServerPackagesPlugin,
  finalizeDenoDeploymentOutput,
  type DenoServerPackages,
} from "../src/build/deno-runtime-packages.ts"

const temporaryDirectories: string[] = []

afterAll(async () => {
  await Promise.all(temporaryDirectories.splice(0).map(directory => rm(directory, { force: true, recursive: true })))
})

async function temporaryDirectory(prefix: string) {
  const directory = await mkdtemp(join(tmpdir(), prefix))
  temporaryDirectories.push(directory)
  return directory
}

const execFile = promisify(execFileCallback)

type FinalizeOptions = Parameters<typeof finalizeDenoDeploymentOutput>[0]

/** Finalizes Deno output for a server bundle that keeps no package external unless the test says so. */
function finalize(options: Omit<FinalizeOptions, "serverPackages"> & { serverPackages?: DenoServerPackages }): Promise<void> {
  return finalizeDenoDeploymentOutput({ serverPackages: { bundledPackageDirs: [], externalImports: [] }, ...options })
}

/** Server packages for external imports from one importer; `true` marks a static import. */
function serverImports(importer: string, imports: Record<string, boolean>, bundledPackageDirs: string[] = []): DenoServerPackages {
  return {
    bundledPackageDirs,
    externalImports: Object.entries(imports).map(([specifier, required]) => ({ importer, required, specifier })),
  }
}

async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify(value), "utf8")
}

async function writeRuntimePackage(root: string, name: string, packageJson: Record<string, unknown> = {}): Promise<void> {
  const packageDir = join(root, "node_modules", ...name.split("/"))
  await writeJson(join(packageDir, "package.json"), { name, version: "9.9.9", ...packageJson })
  await writeFile(join(packageDir, "marker"), name, "utf8")
}

async function writeNodeTypesFixture(root: string): Promise<void> {
  await writeRuntimePackage(root, "@types/node")
  await writeFile(join(root, "node_modules/@types/node/index.d.ts"), "export {}\n", "utf8")
}

async function directorySize(directory: string): Promise<number> {
  let size = 0
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    size += entry.isDirectory() ? await directorySize(path) : (await stat(path)).size
  }
  return size
}

interface DeployInvocation {
  args: string[]
  cwd: string
  entry?: boolean
  legacyEntry?: boolean
  libvips?: boolean
  sharp?: boolean
}

function parseDeployInvocation(source: string): DeployInvocation {
  const value: unknown = JSON.parse(source)
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a deployment invocation object.")
  // SAFETY: The preceding runtime validation proves the parsed value is a non-null, non-array object.
  const record = value as Record<string, unknown>
  if (!Array.isArray(record.args) || !record.args.every(argument => typeof argument === "string") || typeof record.cwd !== "string") throw new Error("Expected deployment invocation arguments and cwd.")
  // SAFETY: The preceding validation proves the required DeployInvocation fields have their declared runtime types.
  return { ...record, args: record.args, cwd: record.cwd } as DeployInvocation
}

/** Writes a fake `deno` that logs each call and what the stage holds, and fails its first call unless told otherwise. */
async function writeFakeDeno(bin: string): Promise<void> {
  await mkdir(bin, { recursive: true })
  const fakeDeno = join(bin, "deno")
  await writeFile(fakeDeno, `#!/usr/bin/env node
import { appendFile, readFile } from "node:fs/promises"
import { existsSync } from "node:fs"

const log = process.env.VITEHUB_DENO_INVOCATIONS
const attempts = existsSync(log) ? (await readFile(log, "utf8")).trim().split("\\n").filter(Boolean).length : 0
await appendFile(log, JSON.stringify({
  args: process.argv.slice(2),
  cwd: process.cwd(),
  entry: existsSync("server/index.mjs"),
  legacyEntry: existsSync("server/index.ts"),
  sharp: existsSync("node_modules/@img/sharp-linux-x64/lib/sharp-linux-x64.node"),
  libvips: existsSync("node_modules/@img/sharp-libvips-linux-x64/lib/libvips-cpp.so.8.17.3"),
}) + "\\n")
if (process.env.VITEHUB_DENO_SELF_SIGNAL === "1") process.kill(process.pid, "SIGTERM")
process.exit(process.env.VITEHUB_DENO_ALWAYS_FAIL === "1" || attempts === 0 ? 1 : 0)
`, "utf8")
  await chmod(fakeDeno, 0o755)
}

/** Runs the generated `deploy.mjs` against the fake `deno` and returns its calls. */
async function runDeployRunner(outputDir: string, env: Record<string, string> = {}): Promise<DeployInvocation[]> {
  const directory = await temporaryDirectory("vitehub-deno-deploy-runner-")
  const invocations = join(directory, "invocations.jsonl")
  await writeFakeDeno(join(directory, "bin"))
  await execFile(process.execPath, [join(outputDir, "deploy.mjs")], {
    env: {
      ...process.env,
      DENO_DEPLOY_APP: "",
      DENO_DEPLOY_ORG: "vitehub",
      PATH: `${join(directory, "bin")}${delimiter}${process.env.PATH || ""}`,
      VITEHUB_DENO_INVOCATIONS: invocations,
      ...env,
    },
  })
  return (await readFile(invocations, "utf8")).trim().split("\n").map(parseDeployInvocation)
}

describe("Deno deployment output", () => {
  it("records bundled packages and external imports from the server module graph", async () => {
    const root = await temporaryDirectory("vitehub-deno-server-graph-")
    const entry = join(root, "server.js")
    await writeJson(join(root, "package.json"), { type: "module" })
    for (const name of ["bundled-lib", "@scope/bundled"]) {
      await writeRuntimePackage(root, name, { exports: "./index.js", type: "module" })
      await writeFile(join(root, "node_modules", ...name.split("/"), "index.js"), `export default ${JSON.stringify(name)}\n`)
    }
    await writeFile(entry, [
      'import bundled from "bundled-lib"',
      'import scoped from "@scope/bundled"',
      'import "static-external/subpath"',
      'export const load = () => import("lazy-external")',
      'const unused = () => import("shaken-external")',
      "export default [bundled, scoped]",
      "",
    ].join("\n"))
    let packages: DenoServerPackages | undefined

    await build({
      build: { rollupOptions: { external: ["lazy-external", "shaken-external", "static-external/subpath"] }, ssr: entry, write: false },
      configFile: false,
      logLevel: "silent",
      plugins: [denoServerPackagesPlugin((result) => { packages = result })],
      root,
      ssr: { noExternal: true },
    })

    expect(packages).toEqual({
      bundledPackageDirs: [join(root, "node_modules/@scope/bundled"), join(root, "node_modules/bundled-lib")],
      externalImports: [
        { importer: entry, required: true, specifier: "static-external/subpath" },
        { importer: entry, required: false, specifier: "lazy-external" },
      ],
    })
  })

  it("accepts import-shaped member calls in relocated entrypoints", () => {
    expect(() => assertSupportedRelocatedImports(`
loader . import("member-package")
loader . import(path)
loader /* receiver */ . /* call */ import(path)
`, "application entrypoint")).not.toThrow()
  })

  it("records externals that Nitro keeps as resolved files", () => {
    // Nitro's externals resolver can keep an external as its resolved file path or file URL, and Rollup marks it `isExternal`.
    const entry = "/app/server/api.ts"
    const sharp = "file:///app/node_modules/.pnpm/sharp@1/node_modules/sharp/dist/index.mjs"
    const lazy = "/app/node_modules/@scope/lazy/index.js"
    const shaken = "/app/node_modules/shaken/index.js"
    const unusedStatic = "/app/node_modules/missing-static/index.js"
    const unusedDynamic = "file:///app/node_modules/missing-dynamic/index.js"
    const modules = new Map([
      [entry, { code: "", dynamicallyImportedIds: [lazy, unusedDynamic], importedIds: [sharp, shaken, unusedStatic], isExternal: false }],
      [sharp, { code: null, dynamicallyImportedIds: [], importedIds: [], isExternal: true }],
      [lazy, { code: null, dynamicallyImportedIds: [], importedIds: [], isExternal: true }],
      [shaken, { code: "", dynamicallyImportedIds: [], importedIds: [], isExternal: false }],
      [unusedStatic, { code: null, dynamicallyImportedIds: [], importedIds: [], isExternal: true }],
      [unusedDynamic, { code: null, dynamicallyImportedIds: [], importedIds: [], isExternal: true }],
    ])
    let packages: DenoServerPackages | undefined
    const plugin = denoServerPackagesPlugin((result) => { packages = result })

    plugin.generateBundle.call({ getModuleInfo: id => modules.get(id) ?? null }, {}, {
      "index.mjs": { code: "", dynamicImports: [lazy], imports: [sharp], moduleIds: [entry], modules: {}, type: "chunk" },
    })

    expect(packages).toEqual({
      bundledPackageDirs: [],
      externalImports: [
        { importer: "/app/node_modules/.pnpm/sharp@1/node_modules/sharp/dist/index.mjs", required: true, specifier: "sharp" },
        { importer: lazy, required: false, specifier: "@scope/lazy" },
      ],
    })
  })

  it("stages packages loaded through createRequire aliases in the server graph", async () => {
    const root = await temporaryDirectory("vitehub-deno-create-require-alias-")
    const entry = join(root, "server.js")
    await writeJson(join(root, "package.json"), { type: "module" })
    await writeRuntimePackage(root, "aliased-runtime")
    await writeRuntimePackage(root, "unknown-base")
    await writeFile(entry, [
      'import { createRequire as makeRequire } from "node:module"',
      "const load = makeRequire(import.meta.url)",
      'load("aliased-runtime")',
      'try { load("missing-probe") } catch {}',
      'const unknown = makeRequire(globalThis.runtimeBase)',
      'unknown("unknown-base")',
      'load.resolve("resolve-only")',
      'other.load("member-only")',
      'const text = \'load("string-only")\'',
      "console.log(text)",
    ].join("\n"))
    let packages: DenoServerPackages | undefined

    await build({
      build: { outDir: join(root, ".output/server"), rollupOptions: { output: { entryFileNames: "index.mjs" } }, ssr: entry },
      configFile: false,
      logLevel: "silent",
      plugins: [denoServerPackagesPlugin((result) => { packages = result })],
      root,
      ssr: { noExternal: true },
    })

    expect(packages?.externalImports).toEqual([
      { importer: entry, required: false, specifier: "aliased-runtime" },
      { importer: entry, required: false, specifier: "missing-probe" },
    ])
    await finalize({ rootDir: root, serverPackages: packages })
    await expect(readFile(join(root, ".output/node_modules/aliased-runtime/marker"), "utf8")).resolves.toBe("aliased-runtime")
    expect(existsSync(join(root, ".output/node_modules/missing-probe"))).toBe(false)
    expect(existsSync(join(root, ".output/node_modules/unknown-base"))).toBe(false)
  })

  it.each(["factory re-export", "exported require alias"])("stages createRequire calls across modules through %s", async (kind) => {
    const root = await temporaryDirectory("vitehub-deno-cross-module-require-")
    const entry = join(root, "consumer/index.js")
    const factory = join(root, "factory/index.js")
    const base = kind === "factory re-export" ? entry : factory
    await writeJson(join(root, "package.json"), { type: "module" })
    await writeRuntimePackage(root, "shared-runtime", { version: "1" })
    await writeRuntimePackage(dirname(base), "shared-runtime", { version: "2" })
    await mkdir(dirname(entry), { recursive: true })
    await mkdir(dirname(factory), { recursive: true })
    await writeFile(factory, kind === "factory re-export"
      ? 'export { createRequire as makeRequire } from "node:module"\n'
      : 'import { createRequire } from "node:module"\nexport const load = createRequire(import.meta.url)\n')
    await writeFile(entry, [
      kind === "factory re-export"
        ? 'import { makeRequire } from "../factory/index.js"\nconst load = makeRequire(import.meta.url)'
        : 'import { load } from "../factory/index.js"',
      'export function retained() { return load("shared-runtime") }',
      'function dead() { return load("shaken-runtime") }',
      "",
    ].join("\n"))
    let packages: DenoServerPackages | undefined

    await build({
      build: { outDir: join(root, ".output/server"), rollupOptions: { output: { entryFileNames: "index.mjs" } }, ssr: entry },
      configFile: false,
      logLevel: "silent",
      plugins: [denoServerPackagesPlugin((result) => { packages = result })],
      root,
      ssr: { noExternal: true },
    })

    expect(packages?.externalImports).toEqual([{ importer: base, required: false, specifier: "shared-runtime" }])
    await finalize({ rootDir: root, serverPackages: packages })
    const staged = JSON.parse(await readFile(join(root, ".output/node_modules/shared-runtime/package.json"), "utf8"))
    expect(staged.version).toBe("2")
    expect(existsSync(join(root, ".output/node_modules/shaken-runtime"))).toBe(false)
  })

  it("ignores a tree-shaken dynamic edge to a different installation of a retained static external", async () => {
    const root = await temporaryDirectory("vitehub-deno-shaken-external-")
    const unused = join(root, "unused/index.js")
    const used = join(root, "used/index.js")
    await writeRuntimePackage(dirname(unused), "shared-external", { version: "1" })
    await writeRuntimePackage(dirname(used), "shared-external", { version: "2" })
    await mkdir(join(root, ".output/server"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), 'import "shared-external"\n')
    const modules = new Map([
      [unused, { code: "", dynamicallyImportedIds: ["shared-external"], importedIds: [] }],
      [used, { code: "", dynamicallyImportedIds: [], importedIds: ["shared-external"] }],
    ])
    let packages: DenoServerPackages | undefined

    denoServerPackagesPlugin((result) => { packages = result }).generateBundle.call({ getModuleInfo: id => modules.get(id) ?? null }, {}, {
      "index.mjs": { code: "", dynamicImports: [], imports: ["shared-external"], moduleIds: [unused, used], modules: {}, type: "chunk" },
    })

    expect(packages?.externalImports).toEqual([{ importer: used, required: true, specifier: "shared-external" }])
    await finalize({ rootDir: root, serverPackages: packages })
    const staged = JSON.parse(await readFile(join(root, ".output/node_modules/shared-external/package.json"), "utf8"))
    expect(staged.version).toBe("2")
  })

  it.each(["path", "file URL", "relative URL"])("resolves createRequire calls from their %s base", async (kind) => {
    const root = await temporaryDirectory("vitehub-deno-create-require-base-")
    const entry = join(root, "server.js")
    const base = join(root, "scope/entry.js")
    await writeJson(join(root, "package.json"), { type: "module" })
    await writeRuntimePackage(root, "scoped-runtime", { version: "1" })
    await writeRuntimePackage(dirname(base), "scoped-runtime", { version: "2" })
    const argument = kind === "path" ? JSON.stringify(base)
      : kind === "file URL" ? JSON.stringify(pathToFileURL(base).href)
      : 'new URL("./scope/entry.js", import.meta.url)'
    await writeFile(entry, `import { createRequire as makeRequire } from "node:module"
const load = makeRequire(${argument})
console.log(load("scoped-runtime"))
`)
    let packages: DenoServerPackages | undefined

    await build({
      build: { outDir: join(root, ".output/server"), rollupOptions: { output: { entryFileNames: "index.mjs" } }, ssr: entry },
      configFile: false,
      logLevel: "silent",
      plugins: [denoServerPackagesPlugin((result) => { packages = result })],
      root,
      ssr: { noExternal: true },
    })

    expect(packages?.externalImports).toEqual([{ importer: base, required: false, specifier: "scoped-runtime" }])
    await finalize({ rootDir: root, serverPackages: packages })
    const staged = JSON.parse(await readFile(join(root, ".output/node_modules/scoped-runtime/package.json"), "utf8"))
    expect(staged.version).toBe("2")
  })

  it("ignores a tree-shaken createRequire call to a different installation", async () => {
    const root = await temporaryDirectory("vitehub-deno-shaken-create-require-")
    const entry = join(root, "server.js")
    const unused = join(root, "unused/index.js")
    const used = join(root, "used/index.js")
    await writeJson(join(root, "package.json"), { type: "module" })
    await writeRuntimePackage(dirname(unused), "shared-runtime", { version: "1" })
    await writeRuntimePackage(dirname(used), "shared-runtime", { version: "2" })
    await writeFile(unused, `import { createRequire } from "node:module"
const load = createRequire(import.meta.url)
function dead() { return load("shared-runtime") }
export const retained = true
`)
    await writeFile(used, `import { createRequire } from "node:module"
const load = createRequire(import.meta.url)
export function retained() { return load("shared-runtime") }
`)
    await writeFile(entry, `import { retained } from "./unused/index.js"
import { retained as load } from "./used/index.js"
console.log(retained, load())
`)
    let packages: DenoServerPackages | undefined

    await build({
      build: { outDir: join(root, ".output/server"), rollupOptions: { output: { entryFileNames: "index.mjs" } }, ssr: entry },
      configFile: false,
      logLevel: "silent",
      plugins: [denoServerPackagesPlugin((result) => { packages = result })],
      root,
      ssr: { noExternal: true },
    })

    expect(packages?.externalImports).toEqual([{ importer: used, required: false, specifier: "shared-runtime" }])
    await finalize({ rootDir: root, serverPackages: packages })
    const staged = JSON.parse(await readFile(join(root, ".output/node_modules/shared-runtime/package.json"), "utf8"))
    expect(staged.version).toBe("2")
  })

  it("stages literal imports with import attributes without resolving member calls", async () => {
    const root = await temporaryDirectory("vitehub-deno-import-options-")
    await writeRuntimePackage(root, "data-package")
    await writeRuntimePackage(root, "commonjs-runtime")
    await mkdir(join(root, ".output/server"), { recursive: true })
    await mkdir(join(root, ".vitehub/schedule"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, ".vitehub/schedule/helper.cjs"), 'module.exports = require("commonjs-runtime")\n', "utf8")
    await writeFile(join(root, ".vitehub/schedule/deno-cron.mjs"), `
import "./helper.cjs"
const importOptions = { with: { type: "json" } }
const loader = { import: () => {}, require: Object.assign(() => {}, { resolve: () => {} }) }
loader.import("member-data", importOptions)
loader . require("member-require")
loader ?. require . resolve("member-resolve")
class Loader { #import = () => {}; load() { this.#import("private-member-data", importOptions) } }
await import("data-package", { with: { type: "json" } })
`, "utf8")
    await writeFile(join(root, "main.ts"), 'await import("./schedule/deno-cron.mjs")\nawait import("./server/index.mjs")\n', "utf8")

    await finalize({ rootDir: root })

    await expect(readFile(join(root, ".output/node_modules/data-package/marker"), "utf8")).resolves.toBe("data-package")
    await expect(readFile(join(root, ".output/node_modules/commonjs-runtime/marker"), "utf8")).resolves.toBe("commonjs-runtime")
    expect(existsSync(join(root, ".output/node_modules/member-data"))).toBe(false)
    expect(existsSync(join(root, ".output/node_modules/member-require"))).toBe(false)
    expect(existsSync(join(root, ".output/node_modules/member-resolve"))).toBe(false)
    expect(existsSync(join(root, ".output/node_modules/private-member-data"))).toBe(false)
  })

  it("stages explicit Deno Schedule entrypoints for local runs and deployment", async () => {
    const root = await temporaryDirectory("vitehub-deno-schedule-")
    await mkdir(join(root, ".output/server"), { recursive: true })
    await mkdir(join(root, ".vitehub/schedule"), { recursive: true })
    await mkdir(join(root, "server/schedules"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, "server/schedules/heartbeat.ts"), 'import { randomUUID } from "node:crypto"\nexport default { run() { return `heartbeat-${randomUUID()}` } }\n', "utf8")
    await writeFile(join(root, ".vitehub/schedule/registry.mjs"), 'export default { heartbeat: () => import("../../server/schedules/heartbeat.ts") }\n', "utf8")
    await writeFile(join(root, ".vitehub/schedule/deno-cron.mjs"), 'import registry from "./registry.mjs"\nglobalThis.schedule = registry.heartbeat\n', "utf8")
    await mkdir(join(root, "server"), { recursive: true })
    await writeFile(join(root, "server/instrumentation.ts"), 'Object.assign(globalThis, { instrumented: "application-helper" })\n', "utf8")
    await writeFile(join(root, "main.ts"), 'import "./server/instrumentation.ts"\nawait import("./schedule/deno-cron.mjs")\nawait import("./server/index.mjs")\n', "utf8")

    await finalize({ rootDir: root })

    const applicationBundle = await readFile(join(root, ".output/main.ts"), "utf8")
    expect(applicationBundle).toMatch(/^\/\/ @ts-nocheck/)
    expect(applicationBundle).toContain("application-helper")
    expect(applicationBundle).not.toContain("./instrumentation.ts")
    expect(applicationBundle).toContain("./schedule/deno-cron.mjs")
    const scheduleBundle = await readFile(join(root, ".output/schedule/deno-cron.mjs"), "utf8")
    expect(scheduleBundle).toContain("heartbeat")
    expect(scheduleBundle).toContain('from "node:crypto"')
    expect(scheduleBundle).not.toContain("./registry.mjs")
    expect(scheduleBundle).not.toContain("../../server/schedules/heartbeat.ts")
    await expect(readFile(join(root, ".output/deno.json"), "utf8").then(JSON.parse)).resolves.toMatchObject({
      compilerOptions: { types: ["./node_modules/@types/node/index.d.ts"] },
      deploy: { runtime: { mode: "dynamic", entrypoint: "./main.ts", cwd: "." } },
      tasks: { start: "deno run --unstable-cron -A ./main.ts" },
    })
    await execFile("deno", ["check", "--config", "deno.json", "main.ts"], { cwd: join(root, ".output") })
    const [creation] = await runDeployRunner(join(root, ".output"), { DENO_DEPLOY_APP: "schedule" })
    expect(creation!.args.join(" ")).toContain(" --entrypoint main.ts ")
  }, 30_000)

  it("writes the Deno entrypoint that registers Schedules when the project has no main.ts", async () => {
    const root = await temporaryDirectory("vitehub-deno-default-entry-")
    await mkdir(join(root, ".output/server"), { recursive: true })
    await mkdir(join(root, ".vitehub/schedule"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), "globalThis.order = [...globalThis.order ?? [], \"server\"]\n", "utf8")
    await writeFile(join(root, ".vitehub/schedule/deno-cron.mjs"), "globalThis.order = [...globalThis.order ?? [], \"cron\"]\n", "utf8")

    await finalize({ hasScheduleIntegration: true, rootDir: root })

    await expect(readFile(join(root, ".output/deno.json"), "utf8").then(JSON.parse)).resolves.toMatchObject({
      deploy: { runtime: { entrypoint: "./main.ts" } },
      tasks: { start: "deno run --unstable-cron -A ./main.ts" },
    })
    const { stdout } = await execFile("deno", ["eval", "await import(\"./main.ts\"); console.log(globalThis.order.join(\",\"))"], { cwd: join(root, ".output") })
    expect(stdout.trim()).toBe("cron,server")
  }, 30_000)

  it("stages retained Schedule sources with Deno deployment output", async () => {
    const root = await temporaryDirectory("vitehub-deno-schedule-sources-")
    const publishedSource = join(root, ".vitehub/schedule/sources/workspace/report.txt")
    await mkdir(join(root, ".output/server"), { recursive: true })
    await mkdir(dirname(publishedSource), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), "void 0\n", "utf8")
    await writeFile(publishedSource, "retained source\n", "utf8")
    await writeFile(join(root, ".vitehub/schedule/deno-cron.mjs"), `globalThis.scheduleSource = ${JSON.stringify(publishedSource)}\n`, "utf8")
    await writeFile(join(root, "main.ts"), 'await import("./schedule/deno-cron.mjs")\nawait import("./server/index.mjs")\n', "utf8")

    await finalize({ hasScheduleIntegration: true, rootDir: root })

    const scheduleBundle = await readFile(join(root, ".output/schedule/deno-cron.mjs"), "utf8")
    const runtimeSource = scheduleBundle.match(/"(\.\/\.vitehub\/schedule\/sources\/workspace\/report\.txt)"/)?.[1]
    expect(runtimeSource).toBe("./.vitehub/schedule/sources/workspace/report.txt")
    expect(scheduleBundle).not.toContain(publishedSource)
    await expect(readFile(resolve(root, ".output", runtimeSource!), "utf8")).resolves.toBe("retained source\n")
  })

  it("accepts static imports of staged Deno Schedule output", async () => {
    const root = await temporaryDirectory("vitehub-deno-static-schedule-import-")
    await mkdir(join(root, ".output/server"), { recursive: true })
    await mkdir(join(root, ".vitehub/schedule"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, ".vitehub/schedule/deno-cron.mjs"), "globalThis.scheduleLoaded = true\n", "utf8")
    await writeFile(join(root, "main.ts"), 'import "./schedule/deno-cron.mjs"\nawait import("./server/index.mjs")\n', "utf8")

    await finalize({ rootDir: root })

    await expect(readFile(join(root, ".output/main.ts"), "utf8"))
      .resolves.toContain('import "./schedule/deno-cron.mjs"')
  })

  it("rejects Deno Schedule entrypoints that do not start the staged server", async () => {
    const root = await temporaryDirectory("vitehub-deno-missing-server-import-")
    await mkdir(join(root, ".output/server"), { recursive: true })
    await mkdir(join(root, ".vitehub/schedule"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, ".vitehub/schedule/deno-cron.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, "main.ts"), 'import "./schedule/deno-cron.mjs"\n', "utf8")

    await expect(finalize({ rootDir: root }))
      .rejects.toThrow('application entrypoint to import "./server/index.mjs"')
  })

  it("rejects required Deno imports deferred inside uncalled functions", async () => {
    const root = await temporaryDirectory("vitehub-deno-deferred-entry-")
    await mkdir(join(root, ".output/server"), { recursive: true })
    await mkdir(join(root, ".vitehub/schedule"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, ".vitehub/schedule/deno-cron.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, "main.ts"), [
      'export async function startSchedule() { await import("./schedule/deno-cron.mjs") }',
      'export async function startServer() { await import("./server/index.mjs") }',
    ].join("\n"), "utf8")

    await expect(finalize({ hasScheduleIntegration: true, rootDir: root }))
      .rejects.toThrow('application entrypoint to import "./schedule/deno-cron.mjs"')
  })

  it("rejects required Deno imports deferred inside concise arrows", async () => {
    const root = await temporaryDirectory("vitehub-deno-deferred-arrow-entry-")
    await mkdir(join(root, ".output/server"), { recursive: true })
    await mkdir(join(root, ".vitehub/schedule"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, ".vitehub/schedule/deno-cron.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, "main.ts"), [
      'export const startSchedule = () => import("./schedule/deno-cron.mjs")',
      'await import("./server/index.mjs")',
    ].join("\n"), "utf8")

    await expect(finalize({ hasScheduleIntegration: true, rootDir: root }))
      .rejects.toThrow('application entrypoint to import "./schedule/deno-cron.mjs"')
  })

  it("rejects conditionally executed relocated imports", async () => {
    const root = await temporaryDirectory("vitehub-deno-conditional-entry-")
    await mkdir(join(root, ".output/server"), { recursive: true })
    await mkdir(join(root, ".vitehub/schedule"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, ".vitehub/schedule/deno-cron.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, "main.ts"), [
      'await (globalThis.enabled && import("./schedule/deno-cron.mjs"))',
      'await import("./server/index.mjs")',
    ].join("\n"), "utf8")

    await expect(finalize({ rootDir: root }))
      .rejects.toThrow('application entrypoint to import "./schedule/deno-cron.mjs"')
  })

  it("rejects relocated imports beneath unbraced control statements", async () => {
    const root = await temporaryDirectory("vitehub-deno-unbraced-entry-")
    await mkdir(join(root, ".output/server"), { recursive: true })
    await mkdir(join(root, ".vitehub/schedule"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, ".vitehub/schedule/deno-cron.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, "main.ts"), 'if (globalThis.enabled)\n  await import("./schedule/deno-cron.mjs")\nawait import("./server/index.mjs")\n', "utf8")

    await expect(finalize({ rootDir: root }))
      .rejects.toThrow('application entrypoint to import "./schedule/deno-cron.mjs"')
  })

  it("rejects computed require calls before relocation", () => {
    expect(() => assertSupportedRelocatedImports('const target = "./helper.cjs"; require(target)', "application entrypoint"))
      .toThrow("unsupported computed require")
  })

  it("bundles package import mappings into relocated entrypoints", async () => {
    const root = await temporaryDirectory("vitehub-deno-package-imports-")
    await writeNodeTypesFixture(root)
    await writeJson(join(root, "package.json"), { imports: { "#config": "./config.ts", "#value": "./value.ts" } })
    await writeFile(join(root, "config.ts"), 'export { default } from "#value"\n', "utf8")
    await writeFile(join(root, "value.ts"), 'export default "mapped-config"\n', "utf8")
    await mkdir(join(root, ".output/server"), { recursive: true })
    await mkdir(join(root, ".vitehub/schedule"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, ".vitehub/schedule/deno-cron.mjs"), 'import config from "#config"\nglobalThis.scheduleConfig = config\n', "utf8")
    await writeFile(join(root, "main.ts"), 'import config from "#config"\nglobalThis.entryConfig = config\nawait import("./schedule/deno-cron.mjs")\nawait import("./server/index.mjs")\n', "utf8")

    await finalize({ rootDir: root })

    await expect(readFile(join(root, ".output/main.ts"), "utf8")).resolves.toContain("mapped-config")
    await expect(readFile(join(root, ".output/schedule/deno-cron.mjs"), "utf8")).resolves.toContain("mapped-config")
  })

  it("preserves Deno specifiers and stages packages reached through private imports", async () => {
    const root = await temporaryDirectory("vitehub-deno-native-imports-")
    const packageDir = join(root, "node_modules", "image-package")
    await Promise.all([
      mkdir(join(root, ".output/server"), { recursive: true }),
      mkdir(join(root, ".vitehub/schedule"), { recursive: true }),
      mkdir(packageDir, { recursive: true }),
    ])
    await writeJson(join(root, "package.json"), {
      imports: { "#image/*": { import: "image-package/*", default: "./unused.js" } },
    })
    await writeJson(join(packageDir, "package.json"), { name: "image-package", version: "1.0.0", exports: { "./asset": "./index.mjs" } })
    await writeFile(join(packageDir, "index.mjs"), 'export default new URL("./asset.txt", import.meta.url)\n')
    await writeFile(join(packageDir, "asset.txt"), "image asset")
    await writeFile(join(root, ".output/server/index.mjs"), "void 0\n")
    const imports = 'import "npm:chalk@5"\nimport "jsr:@std/path"\nimport image from "#image/asset"\nglobalThis.image = image\n'
    await writeFile(join(root, ".vitehub/schedule/deno-cron.mjs"), imports)
    await writeFile(join(root, "main.ts"), `${imports}await import("./schedule/deno-cron.mjs")\nawait import("./server/index.mjs")\n`)

    await finalize({ rootDir: root })

    for (const entry of ["main.ts", "schedule/deno-cron.mjs"]) {
      const output = await readFile(join(root, ".output", entry), "utf8")
      for (const specifier of ["npm:chalk@5", "jsr:@std/path", "image-package/asset"]) {
        expect(output).toContain(JSON.stringify(specifier))
      }
    }
    await expect(readFile(join(root, ".output/node_modules/image-package/asset.txt"), "utf8")).resolves.toBe("image asset")
  })

  it.each(["application", "schedule"])("stages %s externals from their original importer", async (target) => {
    const root = await temporaryDirectory(`vitehub-deno-${target}-external-importer-`)
    const helperDir = join(root, "packages/helper")
    await writeJson(join(root, "package.json"), {})
    await writeRuntimePackage(root, "nested-only")
    await writeFile(join(root, "node_modules/nested-only/marker"), "root", "utf8")
    await writeJson(join(helperDir, "node_modules/nested-only/package.json"), {
      name: "nested-only",
      version: "2",
    })
    await writeFile(join(helperDir, "node_modules/nested-only/marker"), "nested", "utf8")
    await mkdir(join(helperDir, "src"), { recursive: true })
    await writeFile(join(helperDir, "src/index.ts"), 'import "nested-only"\n', "utf8")
    await mkdir(join(root, ".output/server"), { recursive: true })
    await mkdir(join(root, ".vitehub/schedule"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), "void 0\n", "utf8")
    await writeFile(
      join(root, ".vitehub/schedule/deno-cron.mjs"),
      target === "schedule" ? 'import "#helper"\n' : "void 0\n",
      "utf8",
    )
    await writeFile(join(root, "main.ts"), [
      ...(target === "application" ? ['import "#helper"'] : []),
      'await import("./schedule/deno-cron.mjs")',
      'await import("./server/index.mjs")',
      "",
    ].join("\n"), "utf8")

    await finalize({
      alias: [{ find: "#helper", replacement: join(helperDir, "src/index.ts") }],
      rootDir: root,
    })

    await expect(readFile(join(root, ".output/node_modules/nested-only/marker"), "utf8")).resolves.toBe("nested")
  })

  it.each(["application", "schedule"])("rejects package conflicts between the generated server and the %s bundle", async (target) => {
    const root = await temporaryDirectory(`vitehub-deno-${target}-server-conflict-`)
    const helperDir = join(root, "packages/helper")
    await writeJson(join(root, "package.json"), {})
    await writeRuntimePackage(root, "shared-runtime")
    await writeJson(join(helperDir, "node_modules/shared-runtime/package.json"), {
      name: "shared-runtime",
      version: "2",
    })
    await mkdir(join(helperDir, "src"), { recursive: true })
    await writeFile(join(helperDir, "src/index.ts"), 'import "shared-runtime"\n', "utf8")
    await mkdir(join(root, ".output/server"), { recursive: true })
    await mkdir(join(root, ".vitehub/schedule"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), 'import "shared-runtime"\n', "utf8")
    await writeFile(
      join(root, ".vitehub/schedule/deno-cron.mjs"),
      target === "schedule" ? 'import "#helper"\n' : "void 0\n",
      "utf8",
    )
    await writeFile(join(root, "main.ts"), [
      ...(target === "application" ? ['import "#helper"'] : []),
      'await import("./schedule/deno-cron.mjs")',
      'await import("./server/index.mjs")',
      "",
    ].join("\n"), "utf8")

    await expect(finalize({
      alias: [{ find: "#helper", replacement: join(helperDir, "src/index.ts") }],
      rootDir: root,
      serverPackages: serverImports(join(root, "server/api.ts"), { "shared-runtime": true }),
    })).rejects.toThrow('Deno output imports "shared-runtime" from multiple package installations')
  })

  it("does not stage package installations whose code is already bundled", async () => {
    const root = await temporaryDirectory("vitehub-deno-server-inline-conflict-")
    const first = join(root, "node_modules/.pnpm/shared-runtime@1/node_modules/shared-runtime")
    const second = join(root, "node_modules/.pnpm/shared-runtime@2/node_modules/shared-runtime")
    await writeJson(join(root, "package.json"), {})
    await writeJson(join(first, "package.json"), { name: "shared-runtime", version: "1" })
    await writeJson(join(second, "package.json"), { name: "shared-runtime", version: "2" })
    await mkdir(join(root, ".output/server"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), "void 0\n")

    await expect(finalize({ rootDir: root, serverPackages: { bundledPackageDirs: [first, second], externalImports: [] } })).resolves.toBeUndefined()
    expect(existsSync(join(root, ".output/node_modules/shared-runtime"))).toBe(false)
  })

  it("rejects computed local application imports that cannot survive relocation", async () => {
    const root = await temporaryDirectory("vitehub-deno-computed-entry-")
    await mkdir(join(root, ".output/server"), { recursive: true })
    await mkdir(join(root, ".vitehub/schedule"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, ".vitehub/schedule/deno-cron.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, "main.ts"), 'await import(new URL("./helper.ts", import.meta.url).href)\n', "utf8")

    await expect(finalize({ rootDir: root })).rejects.toThrow(
      'unsupported computed local import "./helper.ts"',
    )
  })

  it("rejects application entrypoints that do not load staged Deno Schedule output", async () => {
    const root = await temporaryDirectory("vitehub-deno-missing-schedule-import-")
    await mkdir(join(root, ".output/server"), { recursive: true })
    await mkdir(join(root, ".vitehub/schedule"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, ".vitehub/schedule/deno-cron.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, "main.ts"), 'await import("./server/index.mjs")\n', "utf8")

    await expect(finalize({ rootDir: root })).rejects.toThrow(
      'application entrypoint to import "./schedule/deno-cron.mjs"',
    )
    expect(existsSync(join(root, ".output/main.ts"))).toBe(false)
  })

  it("accepts relocated URL imports for staged Deno Schedule output", async () => {
    const root = await temporaryDirectory("vitehub-deno-url-schedule-import-")
    await writeNodeTypesFixture(root)
    await mkdir(join(root, ".output/server"), { recursive: true })
    await mkdir(join(root, ".vitehub/schedule"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, ".vitehub/schedule/deno-cron.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, "main.ts"), [
      'await import(new URL(`./schedule/deno-cron.mjs`, import.meta.url).href)',
      'await import(new URL(`./server/index.mjs`, import.meta.url).href)',
      "",
    ].join("\n"), "utf8")

    await finalize({ rootDir: root })

    await expect(readFile(join(root, ".output/main.ts"), "utf8"))
      .resolves.toContain('new URL(`./schedule/deno-cron.mjs`, import.meta.url).href')
  })

  it("rejects computed local imports in relocated Schedule bundles", async () => {
    const root = await temporaryDirectory("vitehub-deno-computed-schedule-")
    await mkdir(join(root, ".output/server"), { recursive: true })
    await mkdir(join(root, ".vitehub/schedule"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, ".vitehub/schedule/deno-cron.mjs"), 'await import(new URL("./helper.ts", import.meta.url).href)\n', "utf8")
    await writeFile(join(root, "main.ts"), 'await import("./schedule/deno-cron.mjs")\nawait import("./server/index.mjs")\n', "utf8")

    await expect(finalize({ rootDir: root })).rejects.toThrow(
      'Deno Schedule bundle contains an unsupported computed local import "./helper.ts"',
    )
    expect(existsSync(join(root, ".output/schedule/deno-cron.mjs"))).toBe(false)
  })

  it("rejects computed application imports through an intermediate base", async () => {
    const root = await temporaryDirectory("vitehub-deno-computed-base-")
    await mkdir(join(root, ".output/server"), { recursive: true })
    await mkdir(join(root, ".vitehub/schedule"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, ".vitehub/schedule/deno-cron.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, "main.ts"), 'const base = import.meta.url\nawait import(new URL("./helper.ts", base).href)\n', "utf8")

    await expect(finalize({ hasScheduleIntegration: true, rootDir: root })).rejects.toThrow(
      "unsupported computed import",
    )
  })

  it("rejects computed imports whose first operand is a string literal", async () => {
    const root = await temporaryDirectory("vitehub-deno-computed-string-")
    await mkdir(join(root, ".output/server"), { recursive: true })
    await mkdir(join(root, ".vitehub/schedule"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, ".vitehub/schedule/deno-cron.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, "main.ts"), 'await import("./helper.ts".slice(0))\n', "utf8")

    await expect(finalize({ hasScheduleIntegration: true, rootDir: root })).rejects.toThrow(
      "unsupported computed import",
    )
  })

  it("rejects computed imports nested in dynamic import options", () => {
    expect(() => assertSupportedRelocatedImports(
      'await import("data-package", makeOptions(import("./" + helper)))',
      "application entrypoint",
    )).toThrow(
      "unsupported computed import",
    )
  })

  it("rejects computed local application imports inside template interpolations", async () => {
    const root = await temporaryDirectory("vitehub-deno-computed-template-entry-")
    await mkdir(join(root, ".output/server"), { recursive: true })
    await mkdir(join(root, ".vitehub/schedule"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, ".vitehub/schedule/deno-cron.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, "main.ts"), '`${await import(new URL("./helper.ts", import.meta.url).href)}`\n', "utf8")

    await expect(finalize({ hasScheduleIntegration: true, rootDir: root })).rejects.toThrow(
      'unsupported computed local import "./helper.ts"',
    )
  })

  it("rejects computed imports retained from bundled application helpers", async () => {
    const root = await temporaryDirectory("vitehub-deno-computed-helper-")
    await mkdir(join(root, ".output/server"), { recursive: true })
    await mkdir(join(root, ".vitehub/schedule"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, ".vitehub/schedule/deno-cron.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, "helper.ts"), 'const base = import.meta.url\nawait import(new URL("./child.ts", base).href)\n', "utf8")
    await writeFile(join(root, "main.ts"), 'import "./helper.ts"\nawait import("./schedule/deno-cron.mjs")\nawait import("./server/index.mjs")\n', "utf8")

    await expect(finalize({ hasScheduleIntegration: true, rootDir: root })).rejects.toThrow(
      "unsupported computed import",
    )
    expect(existsSync(join(root, ".output/main.ts"))).toBe(false)
  })

  it("ignores inert computed-import text in Deno application entrypoints", async () => {
    const root = await temporaryDirectory("vitehub-deno-inert-import-")
    await mkdir(join(root, ".output/server"), { recursive: true })
    await mkdir(join(root, ".vitehub/schedule"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, ".vitehub/schedule/deno-cron.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, "main.ts"), 'const example = `import(new URL("./example.ts", import.meta.url).href)`\n// import(new URL("./comment.ts", import.meta.url).href)\nawait import("./schedule/deno-cron.mjs")\nawait import("./server/index.mjs")\n', "utf8")

    await expect(finalize({ hasScheduleIntegration: true, rootDir: root })).resolves.toBeUndefined()
  })

  it("rejects custom alias resolvers only when a staged entrypoint uses the alias", async () => {
    const root = await temporaryDirectory("vitehub-deno-custom-alias-")
    await mkdir(join(root, ".output/server"), { recursive: true })
    await mkdir(join(root, ".vitehub/schedule"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), "void 0\n", "utf8")

    await expect(finalize({ rootDir: root })).resolves.toBeUndefined()

    await writeFile(join(root, ".vitehub/schedule/deno-cron.mjs"), 'import "#server-only"\n', "utf8")
    await writeFile(join(root, "main.ts"), 'await import("./schedule/deno-cron.mjs")\nawait import("./server/index.mjs")\n', "utf8")
    await writeFile(join(root, "server.ts"), "void 0\n", "utf8")
    const alias = [
      { customResolver: true, find: "#client-only", replacement: join(root, "client.ts") },
      { find: "#server-only", replacement: join(root, "server.ts") },
    ]
    await expect(finalize({ alias, hasScheduleIntegration: true, rootDir: root })).resolves.toBeUndefined()

    alias[1]!.customResolver = true
    await expect(finalize({ alias, hasScheduleIntegration: true, rootDir: root })).rejects.toThrow(
      "uses customResolver",
    )
  })

  it("stages external Schedule packages and their native optional dependencies", async () => {
    const root = await temporaryDirectory("vitehub-deno-schedule-package-")
    await mkdir(join(root, ".output/server"), { recursive: true })
    await mkdir(join(root, ".vitehub/schedule"), { recursive: true })
    await writeRuntimePackage(root, "image-package", { optionalDependencies: { "image-package-linux-x64": "9.9.9" } })
    await writeRuntimePackage(root, "image-package-linux-x64", { cpu: ["x64"], os: ["linux"] })
    await writeFile(join(root, "node_modules/image-package/index.js"), 'import "image-package-linux-x64"\nexport default true\n', "utf8")
    await writeFile(join(root, ".output/server/index.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, ".vitehub/schedule/deno-cron.mjs"), 'import image from "image-package"\nglobalThis.image = image\n', "utf8")
    await writeFile(join(root, "main.ts"), 'await import("./schedule/deno-cron.mjs")\nawait import("./server/index.mjs")\n', "utf8")

    await finalize({ rootDir: root })

    expect(existsSync(join(root, ".output/node_modules/image-package/package.json"))).toBe(true)
    expect(existsSync(join(root, ".output/node_modules/image-package-linux-x64/package.json"))).toBe(true)
  })

  it("stages external application packages and their native optional dependencies", async () => {
    const root = await temporaryDirectory("vitehub-deno-entry-package-")
    await mkdir(join(root, ".output/server"), { recursive: true })
    await mkdir(join(root, ".vitehub/schedule"), { recursive: true })
    await writeRuntimePackage(root, "image-package", { optionalDependencies: { "image-package-linux-x64": "9.9.9" } })
    await writeRuntimePackage(root, "image-package-linux-x64", { cpu: ["x64"], os: ["linux"] })
    await writeFile(join(root, "node_modules/image-package/index.js"), 'export default "image"\n', "utf8")
    await writeFile(join(root, ".output/server/index.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, ".vitehub/schedule/deno-cron.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, "main.ts"), 'import image from "image-package"\nglobalThis.image = image\nawait import("./schedule/deno-cron.mjs")\nawait import("./server/index.mjs")\n', "utf8")

    await finalize({ rootDir: root })

    await expect(readFile(join(root, ".output/main.ts"), "utf8")).resolves.toContain('from "image-package"')
    expect(existsSync(join(root, ".output/node_modules/image-package/package.json"))).toBe(true)
    expect(existsSync(join(root, ".output/node_modules/image-package-linux-x64/package.json"))).toBe(true)
  })

  it("stages literal dynamic application and Schedule imports", async () => {
    const root = await temporaryDirectory("vitehub-deno-import-attributes-")
    await mkdir(join(root, ".output/server"), { recursive: true })
    await mkdir(join(root, ".vitehub/schedule"), { recursive: true })
    await writeRuntimePackage(root, "application-data-package")
    await writeRuntimePackage(root, "schedule-data-package")
    await writeRuntimePackage(root, "application-template-package")
    await writeRuntimePackage(root, "schedule-template-package")
    await writeFile(join(root, ".output/server/index.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, ".vitehub/schedule/deno-cron.mjs"), 'await import("schedule-data-package", { with: { type: "json" } })\nawait import(`schedule-template-package`)\n', "utf8")
    await writeFile(join(root, "main.ts"), 'await import("application-data-package", { with: { type: "json" } })\nawait import(`application-template-package`)\nawait import("./schedule/deno-cron.mjs")\nawait import("./server/index.mjs")\n', "utf8")

    await finalize({ rootDir: root })

    expect(existsSync(join(root, ".output/node_modules/application-data-package/package.json"))).toBe(true)
    expect(existsSync(join(root, ".output/node_modules/schedule-data-package/package.json"))).toBe(true)
    expect(existsSync(join(root, ".output/node_modules/application-template-package/package.json"))).toBe(true)
    expect(existsSync(join(root, ".output/node_modules/schedule-template-package/package.json"))).toBe(true)
  })

  it("preserves regex aliases while staging Deno entrypoints", async () => {
    const root = await temporaryDirectory("vitehub-deno-regex-alias-")
    await mkdir(join(root, ".output/server"), { recursive: true })
    await mkdir(join(root, ".vitehub/schedule"), { recursive: true })
    await mkdir(join(root, "src"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, ".vitehub/schedule/deno-cron.mjs"), 'import value from "virtual/helper"\nglobalThis.scheduleValue = value\n', "utf8")
    await writeFile(join(root, "src/helper.ts"), 'export default "aliased"\n', "utf8")
    await writeFile(join(root, "main.ts"), 'import value from "virtual/helper"\nglobalThis.entryValue = value\nawait import("./schedule/deno-cron.mjs")\nawait import("./server/index.mjs")\n', "utf8")

    await finalize({
      alias: [{ find: /^virtual\/(.*)$/, replacement: join(root, "src/$1") }],
      rootDir: root,
    })

    await expect(readFile(join(root, ".output/main.ts"), "utf8")).resolves.toContain("aliased")
    await expect(readFile(join(root, ".output/schedule/deno-cron.mjs"), "utf8")).resolves.toContain("aliased")
  })

  it("uses Vite resolve conditions for Deno entrypoint bundles", async () => {
    const root = await temporaryDirectory("vitehub-deno-conditions-")
    await mkdir(join(root, ".output/server"), { recursive: true })
    await mkdir(join(root, ".vitehub/schedule"), { recursive: true })
    await mkdir(join(root, "src"), { recursive: true })
    await writeJson(join(root, "package.json"), {
      imports: {
        "#conditional": {
          launch: "./src/launch.ts",
          default: "./src/default.ts",
        },
      },
    })
    await writeFile(join(root, ".output/server/index.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, ".vitehub/schedule/deno-cron.mjs"), 'import value from "#conditional"\nglobalThis.scheduleValue = value\n', "utf8")
    await writeFile(join(root, "main.ts"), 'import value from "#conditional"\nglobalThis.entryValue = value\nawait import("./schedule/deno-cron.mjs")\nawait import("./server/index.mjs")\n', "utf8")
    await writeFile(join(root, "src/launch.ts"), 'export default "launch-condition"\n', "utf8")
    await writeFile(join(root, "src/default.ts"), 'export default "default-condition"\n', "utf8")

    await finalize({ conditions: ["launch"], hasScheduleIntegration: true, rootDir: root })

    for (const file of ["main.ts", "schedule/deno-cron.mjs"]) {
      const source = await readFile(join(root, ".output", file), "utf8")
      expect(source).toContain("launch-condition")
      expect(source).not.toContain("default-condition")
    }
  })

  it("uses Vite main fields and extensions for Deno entrypoint bundles", async () => {
    const root = await temporaryDirectory("vitehub-deno-resolve-options-")
    await mkdir(join(root, ".output/server"), { recursive: true })
    await mkdir(join(root, ".vitehub/schedule"), { recursive: true })
    await writeJson(join(root, "field-package/package.json"), {
      browser: "./browser.js",
      main: "./main.js",
      name: "field-package",
    })
    await writeFile(join(root, "field-package/browser.js"), 'export default "browser-field"\n', "utf8")
    await writeFile(join(root, "field-package/main.js"), 'export default "main-field"\n', "utf8")
    await writeFile(join(root, "extension-target.mts"), 'export default "mts-extension"\n', "utf8")
    await writeFile(join(root, ".output/server/index.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, ".vitehub/schedule/deno-cron.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, "main.ts"), 'import field from "./field-package"\nimport extension from "./extension-target"\nglobalThis.values = [field, extension]\nawait import("./schedule/deno-cron.mjs")\nawait import("./server/index.mjs")\n', "utf8")

    await finalize({ extensions: [".mts", ".js"], mainFields: ["browser", "main"], rootDir: root })

    const source = await readFile(join(root, ".output/main.ts"), "utf8")
    expect(source).toContain("browser-field")
    expect(source).toContain("mts-extension")
    expect(source).not.toContain("main-field")
  })

  it("accepts top-level awaited wrappers for relocated entrypoints", async () => {
    const root = await temporaryDirectory("vitehub-deno-awaited-wrapper-")
    await mkdir(join(root, ".output/server"), { recursive: true })
    await mkdir(join(root, ".vitehub/schedule"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, ".vitehub/schedule/deno-cron.mjs"), "void 0\n", "utf8")
    await writeFile(join(root, "main.ts"), 'await Promise.all([import("./schedule/deno-cron.mjs"), import("./server/index.mjs")])\n', "utf8")

    await expect(finalize({ rootDir: root })).resolves.toBeUndefined()
  })

  it("filters optional packages for Deno runtimes and hoists the selected closure once", async () => {
    const root = await temporaryDirectory("vitehub-deno-platforms-")
    const outputNodeModules = join(root, ".output/node_modules")
    await writeJson(join(root, "package.json"), {})
    await writeRuntimePackage(root, "runtime-root", {
      dependencies: {
        "native-duplicate-darwin": "9.9.9",
        "regular-parent": "9.9.9",
      },
      optionalDependencies: {
        "native-any": "9.9.9",
        "native-darwin-x64": "9.9.9",
        "native-duplicate-darwin": "9.9.9",
        "native-lib-linux-arm64": "9.9.9",
        "native-lib-linux-x64": "9.9.9",
        "native-lib-linuxmusl-x64": "9.9.9",
        "native-linux-arm": "9.9.9",
        "native-linux-arm64": "9.9.9",
        "native-linux-scalar": "9.9.9",
        "native-linux-x64": "9.9.9",
        "native-linuxmusl-x64": "9.9.9",
        "native-not-darwin": "9.9.9",
        "native-wasm32": "9.9.9",
        "native-win32-x64": "9.9.9",
      },
    })
    await writeRuntimePackage(root, "required-darwin", { cpu: ["x64"], os: ["darwin"] })
    await writeRuntimePackage(root, "regular-parent", { optionalDependencies: { "regular-native": "9.9.9" } })
    await writeRuntimePackage(root, "regular-native", { cpu: ["x64"], os: ["linux"] })
    await writeRuntimePackage(root, "native-any", { os: ["any"] })
    await writeRuntimePackage(root, "native-duplicate-darwin", { cpu: ["x64"], os: ["darwin"] })
    await writeRuntimePackage(root, "native-lib-linux-arm64", { cpu: ["arm64"], libc: ["glibc"], os: ["linux"] })
    await writeRuntimePackage(root, "native-lib-linux-x64", { cpu: ["x64"], libc: ["glibc"], os: ["linux"] })
    await writeRuntimePackage(root, "native-lib-linuxmusl-x64", { cpu: ["x64"], libc: ["musl"], os: ["linux"] })
    await writeRuntimePackage(root, "native-linux-arm64", {
      cpu: ["arm64"],
      libc: ["glibc"],
      optionalDependencies: { "native-lib-linux-arm64": "9.9.9" },
      os: ["linux"],
    })
    await writeRuntimePackage(root, "native-linux-x64", {
      cpu: ["x64"],
      libc: ["glibc"],
      optionalDependencies: { "native-lib-linux-x64": "9.9.9" },
      os: ["linux"],
    })
    await writeRuntimePackage(root, "native-linuxmusl-x64", {
      cpu: ["x64"],
      libc: ["musl"],
      optionalDependencies: { "native-lib-linuxmusl-x64": "9.9.9" },
      os: ["linux"],
    })
    await writeRuntimePackage(root, "native-darwin-x64", { cpu: ["x64"], os: ["darwin"] })
    await writeRuntimePackage(root, "native-linux-arm", { cpu: ["arm"], os: ["linux"] })
    await writeRuntimePackage(root, "native-linux-scalar", { cpu: "x64", libc: "glibc", os: "linux" })
    await writeRuntimePackage(root, "native-not-darwin", { os: ["!darwin"] })
    await writeRuntimePackage(root, "native-wasm32", { cpu: ["wasm32"] })
    await writeRuntimePackage(root, "native-win32-x64", { cpu: ["x64"], os: ["win32"] })
    await mkdir(join(root, ".output/server"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), 'import "runtime-root"\nimport "required-darwin"\n')

    await finalize({ rootDir: root, serverPackages: serverImports(join(root, "server/api.ts"), { "required-darwin": true, "runtime-root": true }) })

    for (const name of [
      "native-any",
      "native-lib-linux-arm64",
      "native-lib-linux-x64",
      "native-linux-arm64",
      "native-linux-scalar",
      "native-linux-x64",
      "native-not-darwin",
      "required-darwin",
    ]) expect(existsSync(join(outputNodeModules, name, "package.json"))).toBe(true)
    for (const name of [
      "native-darwin-x64",
      "native-duplicate-darwin",
      "native-lib-linuxmusl-x64",
      "native-linux-arm",
      "native-linuxmusl-x64",
      "native-wasm32",
      "native-win32-x64",
    ]) expect(existsSync(join(outputNodeModules, name, "package.json"))).toBe(false)
    expect(existsSync(join(outputNodeModules, "native-linux-x64/node_modules/native-lib-linux-x64"))).toBe(false)
    expect(existsSync(join(outputNodeModules, "native-linux-arm64/node_modules/native-lib-linux-arm64"))).toBe(false)
    expect(existsSync(join(outputNodeModules, "runtime-root/node_modules/regular-parent/node_modules/regular-native/package.json"))).toBe(true)
    expect(existsSync(join(outputNodeModules, "runtime-root/node_modules/regular-native"))).toBe(false)
  })

  it("stages reachable packages and their installed optional native dependencies", async () => {
    const rootDir = await temporaryDirectory("vitehub-deno-output-")
    const outputDir = join(rootDir, ".output")
    const sharpDir = join(rootDir, "node_modules", "sharp")
    const nativeDir = join(rootDir, "node_modules", "@img", "sharp-linux-x64")
    const libvipsDir = join(rootDir, "node_modules", "@img", "sharp-libvips-linux-x64")

    await mkdir(join(outputDir, "server"), { recursive: true })
    await writeFile(
      join(outputDir, "server", "index.mjs"),
      `// node_modules/.pnpm/sharp@9.9.9/node_modules/sharp/index.js
import { createRequire } from "node:module"
const load = createRequire(import.meta.url)
load("@img/sharp-linux-x64/sharp.node")
`,
      "utf8",
    )
    await writeJson(join(rootDir, "package.json"), { private: true })
    await writeJson(join(sharpDir, "package.json"), {
      name: "sharp",
      version: "9.9.9",
      main: "index.js",
      optionalDependencies: {
        "@img/sharp-libvips-linux-x64": "9.9.9",
        "@img/sharp-linux-x64": "9.9.9",
      },
    })
    await writeFile(join(sharpDir, "index.js"), "export default {}\n", "utf8")
    await writeJson(join(nativeDir, "package.json"), {
      name: "@img/sharp-linux-x64",
      version: "9.9.9",
      cpu: ["x64"],
      os: ["linux"],
      exports: { "./sharp.node": "./lib/sharp-linux-x64.node" },
      optionalDependencies: { "@img/sharp-libvips-linux-x64": "9.9.9" },
    })
    await mkdir(join(nativeDir, "lib"), { recursive: true })
    await writeFile(join(nativeDir, "lib/sharp-linux-x64.node"), "native", "utf8")
    await writeJson(join(libvipsDir, "package.json"), {
      name: "@img/sharp-libvips-linux-x64",
      version: "9.9.9",
      cpu: ["x64"],
      os: ["linux"],
      exports: { "./lib": "./lib/index.js" },
    })
    await mkdir(join(libvipsDir, "lib"), { recursive: true })
    await writeFile(join(libvipsDir, "lib/index.js"), "export default {}\n", "utf8")
    await writeFile(join(libvipsDir, "lib/libvips-cpp.so.9"), "native", "utf8")

    await finalize({ deploymentName: "package-default", rootDir, serverPackages: { bundledPackageDirs: [sharpDir], externalImports: [] } })

    expect(existsSync(join(outputDir, "node_modules", "@img", "sharp-linux-x64", "lib/sharp-linux-x64.node"))).toBe(true)
    expect(existsSync(join(outputDir, "node_modules", "@img", "sharp-libvips-linux-x64", "lib/libvips-cpp.so.9"))).toBe(true)
    expect(existsSync(join(outputDir, "node_modules", "sharp"))).toBe(false)
    await expect(
      readFile(join(outputDir, "deno.json"), "utf8").then(JSON.parse),
    ).resolves.toMatchObject({ nodeModulesDir: "manual" })
    await expect(readFile(join(outputDir, "deno.json"), "utf8").then(JSON.parse)).resolves.toMatchObject({
      deploy: { runtime: { mode: "dynamic", entrypoint: "./server/index.mjs", cwd: "." } },
    })
    const app = ["--allow-node-modules", "--org", "vitehub", "--app", "package-default"]
    expect((await runDeployRunner(outputDir)).map(invocation => invocation.args)).toEqual([
      ["deploy", "create", ".", "--source", "local", "--do-not-use-detected-build-config", "--runtime-mode", "dynamic", "--entrypoint", "server/index.mjs", "--working-directory", ".", "--region", "global", ...app],
      ["deploy", ".", "--prod", "--config", "deno.json", ...app],
    ])
  })

  it("re-finalizes packages already staged in the existing output", async () => {
    const root = await temporaryDirectory("vitehub-deno-repeat-output-")
    await writeJson(join(root, "package.json"), {})
    await mkdir(join(root, ".output/server"), { recursive: true })
    await writeJson(join(root, ".output/node_modules/staged-runtime/package.json"), { name: "staged-runtime", version: "1" })
    await writeFile(join(root, ".output/node_modules/staged-runtime/marker"), "preserved", "utf8")
    await writeFile(join(root, ".output/server/index.mjs"), 'import "staged-runtime"\n', "utf8")

    await finalize({ rootDir: root, serverPackages: serverImports(join(root, "server/api.ts"), { "staged-runtime": true }) })

    await expect(readFile(join(root, ".output/node_modules/staged-runtime/marker"), "utf8")).resolves.toBe("preserved")
  })

  it("preserves the prior output and cleans its stage when finalization fails", async () => {
    const root = await temporaryDirectory("vitehub-deno-atomic-output-")
    await writeJson(join(root, "package.json"), {})
    await mkdir(join(root, ".output/server"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), 'import "missing-runtime"\n', "utf8")
    await writeFile(join(root, ".output/deno.json"), "prior output\n", "utf8")

    await expect(finalize({ rootDir: root, serverPackages: serverImports(join(root, "server/api.ts"), { "missing-runtime": true }) })).rejects.toThrow(
      "Could not resolve package.json for missing-runtime",
    )

    await expect(readFile(join(root, ".output/deno.json"), "utf8")).resolves.toBe("prior output\n")
    expect((await readdir(root)).some(name => name.startsWith("..output.vitehub-"))).toBe(false)
  })

  it("skips unresolved dynamic server imports but requires static ones", async () => {
    const root = await temporaryDirectory("vitehub-deno-optional-imports-")
    const importer = join(root, "server/api.ts")
    await writeJson(join(root, "package.json"), {})
    await writeJson(join(root, "node_modules/@types/node/package.json"), { name: "@types/node", version: "1.0.0" })
    await mkdir(join(root, ".output/server"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), "void 0\n")

    await expect(finalize({ rootDir: root, serverPackages: serverImports(importer, { "missing-feature": false }) })).resolves.toBeUndefined()
    await expect(finalize({ rootDir: root, serverPackages: serverImports(importer, { "missing-feature": true }) })).rejects.toThrow(
      "Could not resolve package.json for missing-feature",
    )
    await expect(finalize({
      rootDir: root,
      serverPackages: {
        bundledPackageDirs: [],
        externalImports: [
          { importer, required: false, specifier: "missing-feature" },
          { importer: join(root, "server/other.ts"), required: true, specifier: "missing-feature/subpath" },
        ],
      },
    })).rejects.toThrow("Could not resolve package.json for missing-feature")
  })

  it("rejects interpolated template imports before relocation", () => {
    expect(() => assertSupportedRelocatedImports('import(`runtime-${variant}`)', "application entrypoint"))
      .toThrow("contains an unsupported computed import")
  })

  it("recovers prior output left by an interrupted directory swap", async () => {
    const root = await temporaryDirectory("vitehub-deno-interrupted-output-")
    const interruptedStage = join(root, "..output.vitehub-interrupted")
    await writeJson(join(root, "package.json"), {})
    await mkdir(join(interruptedStage, "previous/server"), { recursive: true })
    await writeFile(join(interruptedStage, "previous/server/index.mjs"), "void 0\n", "utf8")
    await writeFile(join(interruptedStage, "previous/prior-marker"), "recoverable", "utf8")

    await finalize({ rootDir: root })

    await expect(readFile(join(root, ".output/prior-marker"), "utf8")).resolves.toBe("recoverable")
    expect(existsSync(interruptedStage)).toBe(false)
  })

  it("cleans a prior output backup left after a completed directory swap", async () => {
    const root = await temporaryDirectory("vitehub-deno-completed-swap-")
    const completedStage = join(root, "..output.vitehub-completed")
    await writeJson(join(root, "package.json"), {})
    await mkdir(join(root, ".output/server"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), "void 0\n", "utf8")
    await mkdir(join(completedStage, "previous/server"), { recursive: true })
    await writeFile(join(completedStage, "previous/server/index.mjs"), "old output\n", "utf8")

    await finalize({ rootDir: root })

    expect(existsSync(completedStage)).toBe(false)
  })

  it("cleans an interrupted pre-swap staging directory", async () => {
    const root = await temporaryDirectory("vitehub-deno-interrupted-stage-")
    const interruptedStage = join(root, "..output.vitehub-interrupted")
    await writeJson(join(root, "package.json"), {})
    await mkdir(join(root, ".output/server"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), "void 0\n", "utf8")
    await mkdir(join(interruptedStage, "output/server"), { recursive: true })
    await writeFile(join(interruptedStage, "output/server/index.mjs"), "stale\n", "utf8")

    await finalize({ rootDir: root })

    expect(existsSync(interruptedStage)).toBe(false)
  })

  it("does not recover deployment output owned by another process", async () => {
    const root = await temporaryDirectory("vitehub-deno-concurrent-output-")
    await writeJson(join(root, "package.json"), {})
    await mkdir(join(root, ".output/server"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), "void 0\n", "utf8")
    await mkdir(join(root, ".output.vitehub-lock"))
    await writeFile(join(root, ".output.vitehub-lock/owner"), `${process.pid}\n`, "utf8")

    await expect(finalize({ rootDir: root }))
      .rejects.toThrow("already being finalized")
  })

  it("recovers an orphaned deployment output lock", async () => {
    const root = await temporaryDirectory("vitehub-deno-orphaned-lock-")
    await writeJson(join(root, "package.json"), {})
    await mkdir(join(root, ".output/server"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), "void 0\n", "utf8")
    await mkdir(join(root, ".output.vitehub-lock"))
    await writeFile(join(root, ".output.vitehub-lock/owner"), "2147483647\n", "utf8")

    await finalize({ rootDir: root })

    expect(existsSync(join(root, ".output.vitehub-lock"))).toBe(false)
  })

  it("grants one contender ownership while reclaiming a stale lock", async () => {
    const root = await temporaryDirectory("vitehub-deno-contended-reclaim-")
    const outputDir = join(root, ".output")
    await mkdir(`${outputDir}.vitehub-lock`)
    await writeFile(join(`${outputDir}.vitehub-lock`, "owner"), "2147483647\n", "utf8")

    const contenders = await Promise.allSettled([
      acquireDenoDeploymentLock(outputDir),
      acquireDenoDeploymentLock(outputDir),
    ])

    const owners = contenders.filter(result => result.status === "fulfilled")
    const rejected = contenders.filter(result => result.status === "rejected")
    expect(owners).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    const owner = owners[0]
    if (!owner) {
      throw new Error("Expected one contender to acquire the deployment lock")
    }
    await owner.value()
  })

  it("resolves an external server import from the module that imports it", async () => {
    const root = await temporaryDirectory("vitehub-deno-owner-native-")
    const owner = join(root, "node_modules/.pnpm/owner@2/node_modules/owner")
    await writeJson(join(root, "package.json"), {})
    await writeJson(join(root, "node_modules/zzz-native/package.json"), { name: "zzz-native", version: "1" })
    await writeJson(join(owner, "package.json"), { name: "owner", optionalDependencies: { "zzz-native": "2" }, version: "2" })
    await writeJson(join(dirname(owner), "zzz-native/package.json"), { name: "zzz-native", version: "2" })
    await mkdir(join(root, ".output/server"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), 'import "zzz-native"\n')

    await finalize({ rootDir: root, serverPackages: serverImports(join(owner, "index.js"), { "zzz-native": true }, [owner]) })

    await expect(readFile(join(root, ".output/node_modules/zzz-native/package.json"), "utf8").then(JSON.parse)).resolves.toMatchObject({ version: "2" })
    expect(existsSync(join(root, ".output/node_modules/owner"))).toBe(false)
  })

  it("stages only the Deno platform binaries of bundled packages", async () => {
    const workspace = await temporaryDirectory("vitehub-deno-bundled-native-")
    const root = join(workspace, "apps/api")
    const bundledDir = join(workspace, "node_modules/.pnpm/loader@2/node_modules/loader")
    const dependencies = join(dirname(bundledDir))
    await writeJson(join(root, "package.json"), {})
    await writeJson(join(bundledDir, "package.json"), {
      dependencies: { "loader-helper": "2" },
      name: "loader",
      optionalDependencies: {
        "loader-darwin-arm64": "2",
        "loader-feature": "2",
        "loader-linux-x64-gnu": "2",
        "loader-linux-x64-musl": "2",
        "loader-missing": "2",
      },
      version: "2",
    })
    await writeJson(join(dependencies, "loader-helper/package.json"), { name: "loader-helper", version: "2" })
    await writeJson(join(dependencies, "loader-darwin-arm64/package.json"), { cpu: ["arm64"], name: "loader-darwin-arm64", os: ["darwin"], version: "2" })
    await writeJson(join(dependencies, "loader-feature/package.json"), { name: "loader-feature", version: "2" })
    await writeJson(join(dependencies, "loader-linux-x64-gnu/package.json"), { cpu: ["x64"], name: "loader-linux-x64-gnu", os: ["linux"], version: "2" })
    await writeJson(join(dependencies, "loader-linux-x64-musl/package.json"), { cpu: ["x64"], name: "loader-linux-x64-musl", os: ["linux"], version: "2" })
    await mkdir(join(root, ".output/server"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), "void 0\n")

    await finalize({ rootDir: root, serverPackages: { bundledPackageDirs: [bundledDir, join(workspace, "node_modules/removed")], externalImports: [] } })

    await expect(readFile(join(root, ".output/node_modules/loader-linux-x64-gnu/package.json"), "utf8").then(JSON.parse)).resolves.toMatchObject({ version: "2" })
    for (const name of ["loader", "loader-darwin-arm64", "loader-feature", "loader-helper", "loader-linux-x64-musl", "loader-missing", "removed"]) {
      expect(existsSync(join(root, ".output/node_modules", name)), name).toBe(false)
    }
  })

  it("stages a required package that is also bundled", async () => {
    const root = await temporaryDirectory("vitehub-deno-required-bundled-")
    await writeJson(join(root, "package.json"), {})
    await writeJson(join(root, "node_modules/plain/package.json"), { name: "plain", version: "1" })
    await mkdir(join(root, ".output/server"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), 'import "plain"\n')

    await finalize({ rootDir: root, serverPackages: serverImports(join(root, "server/api.ts"), { plain: true }, [join(root, "node_modules/plain")]) })

    await expect(readFile(join(root, ".output/node_modules/plain/package.json"), "utf8").then(JSON.parse)).resolves.toMatchObject({ version: "1" })
  })

  it("copies only the published files of a linked workspace package", async () => {
    const workspace = await temporaryDirectory("vitehub-deno-linked-package-")
    const root = join(workspace, "apps/api")
    const linked = join(workspace, "packages/kit")
    await writeJson(join(root, "package.json"), {})
    await writeJson(join(linked, "package.json"), { bin: { kit: "./bin/kit.js" }, files: ["dist", "types/*.d.ts"], name: "kit", version: "1" })
    await mkdir(join(linked, "dist/chunks"), { recursive: true })
    await writeFile(join(linked, "dist/chunks/index.js"), "export {}\n")
    await mkdir(join(linked, "types"), { recursive: true })
    await writeFile(join(linked, "types/index.d.ts"), "export {}\n")
    await writeFile(join(linked, "types/notes.md"), "draft\n")
    await mkdir(join(linked, "bin"), { recursive: true })
    await writeFile(join(linked, "bin/kit.js"), "#!/usr/bin/env node\n")
    await writeFile(join(linked, "README.md"), "# kit\n")
    await mkdir(join(linked, "src"), { recursive: true })
    await writeFile(join(linked, "src/index.ts"), "export {}\n")
    await writeJson(join(linked, "test/.fixture-app/package.json"), { name: "fixture-app" })
    await mkdir(join(root, "node_modules"), { recursive: true })
    await symlink(linked, join(root, "node_modules/kit"), "dir")
    await mkdir(join(root, ".output/server"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), 'import "kit"\n')

    await finalize({ rootDir: root, serverPackages: serverImports(join(root, "server/api.ts"), { kit: true }) })

    const staged = join(root, ".output/node_modules/kit")
    for (const file of ["package.json", "README.md", "bin/kit.js", "dist/chunks/index.js", "types/index.d.ts"]) {
      expect(existsSync(join(staged, file)), file).toBe(true)
    }
    for (const path of ["src", "test", "types/notes.md"]) expect(existsSync(join(staged, path)), path).toBe(false)
  })

  it("skips a folder of a linked package that disappears while the package is copied", async () => {
    const workspace = await temporaryDirectory("vitehub-deno-linked-vanished-")
    const root = join(workspace, "apps/api")
    const linked = join(workspace, "packages/kit")
    await writeJson(join(root, "package.json"), {})
    // No `files` list: the whole folder is published, with the folders that tests create and remove.
    await writeJson(join(linked, "package.json"), { main: "index.js", name: "kit", version: "1" })
    await writeFile(join(linked, "index.js"), "export {}\n")
    // The folder is listed, then removed before it is read: a link to a removed folder stands in for that moment.
    await mkdir(join(linked, "test"), { recursive: true })
    await symlink(join(workspace, "removed-fixture"), join(linked, "test/.content-cms-1"), "dir")
    await mkdir(join(root, "node_modules"), { recursive: true })
    await symlink(linked, join(root, "node_modules/kit"), "dir")
    await mkdir(join(root, ".output/server"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), 'import "kit"\n')

    await finalize({ rootDir: root, serverPackages: serverImports(join(root, "server/api.ts"), { kit: true }) })

    expect(existsSync(join(root, ".output/node_modules/kit/index.js"))).toBe(true)
    expect(existsSync(join(root, ".output/node_modules/kit/test/.content-cms-1"))).toBe(false)
  })

  it.each([
    { files: ["./"], privateFilePublished: true },
    { files: ["dist/**/*", "!dist/private.mjs"], privateFilePublished: false },
  ])("stages the npm publish list for $files", async ({ files, privateFilePublished }) => {
    const workspace = await temporaryDirectory("vitehub-deno-npm-packlist-")
    const root = join(workspace, "apps/api")
    const linked = join(workspace, "packages/kit")
    await writeJson(join(root, "package.json"), {})
    await writeJson(join(linked, "package.json"), { exports: { "./*": "./dist/*.mjs" }, files, name: "kit", version: "1.0.0" })
    await mkdir(join(linked, "dist"), { recursive: true })
    await writeFile(join(linked, "dist/index.mjs"), 'export { value } from "./.generated.mjs"\n')
    await writeFile(join(linked, "dist/.generated.mjs"), 'export const value = "staged"\n')
    await writeFile(join(linked, "dist/private.mjs"), 'export const value = "private"\n')
    await writeFile(join(linked, "README.md"), "# kit\n")
    await mkdir(join(root, "node_modules"), { recursive: true })
    await symlink(linked, join(root, "node_modules/kit"), "dir")
    await mkdir(join(root, ".output/server"), { recursive: true })
    const server = join(root, ".output/server/index.mjs")
    await writeFile(server, 'export { value } from "kit/index"\n')

    await finalize({ rootDir: root, serverPackages: serverImports(join(root, "server/api.ts"), { "kit/index": true }) })

    const packed = ["README.md", "dist/.generated.mjs", "dist/index.mjs", "package.json"]
    if (privateFilePublished) packed.push("dist/private.mjs")
    const staged = join(root, ".output/node_modules/kit")
    const stagedFiles = await readdir(staged, { recursive: true, withFileTypes: true })
    expect(stagedFiles.filter(entry => entry.isFile()).map(entry =>
      relative(staged, join(entry.parentPath, entry.name)).replaceAll("\\", "/"),
    ).sort()).toEqual(packed.sort())
    await expect(import(pathToFileURL(server).href)).resolves.toMatchObject({ value: "staged" })
  })

  it("copies pnpm-style dependency symlinks through the dependency walker", async () => {
    const root = await temporaryDirectory("vitehub-deno-package-cycle-")
    const plainDir = join(root, "node_modules/plain")
    const dependencyDir = join(root, "node_modules/dependency")
    await writeJson(join(root, "package.json"), {})
    await writeJson(join(plainDir, "package.json"), { dependencies: { dependency: "1" }, name: "plain", version: "1" })
    await writeJson(join(dependencyDir, "package.json"), { dependencies: { plain: "1" }, name: "dependency", version: "1" })
    await mkdir(join(plainDir, "node_modules"), { recursive: true })
    await mkdir(join(dependencyDir, "node_modules"), { recursive: true })
    await symlink(dependencyDir, join(plainDir, "node_modules/dependency"), "dir")
    await symlink(plainDir, join(dependencyDir, "node_modules/plain"), "dir")
    await mkdir(join(root, ".output/server"), { recursive: true })
    await writeFile(join(root, ".output/server/index.ts"), 'import "plain"\n')

    await finalize({ rootDir: root, serverPackages: serverImports(join(root, "server/api.ts"), { plain: true }) })

    await expect(readFile(join(root, ".output/node_modules/plain/node_modules/dependency/package.json"), "utf8").then(JSON.parse)).resolves.toMatchObject({ version: "1" })
  })

  it("hoists required peer dependencies into the staged root", async () => {
    const root = await temporaryDirectory("vitehub-deno-package-peers-")
    await writeJson(join(root, "package.json"), {})
    await writeRuntimePackage(root, "shared-peer")
    for (const name of ["peer-consumer-a", "peer-consumer-b"]) {
      await writeRuntimePackage(root, name, { peerDependencies: { "shared-peer": "9" } })
    }
    await mkdir(join(root, ".output/server"), { recursive: true })
    await writeFile(join(root, ".output/server/index.ts"), 'import "peer-consumer-a"\nimport "peer-consumer-b"\n')

    await finalize({ rootDir: root, serverPackages: serverImports(join(root, "server/api.ts"), { "peer-consumer-a": true, "peer-consumer-b": true }) })

    expect(existsSync(join(root, ".output/node_modules/shared-peer/package.json"))).toBe(true)
    expect(existsSync(join(root, ".output/node_modules/peer-consumer-a/node_modules/shared-peer"))).toBe(false)
    expect(existsSync(join(root, ".output/node_modules/peer-consumer-b/node_modules/shared-peer"))).toBe(false)
  })

  it("rejects incompatible required peer installations", async () => {
    const root = await temporaryDirectory("vitehub-deno-package-peer-conflict-")
    await writeJson(join(root, "package.json"), {})
    for (const [name, version] of [["peer-consumer-a", "1"], ["peer-consumer-b", "2"]]) {
      const consumerDir = join(root, "node_modules", name)
      await writeJson(join(consumerDir, "package.json"), { name, peerDependencies: { "shared-peer": version }, version: "1" })
      await writeJson(join(consumerDir, "node_modules/shared-peer/package.json"), { name: "shared-peer", version })
    }
    await mkdir(join(root, ".output/server"), { recursive: true })
    await writeFile(join(root, ".output/server/index.ts"), 'import "peer-consumer-a"\nimport "peer-consumer-b"\n')

    await expect(finalize({ rootDir: root, serverPackages: serverImports(join(root, "server/api.ts"), { "peer-consumer-a": true, "peer-consumer-b": true }) })).rejects.toThrow("Conflicting runtime package installations for shared-peer")
  })

  it("keeps peer ownership when the matching root package was staged first", async () => {
    const root = await temporaryDirectory("vitehub-deno-package-peer-root-")
    await writeJson(join(root, "package.json"), {})
    await writeRuntimePackage(root, "shared-peer")
    await writeRuntimePackage(root, "peer-consumer", { peerDependencies: { "shared-peer": "9" } })
    await mkdir(join(root, ".output/server"), { recursive: true })
    await writeFile(join(root, ".output/server/index.ts"), 'import "shared-peer"\nimport "peer-consumer"\n')

    await finalize({ rootDir: root, serverPackages: serverImports(join(root, "server/api.ts"), { "shared-peer": true, "peer-consumer": true }) })

    expect(existsSync(join(root, ".output/node_modules/shared-peer/package.json"))).toBe(true)
  })

  it("does not let a bundled package claim required peer ownership", async () => {
    const root = await temporaryDirectory("vitehub-deno-package-peer-marker-")
    await writeJson(join(root, "package.json"), {})
    await writeRuntimePackage(root, "shared-peer", { version: "1.0.0" })
    const consumerDir = join(root, "node_modules/z-peer-consumer")
    await writeJson(join(consumerDir, "package.json"), { name: "z-peer-consumer", peerDependencies: { "shared-peer": "^2" }, version: "1" })
    await writeJson(join(consumerDir, "node_modules/shared-peer/package.json"), { name: "shared-peer", version: "2.0.0" })
    await mkdir(join(root, ".output/server"), { recursive: true })
    await writeFile(join(root, ".output/server/index.ts"), 'import "z-peer-consumer"\n')

    await finalize({ rootDir: root, serverPackages: serverImports(join(root, "server/api.ts"), { "z-peer-consumer": true }, [join(root, "node_modules/shared-peer")]) })

    await expect(readFile(join(root, ".output/node_modules/shared-peer/package.json"), "utf8").then(JSON.parse)).resolves.toMatchObject({ version: "2.0.0" })
  })

  it("selects one compatible installation for overlapping required peer ranges", async () => {
    const root = await temporaryDirectory("vitehub-deno-package-compatible-peers-")
    await writeJson(join(root, "package.json"), {})
    for (const [name, version] of [["peer-consumer-a", "1.1.0"], ["peer-consumer-b", "1.2.0"]]) {
      const consumerDir = join(root, "node_modules", name)
      await writeJson(join(consumerDir, "package.json"), { name, peerDependencies: { "shared-peer": "^1" }, version: "1" })
      await writeJson(join(consumerDir, "node_modules/shared-peer/package.json"), { name: "shared-peer", version })
    }
    await mkdir(join(root, ".output/server"), { recursive: true })
    await writeFile(join(root, ".output/server/index.ts"), 'import "peer-consumer-a"\nimport "peer-consumer-b"\n')

    await finalize({ rootDir: root, serverPackages: serverImports(join(root, "server/api.ts"), { "peer-consumer-a": true, "peer-consumer-b": true }) })

    await expect(readFile(join(root, ".output/node_modules/shared-peer/package.json"), "utf8").then(JSON.parse)).resolves.toMatchObject({ version: "1.1.0" })
  })

  it("rejects distinct peer installations when protocol ranges cannot be resolved", async () => {
    const root = await temporaryDirectory("vitehub-deno-package-protocol-peers-")
    await writeJson(join(root, "package.json"), {})
    for (const [name, peerRange, version] of [["peer-consumer-a", "workspace:^", "1.1.0"], ["peer-consumer-b", "catalog:database", "1.2.0"]]) {
      const consumerDir = join(root, "node_modules", name)
      await writeJson(join(consumerDir, "package.json"), { name, peerDependencies: { "shared-peer": peerRange }, version: "1" })
      await writeJson(join(consumerDir, "node_modules/shared-peer/package.json"), { name: "shared-peer", version })
    }
    await mkdir(join(root, ".output/server"), { recursive: true })
    await writeFile(join(root, ".output/server/index.ts"), 'import "peer-consumer-a"\nimport "peer-consumer-b"\n')

    await expect(finalize({ rootDir: root, serverPackages: serverImports(join(root, "server/api.ts"), { "peer-consumer-a": true, "peer-consumer-b": true }) })).rejects.toThrow("Conflicting runtime package installations for shared-peer")
  })

  it("accepts distinct peer installations for a bare workspace wildcard", async () => {
    const root = await temporaryDirectory("vitehub-deno-package-workspace-peer-")
    await writeJson(join(root, "package.json"), {})
    for (const [name, version] of [["peer-consumer-a", "1.1.0"], ["peer-consumer-b", "2.0.0"]]) {
      const consumerDir = join(root, "node_modules", name)
      await writeJson(join(consumerDir, "package.json"), { name, peerDependencies: { "shared-peer": "workspace:" }, version: "1" })
      await writeJson(join(consumerDir, "node_modules/shared-peer/package.json"), { name: "shared-peer", version })
    }
    await mkdir(join(root, ".output/server"), { recursive: true })
    await writeFile(join(root, ".output/server/index.ts"), 'import "peer-consumer-a"\nimport "peer-consumer-b"\n')

    await finalize({ rootDir: root, serverPackages: serverImports(join(root, "server/api.ts"), { "peer-consumer-a": true, "peer-consumer-b": true }) })

    await expect(readFile(join(root, ".output/node_modules/shared-peer/package.json"), "utf8").then(JSON.parse)).resolves.toMatchObject({ version: "1.1.0" })
  })

  it("does not replace an explicitly imported root package with a peer", async () => {
    const root = await temporaryDirectory("vitehub-deno-package-explicit-peer-")
    await writeJson(join(root, "package.json"), {})
    await writeRuntimePackage(root, "shared-peer", { version: "1.0.0" })
    const consumerDir = join(root, "node_modules/peer-consumer")
    await writeJson(join(consumerDir, "package.json"), { name: "peer-consumer", peerDependencies: { "shared-peer": "^2" }, version: "1" })
    await writeJson(join(consumerDir, "node_modules/shared-peer/package.json"), { name: "shared-peer", version: "2.0.0" })
    await mkdir(join(root, ".output/server"), { recursive: true })
    await writeFile(join(root, ".output/server/index.ts"), 'import "shared-peer"\nimport "peer-consumer"\n')

    await expect(finalize({ rootDir: root, serverPackages: serverImports(join(root, "server/api.ts"), { "shared-peer": true, "peer-consumer": true }) })).rejects.toThrow("Conflicting runtime package installations for shared-peer")
  })

  it("does not copy nested development node_modules from runtime packages", async () => {
    const root = await temporaryDirectory("vitehub-deno-nested-node-modules-")
    const packageDir = join(root, "node_modules/plain")
    await writeJson(join(root, "package.json"), {})
    await writeJson(join(packageDir, "package.json"), { name: "plain", version: "1" })
    await writeFile(join(packageDir, "marker"), "plain", "utf8")
    await mkdir(join(packageDir, "examples/vite/node_modules"), { recursive: true })
    await symlink(packageDir, join(packageDir, "examples/vite/node_modules/plain"), "dir")
    await mkdir(join(root, ".output/server"), { recursive: true })
    await writeFile(join(root, ".output/server/index.ts"), 'import "plain"\n')

    await finalize({ rootDir: root, serverPackages: serverImports(join(root, "server/api.ts"), { plain: true }) })

    await expect(readFile(join(root, ".output/node_modules/plain/marker"), "utf8")).resolves.toBe("plain")
    expect(existsSync(join(root, ".output/node_modules/plain/examples/vite/node_modules"))).toBe(false)
  })

  it("rejects external server imports of one package from different installations", async () => {
    const root = await temporaryDirectory("vitehub-deno-external-conflict-")
    const nestedDir = join(root, "packages/helper")
    await writeJson(join(root, "package.json"), {})
    await writeJson(join(root, "node_modules/shared-runtime/package.json"), { name: "shared-runtime", version: "1" })
    await writeJson(join(nestedDir, "node_modules/shared-runtime/package.json"), { name: "shared-runtime", version: "2" })
    await mkdir(join(root, ".output/server"), { recursive: true })
    await writeFile(join(root, ".output/server/index.mjs"), 'import "shared-runtime"\n')

    await expect(finalize({
      rootDir: root,
      serverPackages: {
        bundledPackageDirs: [],
        externalImports: [
          { importer: join(root, "server/api.ts"), required: true, specifier: "shared-runtime" },
          { importer: join(nestedDir, "src/index.ts"), required: true, specifier: "shared-runtime" },
        ],
      },
    })).rejects.toThrow('Deno output imports "shared-runtime" from multiple package installations')
  })

  it("deploys ignored output from a complete temporary stage and cleans it", async () => {
    const root = await temporaryDirectory("vitehub-deno-ignored-output-")
    const output = join(root, ".output")
    const bin = join(root, "bin")
    const invocationsFile = join(root, "invocations.jsonl")
    const failedInvocationsFile = join(root, "failed-invocations.jsonl")
    try {
      await mkdir(join(output, "server"), { recursive: true })
      await mkdir(join(output, "node_modules/@img/sharp-linux-x64/lib"), { recursive: true })
      await mkdir(join(output, "node_modules/@img/sharp-libvips-linux-x64/lib"), { recursive: true })
      await writeFile(join(root, ".gitignore"), ".output/\n", "utf8")
      await writeFile(join(root, "package.json"), "{}\n", "utf8")
      await writeFile(join(output, "server/index.mjs"), "void 0\n", "utf8")
      await writeFile(join(output, "node_modules/@img/sharp-linux-x64/lib/sharp-linux-x64.node"), "native", "utf8")
      await writeFile(join(output, "node_modules/@img/sharp-libvips-linux-x64/lib/libvips-cpp.so.8.17.3"), "native", "utf8")
      await finalize({ rootDir: root })

      await execFile("git", ["init", "--quiet"], { cwd: root })
      const ignored = await execFile("git", ["check-ignore", "--no-index", ".output/server/index.mjs"], { cwd: root })
      expect(ignored.stdout.trim()).toBe(".output/server/index.mjs")
      const uploadable = await execFile("git", ["ls-files", "--cached", "--others", "--exclude-standard", "."], { cwd: output })
      expect(uploadable.stdout.trim()).toBe("")

      await writeFakeDeno(bin)

      const env = {
        ...process.env,
        DENO_DEPLOY_APP: "ignored-output",
        DENO_DEPLOY_ORG: "vitehub",
        PATH: `${bin}${delimiter}${process.env.PATH || ""}`,
        VITEHUB_DENO_INVOCATIONS: invocationsFile,
      }
      await execFile(process.execPath, [join(output, "deploy.mjs")], { env })

      const invocations = (await readFile(invocationsFile, "utf8")).trim().split("\n").map(parseDeployInvocation)
      expect(invocations).toHaveLength(2)
      expect(invocations[0]!.args.slice(0, 3)).toEqual(["deploy", "create", "."])
      expect(invocations[1]!.args.slice(0, 2)).toEqual(["deploy", "."])
      for (const invocation of invocations) {
        expect(relative(root, invocation.cwd).startsWith("..")).toBe(true)
        expect(invocation.args).toContain("--allow-node-modules")
        expect(invocation).toMatchObject({ entry: true, legacyEntry: true, libvips: true, sharp: true })
        expect(existsSync(invocation.cwd)).toBe(false)
      }
      expect(invocations[0]!.cwd).toBe(invocations[1]!.cwd)

      await expect(execFile(process.execPath, [join(output, "deploy.mjs")], {
        env: {
          ...env,
          VITEHUB_DENO_INVOCATIONS: join(root, "signaled-invocations.jsonl"),
          VITEHUB_DENO_SELF_SIGNAL: "1",
        },
      })).rejects.toThrow()
      // A signal that ends `deploy create` stops the runner before `deploy .`.
      expect((await readFile(join(root, "signaled-invocations.jsonl"), "utf8")).trim().split("\n")).toHaveLength(1)

      await expect(execFile(process.execPath, [join(output, "deploy.mjs")], {
        env: {
          ...env,
          VITEHUB_DENO_ALWAYS_FAIL: "1",
          VITEHUB_DENO_INVOCATIONS: failedInvocationsFile,
        },
      })).rejects.toThrow()
      const failedInvocations = (await readFile(failedInvocationsFile, "utf8")).trim().split("\n")
      expect(failedInvocations).toHaveLength(2)
      const failedStages = failedInvocations.map(parseDeployInvocation)
      expect(failedStages[0]!.cwd).toBe(failedStages[1]!.cwd)
      for (const invocation of failedStages) expect(invocation.args).toContain("--allow-node-modules")
      const failedStage = failedStages[1]!
      expect(existsSync(failedStage.cwd)).toBe(false)
    } finally {
      await rm(root, { force: true, recursive: true })
    }
  }, 30_000)

  it("executes staged Sharp with Deno", async () => {
    const output = await temporaryDirectory("vitehub-deno-sharp-runtime-")
    const workspaceRoot = resolve(import.meta.dirname, "../../..")
    try {
      await mkdir(join(output, "server"), { recursive: true })
      const nativeProbe = process.platform === "linux" && process.arch === "x64"
        ? `const require = createRequire(import.meta.url)
const nativePath = require.resolve("@img/" + "sharp-linux-x64/sharp.node")
if (!nativePath.endsWith("/@img/sharp-linux-x64/index.cjs")) throw new Error("Sharp's x64 native package did not resolve from the output root")
`
        : ""
      await writeFile(join(output, "server/index.mjs"), `import { createRequire } from "node:module"
import sharp from "sharp"

${nativeProbe}
const png = await sharp({ create: { width: 1, height: 1, channels: 4, background: "#123456" } }).png().toBuffer()
if (png[0] !== 0x89 || png[1] !== 0x50 || png[2] !== 0x4e || png[3] !== 0x47) throw new Error("Sharp did not produce a PNG")
process.exit(0)
`, "utf8")
      await finalize({ outputDir: output, rootDir: workspaceRoot, serverPackages: serverImports(import.meta.filename, { sharp: true }) })
      expect(await directorySize(join(output, "node_modules"))).toBeLessThan(64 * 1024 * 1024)
      expect(existsSync(join(output, "node_modules/@img/sharp-linux-x64/node_modules/@img/sharp-libvips-linux-x64"))).toBe(false)

      await execFile("deno", ["check", "server/index.mjs"], { cwd: output })
      await execFile("deno", ["check", "server/index.ts"], { cwd: output })
      await execFile("deno", ["run", "-A", join(output, "server/index.mjs")], { cwd: output })
      await execFile("deno", ["run", "-A", join(output, "server/index.ts")], { cwd: output })
    } finally {
      await rm(output, { force: true, recursive: true })
    }
  }, 30_000)
})
