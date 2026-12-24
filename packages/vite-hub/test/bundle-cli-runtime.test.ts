import { execFile } from "node:child_process"
import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"
import { fileURLToPath } from "node:url"

import { expect, it } from "vitest"

import { tempDir } from "./support/temp-dir.ts"

const execFileAsync = promisify(execFile)
const bin = fileURLToPath(new URL("../dist/bin.js", import.meta.url))

it("reads the bundle report without loading the project", async () => {
  const root = await tempDir("vitehub-bundle-cli-", {
    "package.json": JSON.stringify({ name: "bundle-cli-fixture", private: true, type: "module" }),
    "vite.config.mjs": "throw new Error('the project config was loaded')\n",
    ".vitehub/bundle/nitro.json": JSON.stringify({
      build: "fixture-build",
      chunks: [{ bytes: 2048, entry: true, file: "index.mjs", gzip: 1024, modules: [{ bytes: 2048, dynamicImports: [], id: "server/routes/index.ts", imports: [] }], startup: true }],
      environment: "nitro",
      host: "node-server",
      outDir: ".output/server",
      schemaVersion: 1,
      side: "server",
    }),
  })

  const { stdout } = await execFileAsync(process.execPath, [bin, "bundle"], { cwd: root, env: { ...process.env, NO_COLOR: "1" }, timeout: 10_000 })

  expect(stdout).toContain("Bundle of the build from fixture-build for node-server")
  expect(stdout).toContain("Server: 2.0 kB of JavaScript in 1 files")
})

it("explains an explicit project-relative file when another file has the same name", async () => {
  const root = await tempDir("vitehub-bundle-cli-file-", {
    "package.json": '{"private":true}',
    ".vitehub/bundle/client.json": JSON.stringify({
      build: "fixture-build",
      chunks: [{ bytes: 192, entry: true, file: "entry.js", gzip: 112, startup: true, modules: [
        { id: "index.ts", bytes: 64, entry: true, imports: ["src/index.ts"], dynamicImports: [] },
        { id: "src/index.ts", bytes: 128, entry: false, imports: [], dynamicImports: [] },
      ] }],
      environment: "client",
      outDir: "dist",
      schemaVersion: 1,
      side: "client",
    }),
  })

  const { stdout } = await execFileAsync(process.execPath, [bin, "bundle", "why", "./index.ts", "--json"], { cwd: root })
  expect(JSON.parse(stdout)).toMatchObject({
    target: "./index.ts",
    explanations: [{ target: "index.ts", bytes: 64, chain: [{ id: "index.ts" }] }],
  })
})

it("reads the configured nested root after a build without loading the config", async () => {
  const root = await tempDir("vitehub-bundle-cli-root-", {
    "package.json": '{"type":"module"}',
    "packages/web/package.json": '{"type":"module"}',
    "packages/web/entry.js": 'console.log("nested app")',
  })
  const configFile = join(root, "vite.config.mjs")
  const buildAt = async (viteRoot: string) => {
    await writeFile(configFile, `
      import { hubBundle } from ${JSON.stringify(import.meta.resolve("@vite-hub/bundle/vite"))}
      export default {
        root: ${JSON.stringify(viteRoot)},
        plugins: [hubBundle()],
        build: { rollupOptions: { input: "entry.js" } },
      }
    `)
    await execFileAsync(process.execPath, ["--input-type=module", "--eval", `
      import { build } from ${JSON.stringify(import.meta.resolve("vite"))}
      await build({ logLevel: "silent" })
    `], { cwd: root, timeout: 20_000 })
    await writeFile(configFile, "throw new Error('the project config was loaded')\n")
    return JSON.parse(await readFile(join(root, viteRoot, ".vitehub/bundle/client.json"), "utf8"))
  }
  const report = await buildAt("packages/web")

  const run = (args: string[]) => execFileAsync(process.execPath, [bin, "bundle", ...args], {
    cwd: root, env: { ...process.env, NO_COLOR: "1" }, timeout: 10_000,
  })
  const text = await run([])
  expect(text.stdout).toContain(`Bundle of the build from ${report.build}`)
  const json = await run(["--json"])
  expect(JSON.parse(json.stdout).build).toBe(report.build)
  const why = await run(["why", "entry.js"])
  expect(why.stdout).toContain("Client:")
  expect(why.stdout).toContain("entry.js")
  const whyJson = await run(["why", "entry.js", "--json"])
  expect(JSON.parse(whyJson.stdout).explanations).toHaveLength(1)
  await writeFile(join(root, "before.json"), json.stdout)
  const comparison = await run(["--against", "before.json", "--json"])
  expect(JSON.parse(comparison.stdout).client.delta.bytes).toBe(0)

  await writeFile(join(root, "entry.js"), 'console.log("workspace app")')
  const workspaceReport = await buildAt(".")
  expect(JSON.parse((await run(["--json"])).stdout).build).toBe(workspaceReport.build)

  const nextReport = await buildAt("packages/web")
  expect(JSON.parse((await run(["--json"])).stdout).build).toBe(nextReport.build)
}, 30_000)
