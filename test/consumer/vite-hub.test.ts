import { spawn } from "node:child_process"
import { once } from "node:events"
import { existsSync } from "node:fs"
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { isAbsolute, join, relative, resolve } from "node:path"

import { describe, expect, it } from "vitest"
import { parseAllDocuments } from "yaml"

import { filesSdkDriverPeers } from "../../packages/blob/src/internal/files-sdk-peers.ts"
import { packedWorkspacePackages } from "../../packages/internal/test-utils/published-types.ts"
import {
  availablePort,
  consumerNuxt,
  dependencySections,
  installApp,
  packWorkspacePackages,
  repoRoot,
  run,
  startNodeServer,
  usePackedPeerManifests,
  withDevServer,
  withNodeServer,
  workspaceConfig,
  type PackageManifest,
} from "./packed-app.ts"

const fixtureRoot = resolve(repoRoot, "fixtures/consumer/vite-hub")
const optionalPackages = [
  "@agntn/web",
  "@ai-sdk/mcp",
  "@chat-adapter/discord",
  "@cloudflare/sandbox",
  "@vercel/blob",
  "@vercel/queue",
  "@vercel/sandbox",
  "evalite",
  "files-sdk",
  "openworkflow",
  "vitest",
]
const storageSdkPackages = [...new Set(Object.values(filesSdkDriverPeers).flat())]
const fixtureViteHubPackages = [
  "@vite-hub/agent",
  "@vite-hub/auth",
  "@vite-hub/blob",
  "@vite-hub/channels",
  "@vite-hub/database",
  "@vite-hub/email",
  "@vite-hub/markdown-template",
  "@vite-hub/queue",
  "@vite-hub/rate-limit",
  "@vite-hub/sandbox",
  "@vite-hub/schedule",
  "@vite-hub/workflow",
  "@vite-hub/workspace",
  "vite-hub",
]


function isViteHubPackage(name: string) {
  return name === "vite-hub" || name.startsWith("@vite-hub/")
}

async function assertOnlyViteHubDependencies(appDir: string, expected: string[]) {
  const manifest = JSON.parse(await readFile(join(appDir, "package.json"), "utf8")) as PackageManifest
  const directViteHubPackages = dependencySections(manifest)
    .flatMap(section => Object.keys(section))
    .filter(isViteHubPackage)
    .sort()

  expect(directViteHubPackages).toEqual(expected)
}

async function readJavaScriptSources(dir: string, root = dir): Promise<Record<string, string>> {
  const sources: Record<string, string> = {}
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) Object.assign(sources, await readJavaScriptSources(path, root))
    else if (entry.name.endsWith(".js") || entry.name.endsWith(".mjs")) sources[relative(root, path).replaceAll("\\", "/")] = await readFile(path, "utf8")
  }
  return sources
}

async function assertOptionalPackagesUnreachable(appDir: string) {
  const script = [
    `const packages = ${JSON.stringify(optionalPackages)}`,
    "const reachable = packages.filter((name) => { try { import.meta.resolve(name); return true } catch { return false } })",
    "process.stdout.write(JSON.stringify(reachable))",
  ].join("\n")
  const { stdout } = await run("node", ["--input-type=module", "--eval", script], appDir)
  expect(JSON.parse(stdout), "optional packages must not resolve from the consumer root").toEqual([])
}

async function assertProviderRuntimeLoads(appDir: string) {
  const script = [
    "import { readdirSync, readFileSync } from \"node:fs\"",
    "import { createRequire } from \"node:module\"",
    "import { dirname, join } from \"node:path\"",
    "import { pathToFileURL } from \"node:url\"",
    "const viteHubRequire = createRequire(import.meta.resolve(\"vite-hub/package.json\"))",
    "const agentPackage = viteHubRequire.resolve(\"@vite-hub/agent/package.json\")",
    "const manifest = JSON.parse(readFileSync(agentPackage, \"utf8\"))",
    "const sections = [manifest.dependencies, manifest.optionalDependencies, manifest.peerDependencies]",
    "for (const name of [\"ai-harnesses\", \"@agentclientprotocol/sdk\"]) {",
    "  if (sections.some(section => section && name in section)) throw new Error(`Agent must bundle ${name}`)",
    "}",
    "const entry = join(dirname(agentPackage), manifest.imports[\"#vitehub/agent/provider-agent\"].default)",
    "const providerAgent = await import(pathToFileURL(entry).href)",
    "if (typeof providerAgent.createProviderAgentAdapter !== \"function\") throw new Error(\"provider runtime did not load\")",
    "const dist = join(dirname(agentPackage), \"dist\")",
    "const msgpackrFiles = readdirSync(dist, { recursive: true }).map(String)",
    "  .filter(file => file.endsWith(\".js\") && readFileSync(join(dist, file), \"utf8\").includes(\"msgpackr\"))",
    "if (msgpackrFiles.length) throw new Error(`Agent bundles msgpackr in ${msgpackrFiles.join(\", \")}. Test its fallback without the native addon.`)",
  ].join("\n")
  await run("node", ["--input-type=module", "--eval", script], appDir)
}

async function assertStorageSdksNotInstalled(appDir: string) {
  const script = [
    "import { createRequire } from \"node:module\"",
    "import { pathToFileURL } from \"node:url\"",
    "const viteHub = import.meta.resolve(\"vite-hub/package.json\")",
    "const blob = pathToFileURL(createRequire(viteHub).resolve(\"@vite-hub/blob/package.json\")).href",
    `const packages = ${JSON.stringify(storageSdkPackages)}`,
    "const installed = (name, parent) => { try { import.meta.resolve(name, parent); return true } catch (error) { return error.code !== \"ERR_MODULE_NOT_FOUND\" } }",
    "process.stdout.write(JSON.stringify(packages.filter(name => installed(name, viteHub) || installed(name, blob))))",
  ].join("\n")
  const { stdout } = await run("node", ["--experimental-import-meta-resolve", "--input-type=module", "--eval", script], appDir)
  expect(JSON.parse(stdout), "storage SDKs must not install without the app").toEqual([])
}

async function assertOneWorkspaceCopy(appDir: string) {
  const entries = await readdir(join(appDir, "node_modules/.pnpm"))
  const aiVersions = new Set(entries.filter(entry => entry.startsWith("ai@")).map(entry => entry.split("_")[0]))
  expect([...aiVersions], "one ai version").toHaveLength(1)
  expect(entries.filter(entry => entry.startsWith("@vite-hub+workspace@")), "one @vite-hub/workspace copy").toHaveLength(1)
}

describe.skipIf(process.env.VITEHUB_CONSUMER_CONTRACT !== "1")("published vite-hub consumer contract", () => {
  it("runs a standalone Agent Eval from packed packages without hoisting", async () => {
    const root = await mkdtemp(join(tmpdir(), "vite-hub-agent-eval-consumer-"))
    const appDir = join(root, "app")
    const packDir = join(root, "packs")
    const packages = ["vite-hub", "@vite-hub/agent", "@vite-hub/gateways", "@vite-hub/workspace"]

    try {
      await Promise.all([mkdir(appDir), mkdir(packDir)])
      const specs = await packWorkspacePackages(packDir, new Set(packages))
      await Promise.all([
        writeFile(join(appDir, "package.json"), JSON.stringify({
          devDependencies: {
            ...Object.fromEntries(packages.map(name => [name, specs[name]])),
            "@ai-sdk/mcp": "2.0.103",
            evalite: "1.0.0-beta.16",
            vitest: "5.1.0",
          },
          private: true,
          type: "module",
        })),
        writeFile(join(appDir, "pnpm-workspace.yaml"), workspaceConfig(specs)),
        writeFile(join(appDir, "agent.ts"), `
import { Experimental_StdioMCPTransport } from "@ai-sdk/mcp/mcp-stdio"
import { defineAgent } from "vite-hub/agent"
import { cliproxy } from "vite-hub/gateways"
import { glob } from "vite-hub/workspace"

if ([Experimental_StdioMCPTransport, cliproxy, glob].some(value => typeof value !== "function")) {
  throw new Error("A standalone Agent dependency is missing its export")
}
export default defineAgent({ driver: { run: () => "hello from a packed install" } })
`),
        writeFile(join(appDir, "eval.ts"), `
import { defineEval, textContains } from "vite-hub/agent/eval"

export default defineEval({
  scenarios: [{ name: "greets", input: { prompt: "Say hello" }, scorers: [textContains("packed install")] }],
})
`),
      ])
      await installApp(appDir, "--no-strict-peer-dependencies")
      await run("pnpm", ["exec", "vitehub", "agent", "eval", "eval.ts", "--output", "result.json", "--no-cache"], appDir)
      const result = JSON.parse(await readFile(join(appDir, "result.json"), "utf8"))
      expect(result.suites).toEqual([expect.objectContaining({ averageScore: 1, status: "success" })])
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 120_000)

  it("serves vite-hub/server routes in packed Vite and Nuxt apps that do not install h3", async () => {
    const root = await mkdtemp(join(tmpdir(), "vite-hub-server-consumer-"))
    const packDir = join(root, "packs")
    const route = `
      import { defineHandler, HTTPError } from "vite-hub/server"

      export default defineHandler((event) => {
        throw new HTTPError({ status: 404, message: \`Note \${event.context.params?.id} not found\` })
      })
    `
    async function expectNotFound(appDir: string) {
      expect(existsSync(join(appDir, "node_modules/h3")), "the app must not install h3").toBe(false)
      await withNodeServer(join(appDir, ".output/server/index.mjs"), appDir, async (origin) => {
        const response = await fetch(`${origin}/api/notes/42`)
        expect(response.status).toBe(404)
        expect(await response.text()).toContain("Note 42 not found")
      })
    }

    try {
      await mkdir(packDir, { recursive: true })
      const specs = await packWorkspacePackages(packDir, new Set(["vite-hub"]))

      const viteApp = join(root, "vite")
      await mkdir(join(viteApp, "server/api/notes"), { recursive: true })
      await Promise.all([
        writeFile(join(viteApp, "vite.config.ts"), "import { defineConfig } from \"vite\"\nimport { vitehub } from \"vite-hub\"\n\nexport default defineConfig({ plugins: [vitehub()] })\n"),
        writeFile(join(viteApp, "server/api/notes/[id].get.ts"), route),
        writeFile(join(viteApp, "package.json"), JSON.stringify({
          dependencies: { nitro: "3.0.261103-rc", vite: "8.3.5", "vite-hub": specs["vite-hub"] },
          private: true,
          type: "module",
        })),
        writeFile(join(viteApp, "pnpm-workspace.yaml"), workspaceConfig(specs)),
      ])
      await installApp(viteApp, "--strict-peer-dependencies")
      await run("pnpm", ["exec", "vite", "build"], viteApp)
      await expectNotFound(viteApp)

      const nuxtApp = join(root, "nuxt")
      await mkdir(join(nuxtApp, "server/api/notes"), { recursive: true })
      await mkdir(join(nuxtApp, "app"), { recursive: true })
      await Promise.all([
        writeFile(join(nuxtApp, "app/app.vue"), "<template><main>vite-hub/server</main></template>\n"),
        writeFile(join(nuxtApp, "nuxt.config.ts"), `export default defineNuxtConfig({ modules: ["vite-hub/nuxt"], nitro: { preset: "node-server" }, vitehub: { agent: false, host: "node" } })\n`),
        writeFile(join(nuxtApp, "server/api/notes/[id].get.ts"), route),
        writeFile(join(nuxtApp, "package.json"), JSON.stringify({
          dependencies: { ...consumerNuxt.dependencies, vite: consumerNuxt.overrides.vite, "vite-hub": specs["vite-hub"] },
          devDependencies: consumerNuxt.devDependencies,
          packageManager: "pnpm@10.33.0",
          private: true,
          type: "module",
        }, null, 2)),
        writeFile(join(nuxtApp, "pnpm-workspace.yaml"), workspaceConfig(specs, { "oxc-parser": "0.140.0", ...consumerNuxt.overrides })),
      ])
      await installApp(nuxtApp, "--no-strict-peer-dependencies")
      const build = await run("pnpm", ["exec", "nuxt", "build"], nuxtApp, { ...process.env, CI: "1", NO_COLOR: "1", NUXT_TELEMETRY_DISABLED: "1" })
      expect(`${build.stdout}${build.stderr}`, "Nuxt must not report module imports that require Nitro 2 compatibility").not.toContain("B9003")
      await expectNotFound(nuxtApp)
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 900_000)

  it("serves vite-hub/server routes on Nitro 3.0.261211-rc with strict peer checks", async () => {
    const root = await mkdtemp(join(tmpdir(), "vite-hub-nitro-261211-consumer-"))
    const packDir = join(root, "packs")
    const route = `
      import { defineHandler, HTTPError } from "vite-hub/server"

      export default defineHandler((event) => {
        throw new HTTPError({ status: 404, message: \`Note \${event.context.params?.id} not found\` })
      })
    `

    try {
      await mkdir(packDir, { recursive: true })
      const specs = await packWorkspacePackages(packDir, new Set(["vite-hub"]))
      const viteApp = join(root, "vite")
      await mkdir(join(viteApp, "server/api/notes"), { recursive: true })
      await Promise.all([
        writeFile(join(viteApp, "vite.config.ts"), "import { defineConfig } from \"vite\"\nimport { vitehub } from \"vite-hub\"\n\nexport default defineConfig({ plugins: [vitehub()] })\n"),
        writeFile(join(viteApp, "server/api/notes/[id].get.ts"), route),
        writeFile(join(viteApp, "package.json"), JSON.stringify({
          dependencies: { nitro: "3.0.261211-rc", vite: "8.3.5", "vite-hub": specs["vite-hub"] },
          private: true,
          type: "module",
        })),
        writeFile(join(viteApp, "pnpm-workspace.yaml"), workspaceConfig(specs)),
      ])
      await installApp(viteApp, "--strict-peer-dependencies")
      const lockfile = parseAllDocuments(await readFile(join(viteApp, "pnpm-lock.yaml"), "utf8")).at(-1)?.toJS() as { snapshots?: Record<string, unknown> } | undefined
      const snapshots = Object.keys(lockfile?.snapshots ?? {})
      const nitroVersions = [...new Set(snapshots.filter(key => key.startsWith("nitro@")).map(key => key.split("(")[0]))]
      const h3Versions = [...new Set(snapshots.filter(key => key.startsWith("h3@")).map(key => key.split("(")[0]))]
      expect(nitroVersions).toEqual(["nitro@3.0.261211-rc"])
      expect(h3Versions).toHaveLength(1)
      expect(h3Versions[0]).toMatch(/^h3@2\.[1-9]\d*\./)
      await run("pnpm", ["exec", "vite", "build"], viteApp)
      expect(existsSync(join(viteApp, "node_modules/h3")), "the app must not install h3").toBe(false)
      await withNodeServer(join(viteApp, ".output/server/index.mjs"), viteApp, async (origin) => {
        const response = await fetch(`${origin}/api/notes/42`)
        expect(response.status).toBe(404)
        expect(await response.text()).toContain("Note 42 not found")
      })
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 900_000)

  it("serves the local KV tutorial without installing unstorage in the app", async () => {
    const root = await mkdtemp(join(tmpdir(), "vite-hub-kv-consumer-"))
    const appDir = join(root, "app")
    const packDir = join(root, "packs")
    const tutorial = join(repoRoot, "fixtures/tutorials/server-primitives")

    try {
      await Promise.all([
        mkdir(join(appDir, "server/api"), { recursive: true }),
        mkdir(packDir, { recursive: true }),
      ])
      const specs = await packWorkspacePackages(packDir, new Set(["vite-hub", "@vite-hub/kv"]))
      await Promise.all([
        cp(join(tutorial, "vite.config.ts"), join(appDir, "vite.config.ts")),
        cp(join(tutorial, "server/api/settings.post.ts"), join(appDir, "server/api/settings.post.ts")),
        writeFile(join(appDir, "package.json"), JSON.stringify({
          dependencies: {
            "@vite-hub/kv": specs["@vite-hub/kv"],
            h3: "2.0.8",
            nitro: "3.0.261103-rc",
            vite: "8.3.5",
            "vite-hub": specs["vite-hub"],
          },
          private: true,
          type: "module",
        })),
        writeFile(join(appDir, "pnpm-workspace.yaml"), workspaceConfig(specs)),
      ])
      await installApp(appDir, "--strict-peer-dependencies")
      const vite = join(appDir, "node_modules/vite/bin/vite.js")
      const env = { PATH: process.env.PATH, HOME: process.env.HOME, CI: "1", NO_COLOR: "1" }
      await withDevServer(process.execPath, [vite], appDir, /Local:\s+(?<origin>http:\/\/127\.0\.0\.1:\d+)\//, async (origin) => {
        const response = await fetch(`${origin}/api/settings`, {
          body: JSON.stringify({ theme: "system" }),
          headers: { "content-type": "application/json" },
          method: "POST",
          signal: AbortSignal.timeout(15_000),
        })
        expect(response.status).toBe(200)
        await expect(response.json()).resolves.toEqual({ settings: { theme: "system" } })
      }, env)
      expect(existsSync(join(appDir, "node_modules/unstorage"))).toBe(false)

      await run("pnpm", ["add", "--no-hoist", "--strict-peer-dependencies", "--save-exact", "unstorage@2.0.0-alpha.10"], appDir)
      await writeFile(join(appDir, "nitro.config.ts"), `
const unstorage = import.meta.resolve("unstorage")
export default {
  deps: { paths: { unstorage } },
  hooks: {
    "build:before": (nitro) => {
      if (nitro.options.deps.paths.unstorage !== unstorage) {
        throw new Error("Nitro did not use the unstorage path from nitro.config.ts")
      }
    },
  },
}
`)
      await run(process.execPath, [vite, "build"], appDir, env)
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 120_000)

  it("serves SSH from a packed vite-hub installation with the app's ssh2 without hoisting", async () => {
    const root = await mkdtemp(join(tmpdir(), "vite-hub-sandbox-consumer-"))
    const appDir = join(root, "app")
    const packDir = join(root, "packs")

    try {
      await Promise.all([mkdir(appDir), mkdir(packDir)])
      const specs = await packWorkspacePackages(packDir)
      await Promise.all([
        writeFile(join(appDir, "package.json"), JSON.stringify({
          dependencies: { "@vite-hub/sandbox": specs["@vite-hub/sandbox"], "ssh2": "1.17.0", "vite-hub": specs["vite-hub"] },
          packageManager: "pnpm@10.33.0",
          private: true,
          type: "module",
        }, null, 2), "utf8"),
        writeFile(join(appDir, "pnpm-workspace.yaml"), workspaceConfig(specs), "utf8"),
      ])
      await installApp(appDir, "--strict-peer-dependencies")
      const hostKey = join(root, "host")
      const identity = join(root, "identity")
      await Promise.all([hostKey, identity].map(path => run("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", path], appDir)))
      const port = await availablePort()
      const child = spawn(join(appDir, "node_modules/.bin/vitehub"), [
        "sandbox", "serve", "--user", "agent", "--host-key", hostKey,
        "--authorized-key", `${identity}.pub`, "--port", String(port), "--cwd", appDir,
      ], { cwd: appDir, stdio: ["ignore", "pipe", "pipe"] })
      const closed = once(child, "close")
      let stdout = ""
      let stderr = ""
      child.stdout.on("data", chunk => { stdout += String(chunk) })
      child.stderr.on("data", chunk => { stderr += String(chunk) })
      try {
        await new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(() => reject(new Error(`SSH runner did not start.\n${stdout}${stderr}`)), 10_000)
          const ready = () => {
            if (!stdout.includes("\n")) return
            clearTimeout(timeout)
            resolve()
          }
          child.stdout.on("data", ready)
          child.once("error", error => { clearTimeout(timeout); reject(error) })
          child.once("close", () => { clearTimeout(timeout); reject(new Error(`SSH runner exited before listening.\n${stdout}${stderr}`)) })
        })
        expect(JSON.parse(stdout.trim())).toEqual({ event: "sandbox.listening", port })
        child.kill("SIGTERM")
        expect(await closed).toEqual([0, null])
        expect(stderr).toBe("")
      }
      finally {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill("SIGTERM")
          await closed
        }
      }
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 600_000)

  it("installs and builds a Blob and Queue app without the packages of other features", async () => {
    const root = await mkdtemp(join(tmpdir(), "vite-hub-lean-consumer-"))
    const appDir = join(root, "app")
    const packDir = join(root, "packs")

    try {
      await Promise.all([mkdir(join(appDir, "server/queues"), { recursive: true }), mkdir(packDir)])
      const specs = await packWorkspacePackages(packDir)
      const required = new Set(await packedWorkspacePackages(repoRoot, ["blob", "queue", "vite-hub"]))
      const requiredSpecs = Object.fromEntries(Object.entries(specs).filter(([name]) => required.has(name.replace(/^@vite-hub\//, ""))))
      const config = (features: string) => `
        import { defineConfig } from "vite"
        import { vitehub } from "vite-hub"
        export default defineConfig({ plugins: [vitehub({ env: { public: {} }, host: "cloudflare", blob: true, queue: true${features} })] })
      `
      await Promise.all([
        writeFile(join(appDir, "vite.config.ts"), config(""), "utf8"),
        writeFile(join(appDir, "server/queues/welcome.ts"), [
          'import { blob } from "vite-hub/blob"',
          'import { defineQueue } from "vite-hub/queue"',
          "export default defineQueue<{ name: string }>({ run: async ({ payload }) => {",
          "  const [error] = await blob.put(`welcome/${payload.name}.txt`, payload.name)",
          "  if (error) throw error",
          "} })",
          "",
        ].join("\n"), "utf8"),
        writeFile(join(appDir, "package.json"), JSON.stringify({
          dependencies: { "@vite-hub/blob": specs["@vite-hub/blob"], "@vite-hub/queue": specs["@vite-hub/queue"], h3: "2.0.8", nitro: "3.0.261102-rc", vite: "8.2.2", "vite-hub": specs["vite-hub"] },
          packageManager: "pnpm@10.33.0",
          devDependencies: { "@types/json-schema": "7.0.15", "@types/node": "24.19.1", typescript: "6.0.3" },
          private: true,
          type: "module",
        }, null, 2), "utf8"),
        writeFile(join(appDir, "tsconfig.json"), JSON.stringify({
          compilerOptions: { module: "ESNext", moduleResolution: "Bundler", target: "ESNext", noEmit: true, strict: true, skipLibCheck: false, types: ["node"] },
          include: ["vite.config.ts"],
        }, null, 2), "utf8"),
        writeFile(join(appDir, "pnpm-workspace.yaml"), workspaceConfig(requiredSpecs), "utf8"),
      ])
      await installApp(appDir, "--no-strict-peer-dependencies")

      const installed = await readdir(join(appDir, "node_modules/.pnpm"))
      const featurePackages = ["@vite-hub+agent@", "@vite-hub+auth@", "@vite-hub+realtime@", "@vite-hub+shell@", "@vite-hub+ui@", "better-auth@", "@tiptap+core@", "drizzle-orm@", "drizzle-kit@", "@libsql+client@", "ssh2@", "shiki@", "workflow@", "just-bash@", "ai-harnesses@"]
      expect(installed.filter(entry => featurePackages.some(prefix => entry.startsWith(prefix)))).toEqual([])
      await run("pnpm", ["exec", "tsc", "--noEmit"], appDir)
      await run("pnpm", ["exec", "vite", "build"], appDir)
      expect(existsSync(join(appDir, ".output/server/index.mjs"))).toBe(true)

      await writeFile(join(appDir, "vite.config.ts"), config(", agent: true"), "utf8")
      await expect(run("pnpm", ["exec", "vite", "build"], appDir)).rejects.toThrow("Install them in your app with: pnpm add @vite-hub/agent")

      await writeFile(join(appDir, "vite.config.ts"), config(', observability: { service: "lean-app" }'), "utf8")
      await expect(run("pnpm", ["exec", "vite", "build"], appDir)).rejects.toThrow("Install them in your app with: pnpm add @vite-hub/agent")

      await writeFile(join(appDir, "vite.config.ts"), config(""), "utf8")
      await writeFile(join(appDir, "server/comments.ts"), "export const comments = {}\n", "utf8")
      await expect(run("pnpm", ["exec", "vite", "build"], appDir)).rejects.toThrow('pnpm add @vite-hub/comments @vite-hub/database "drizzle-orm@1.0.0-rc.5 || 1.0.0-rc.6 || ^1.0.0"')
      await rm(join(appDir, "server/comments.ts"))
      await writeFile(join(appDir, "server/content.cts"), 'export { default } from "./definition"\n', "utf8")
      await writeFile(join(appDir, "server/definition.ts"), 'import { defineContent } from "vite-hub/content"\nexport default defineContent({ collections: {} })\n', "utf8")
      await expect(run("pnpm", ["exec", "vite", "build"], appDir)).rejects.toThrow('pnpm add @vite-hub/content @vite-hub/cms @vite-hub/database "drizzle-orm@1.0.0-rc.5 || 1.0.0-rc.6 || ^1.0.0" @vite-hub/workspace')
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 600_000)

  it("stages Node declarations for Deno from the packed facade", async () => {
    const root = await mkdtemp(join(tmpdir(), "vite-hub-deno-consumer-"))
    const appDir = join(root, "app")
    const packDir = join(root, "packs")

    try {
      await Promise.all([
        mkdir(appDir, { recursive: true }),
        mkdir(packDir, { recursive: true }),
      ])
      const specs = await packWorkspacePackages(packDir)
      await Promise.all([
        writeFile(join(appDir, "package.json"), JSON.stringify({
          dependencies: {
            nitro: "3.0.261102-rc",
            vite: "8.0.8",
            "vite-hub": specs["vite-hub"],
          },
          packageManager: "pnpm@10.33.0",
          private: true,
          type: "module",
        }, null, 2), "utf8"),
        writeFile(join(appDir, "vite.config.mjs"), `
          import { nitro } from "nitro/vite"
          import { defineConfig } from "vite"
          import { vitehub } from "vite-hub"

          export default defineConfig({
            plugins: [vitehub({ host: "deno" }), nitro()],
          })
        `, "utf8"),
        writeFile(join(appDir, "pnpm-workspace.yaml"), workspaceConfig(specs, {
          "nitro>h3": "2.0.8",
        }), "utf8"),
      ])
      await installApp(appDir, "--strict-peer-dependencies")
      expect(existsSync(join(appDir, "node_modules/@types/node")), "the app must not own Node declarations").toBe(false)

      await run("pnpm", ["exec", "vite", "build"], appDir)

      await expect(readFile(join(appDir, ".output/deno.json"), "utf8").then(JSON.parse)).resolves.toMatchObject({
        compilerOptions: { types: ["./node_modules/@types/node/index.d.ts"] },
      })
      expect(existsSync(join(appDir, ".output/node_modules/@types/node/index.d.ts"))).toBe(true)
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 600_000)

  it("renders shipped Markdown files through a packed Nuxt route without Agents", async () => {
    const root = await mkdtemp(join(tmpdir(), "vite-hub-nuxt-markdown-consumer-"))
    const appDir = join(root, "app")
    const packDir = join(root, "packs")
    try {
      await Promise.all([
        mkdir(join(appDir, "app"), { recursive: true }),
        mkdir(join(appDir, "server/api"), { recursive: true }),
        mkdir(packDir, { recursive: true }),
      ])
      const specs = await packWorkspacePackages(packDir)
      await Promise.all([
        writeFile(join(appDir, "app/app.vue"), "<template><main>Markdown files</main></template>"),
        writeFile(join(appDir, "nuxt.config.ts"), `
          import { env } from "vite-hub/env"

          export default {
            modules: ["vite-hub/nuxt"],
            nitro: { preset: "node-server" },
            vitehub: { agent: false, host: "node", env: { server: { startupCheck: env() } } },
          }
        `),
        writeFile(join(appDir, "server/api/markdown.get.ts"), `
          import { renderMarkdownFile } from "vite-hub/markdown-template/file"
          export default () => renderMarkdownFile(
            ${JSON.stringify(join(appDir, ".output/server/templates/prompt.md"))},
            { data: { name: "Nitro" } },
          )
        `),
        writeFile(join(appDir, "package.json"), JSON.stringify({
          dependencies: {
            "@vite-hub/markdown-template": specs["@vite-hub/markdown-template"],
            h3: "2.0.8",
            ...consumerNuxt.dependencies,
            rolldown: "1.1.5",
            unplugin: "3.3.0",
            vite: "8.0.8",
            "vite-hub": specs["vite-hub"],
          },
          devDependencies: { typescript: "6.0.3", "vite-plus": "0.1.24", "vue-tsc": "3.3.7" },
          packageManager: "pnpm@10.33.0",
          private: true,
          scripts: { build: "nuxt build", typecheck: "nuxt typecheck" },
          type: "module",
        }, null, 2)),
        writeFile(join(appDir, "tsconfig.json"), '{"extends":"./.nuxt/tsconfig.json"}\n'),
        writeFile(join(appDir, "pnpm-workspace.yaml"), workspaceConfig(specs, {
          "oxc-parser": "0.140.0",
          ...consumerNuxt.overrides,
          "nitro>h3": "2.0.8",
        })),
      ])
      await installApp(appDir, "--no-strict-peer-dependencies")
      expect(await readdir(join(appDir, "node_modules/@vite-hub"))).toEqual(["markdown-template"])
      await run("pnpm", ["run", "typecheck"], appDir)
      await run("pnpm", ["run", "build"], appDir)
      await mkdir(join(appDir, ".output/server/templates"), { recursive: true })
      await writeFile(join(appDir, ".output/server/templates/prompt.md"), "Hello {{ data.name }}.")
      const { logs } = await withNodeServer(join(appDir, ".output/server/index.mjs"), appDir, async (origin) => {
        const response = await fetch(`${origin}/api/markdown`)
        expect(response.status).toBe(200)
        expect(await response.text()).toBe("Hello Nitro.")
      })
      expect(logs().stderr.match(/ENV_SERVER_VALUES_MISSING/g)).toHaveLength(1)
      expect(logs().stderr).toContain("env.server.startupCheck")
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 600_000)

  it.each([true, { driver: "kv" }] as const)("uses KV and stores Nitro cache entries through a packed Nuxt route (cache: %j)", async (cache) => {
    const root = await mkdtemp(join(tmpdir(), "vite-hub-nuxt-kv-cache-consumer-"))
    const appDir = join(root, "app")
    const packDir = join(root, "packs")
    try {
      await Promise.all([
        mkdir(join(appDir, "app"), { recursive: true }),
        mkdir(join(appDir, "server/api"), { recursive: true }),
        mkdir(packDir, { recursive: true }),
      ])
      const specs = await packWorkspacePackages(packDir)
      await Promise.all([
        writeFile(join(appDir, "app/app.vue"), "<template><main>KV and cache</main></template>"),
        writeFile(join(appDir, "nuxt.config.ts"), `
          export default {
            modules: ["vite-hub/nuxt"],
            nitro: { preset: "node-server" },
            vitehub: { agent: false, cache: ${JSON.stringify(cache)}, kv: true, host: "node" },
          }
        `),
        writeFile(join(appDir, "server/api/visits.get.ts"), `
          import { defineCachedHandler } from "nitro/cache"
          import { kv } from "vite-hub/kv"

          export default defineCachedHandler(async () => {
            const [readError, visits] = await kv.get("visits")
            if (readError) throw readError
            const next = Number(visits ?? 0) + 1
            const [writeError] = await kv.set("visits", next)
            if (writeError) throw writeError
            return { visits: next }
          }, { maxAge: 3600, name: "visits" })
        `),
        writeFile(join(appDir, "package.json"), JSON.stringify({
          dependencies: {
            "@vite-hub/kv": specs["@vite-hub/kv"],
            h3: "2.0.8",
            ...consumerNuxt.dependencies,
            rolldown: "1.1.5",
            unplugin: "3.3.0",
            vite: "8.0.8",
            "vite-hub": specs["vite-hub"],
          },
          devDependencies: { typescript: "6.0.3", "vite-plus": "0.1.24", "vue-tsc": "3.3.7" },
          packageManager: "pnpm@10.33.0",
          private: true,
          scripts: { build: "nuxt build", typecheck: "nuxt typecheck" },
          type: "module",
        }, null, 2)),
        writeFile(join(appDir, "tsconfig.json"), '{"extends":"./.nuxt/tsconfig.json"}\n'),
        writeFile(join(appDir, "pnpm-workspace.yaml"), workspaceConfig(specs, {
          "oxc-parser": "0.140.0",
          ...consumerNuxt.overrides,
          "nitro>h3": "2.0.8",
        })),
      ])
      await installApp(appDir, "--no-strict-peer-dependencies")
      await run("pnpm", ["run", "typecheck"], appDir)
      await run("pnpm", ["run", "build"], appDir)
      await withNodeServer(join(appDir, ".output/server/index.mjs"), appDir, async (origin) => {
        const first = await fetch(`${origin}/api/visits`)
        expect(first.status).toBe(200)
        expect(await first.json()).toEqual({ visits: 1 })
        const second = await fetch(`${origin}/api/visits`)
        expect(await second.json()).toEqual({ visits: 1 })
      })
      if (cache === true) expect(existsSync(join(appDir, ".vitehub/data/cache"))).toBe(true)
      else {
        const files = await readdir(join(appDir, ".vitehub/data/kv"))
        expect(files.some(file => file.startsWith("key-nitro-cache%3A") && file.endsWith(".json"))).toBe(true)
      }
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 600_000)

  it("prints the durability table and checks the instance count in a packed Nuxt Node server", async () => {
    const root = await mkdtemp(join(tmpdir(), "vite-hub-nuxt-durability-consumer-"))
    const appDir = join(root, "app")
    const packDir = join(root, "packs")
    try {
      await Promise.all([
        mkdir(join(appDir, "app"), { recursive: true }),
        mkdir(join(appDir, "server/api"), { recursive: true }),
        mkdir(packDir, { recursive: true }),
      ])
      const specs = await packWorkspacePackages(packDir)
      await Promise.all([
        writeFile(join(appDir, "app/app.vue"), "<template><main>Durability</main></template>"),
        writeFile(join(appDir, "nuxt.config.ts"), `
          export default {
            modules: ["vite-hub/nuxt"],
            nitro: { preset: "node-server" },
            vitehub: { agent: false, kv: true, host: "node" },
          }
        `),
        writeFile(join(appDir, "server/api/ping.get.ts"), "export default () => ({ ok: true })\n"),
        writeFile(join(appDir, "package.json"), JSON.stringify({
          dependencies: {
            "@vite-hub/kv": specs["@vite-hub/kv"],
            h3: "2.0.8",
            ...consumerNuxt.dependencies,
            rolldown: "1.1.5",
            unplugin: "3.3.0",
            vite: "8.0.8",
            "vite-hub": specs["vite-hub"],
          },
          packageManager: "pnpm@10.33.0",
          private: true,
          devDependencies: { typescript: "6.0.3", "vite-plus": "0.1.24", "vue-tsc": "3.3.7" },
          scripts: { build: "nuxt build" },
          type: "module",
        }, null, 2)),
        writeFile(join(appDir, "pnpm-workspace.yaml"), workspaceConfig(specs, {
          "oxc-parser": "0.140.0",
          ...consumerNuxt.overrides,
          "nitro>h3": "2.0.8",
        })),
      ])
      await installApp(appDir, "--no-strict-peer-dependencies")
      await run("pnpm", ["run", "build"], appDir)

      const split = await startNodeServer(join(appDir, ".output/server/index.mjs"), appDir, { VITEHUB_INSTANCES: "3" })
      expect(split.status).toBeUndefined()
      expect(split.code).not.toBe(0)
      expect(split.output).toContain("RUNTIME_R0017")
      expect(split.output).toContain("  - kv: fs-lite (host). Files in .vitehub/data/kv on this host.")

      const single = await startNodeServer(join(appDir, ".output/server/index.mjs"), appDir, { VITEHUB_INSTANCES: "1" })
      expect(single.status).toBe(200)
      expect(single.output).toContain("[vitehub] Durability (1 instance, from VITEHUB_INSTANCES):")
      expect(single.output).toMatch(/ {2}kv {2}fs-lite {2}host {2}Files in \.vitehub\/data\/kv on this host\./)
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 600_000)

  it("auto-imports typed Queue, KV, and Env server helpers in a packed Nuxt app", async () => {
    const root = await mkdtemp(join(tmpdir(), "vite-hub-nuxt-server-imports-consumer-"))
    const appDir = join(root, "app")
    const packDir = join(root, "packs")
    try {
      await Promise.all([
        mkdir(join(appDir, "app"), { recursive: true }),
        mkdir(join(appDir, "server/api"), { recursive: true }),
        mkdir(join(appDir, "server/queues"), { recursive: true }),
        mkdir(packDir, { recursive: true }),
      ])
      const specs = await packWorkspacePackages(packDir)
      await Promise.all([
        writeFile(join(appDir, "app/app.vue"), "<template><main>Server auto-imports</main></template>"),
        writeFile(join(appDir, "nuxt.config.ts"), `
          export default {
            modules: ["vite-hub/nuxt"],
            experimental: { nitroAutoImports: true },
            nitro: { preset: "node-server" },
            vitehub: { agent: false, kv: true, host: "node", queue: true },
          }
        `),
        writeFile(join(appDir, "server/queues/welcome.ts"), `
          export default defineQueue<{ id: string }>({ run: async ({ payload }) => {
            const [error] = await kv.set(\`welcome:\${payload.id}\`, "done")
            if (error) throw error
          } })
        `),
        writeFile(join(appDir, "server/api/welcome.post.ts"), `
          import { defineEventHandler, getQuery } from "nitro/h3"

          export default defineEventHandler(async (event) => {
            const id = String(getQuery(event).id)
            const [error, result] = await useQueue("welcome").send({ id })
            if (error) throw error
            return { queued: Boolean(result), env: typeof useServerEnv() }
          })

          // Each line fails the typecheck when its auto-import is \`any\`, because the directive is then unused.
          export function typeChecks() {
            // @ts-expect-error useQueue needs a Queue name.
            void useQueue()
            // @ts-expect-error kv.get needs a key.
            void kv.get()
            // @ts-expect-error useServerEnv takes at most one event.
            void useServerEnv(undefined, undefined)
          }
        `),
        writeFile(join(appDir, "server/api/welcome.get.ts"), `
          import { defineEventHandler, getQuery } from "nitro/h3"

          export default defineEventHandler(async (event) => {
            const [error, value] = await kv.get(\`welcome:\${String(getQuery(event).id)}\`)
            if (error) throw error
            return { value: value ?? null }
          })
        `),
        writeFile(join(appDir, "server/api/env.get.ts"), `
          import { defineEventHandler } from "nuxt/server"

          export default defineEventHandler(event => ({ env: typeof useServerEnv(event) }))
        `),
        writeFile(join(appDir, "package.json"), JSON.stringify({
          dependencies: {
            "@vite-hub/kv": specs["@vite-hub/kv"],
            "@vite-hub/queue": specs["@vite-hub/queue"],
            h3: "2.0.8",
            ...consumerNuxt.dependencies,
            rolldown: "1.1.5",
            unplugin: "3.3.0",
            vite: "8.0.8",
            "vite-hub": specs["vite-hub"],
          },
          devDependencies: { typescript: "6.0.3", "vite-plus": "0.1.24", "vue-tsc": "3.3.7" },
          packageManager: "pnpm@10.33.0",
          private: true,
          scripts: { build: "nuxt build", typecheck: "nuxt typecheck" },
          type: "module",
        }, null, 2)),
        writeFile(join(appDir, "tsconfig.json"), '{"extends":"./.nuxt/tsconfig.json"}\n'),
        writeFile(join(appDir, "pnpm-workspace.yaml"), workspaceConfig(specs, {
          "oxc-parser": "0.140.0",
          ...consumerNuxt.overrides,
          "nitro>h3": "2.0.8",
        })),
      ])
      await installApp(appDir, "--no-strict-peer-dependencies")
      await run("pnpm", ["run", "typecheck"], appDir)
      const declarations = await readFile(join(appDir, ".nuxt/types/server-imports.d.ts"), "utf8")
      for (const name of ["defineQueue", "kv", "useQueue", "useServerEnv"]) expect(declarations).toContain(name)
      await run("pnpm", ["run", "build"], appDir)
      await withNodeServer(join(appDir, ".output/server/index.mjs"), appDir, async (origin) => {
        const queued = await fetch(`${origin}/api/welcome?id=first`, { method: "POST" })
        expect(queued.status).toBe(200)
        expect(await queued.json()).toEqual({ env: "object", queued: true })
        expect(await (await fetch(`${origin}/api/env`)).json()).toEqual({ env: "object" })
        await expect.poll(async () => (await (await fetch(`${origin}/api/welcome?id=first`)).json()) as unknown, { timeout: 10_000 })
          .toEqual({ value: "done" })
      })
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 600_000)

  it("preserves Agent chat data through a packed Nuxt route", async () => {
    const root = await mkdtemp(join(tmpdir(), "vite-hub-nuxt-agent-consumer-"))
    const appDir = join(root, "app")
    const packDir = join(root, "packs")

    try {
      await Promise.all([
        mkdir(join(appDir, "app"), { recursive: true }),
        mkdir(join(appDir, "server/agents"), { recursive: true }),
        mkdir(packDir, { recursive: true }),
      ])
      const specs = await packWorkspacePackages(packDir)
      await Promise.all([
        writeFile(join(appDir, "app/app.vue"), `
          <script setup lang="ts">
          const chat = useChat(useAgent("contract"))
          const title = computed(() => chat.data.value.get("title", "title"))
          </script>
          <template><main>{{ title }}</main></template>
        `, "utf8"),
        writeFile(join(appDir, "nuxt.config.ts"), `
          export default {
            modules: ["vite-hub/nuxt"],
            nitro: { preset: "node-server" },
            vitehub: { agent: true, host: "node" },
          }
        `, "utf8"),
        writeFile(join(appDir, "server/agents/disabled.ts"), `
          import { defineAgent } from "vite-hub/agent"
          import { webChat } from "vite-hub/agent/channels"

          export default defineAgent({
            channels: { web: webChat({ route: false }) },
            driver: { run: () => "DISABLED_OUTPUT" },
          })
        `, "utf8"),
        writeFile(join(appDir, "server/agents/contract.ts"), `
          import { defineAgent } from "vite-hub/agent"
          import { progressSummary, title } from "vite-hub/agent/capabilities"
          import { webChat } from "vite-hub/agent/channels"

          class HybridResult {
            async *[Symbol.asyncIterator]() {
              yield { text: "GENERIC_OUTPUT", type: "text-delta" }
              yield { type: "finish" }
            }

            toUIMessageStream() {
              return new ReadableStream({
                async start(controller) {
                  controller.enqueue({ messageId: "assistant-1", type: "start" })
                  await new Promise(resolve => setTimeout(resolve, 1_000))
                  controller.enqueue({ id: "text-1", type: "text-start" })
                  controller.enqueue({ delta: "NATIVE_OUTPUT", id: "text-1", type: "text-delta" })
                  controller.enqueue({ id: "text-1", type: "text-end" })
                  await new Promise(resolve => setTimeout(resolve, 30))
                  controller.enqueue({ finishReason: "stop", type: "finish" })
                  controller.close()
                },
              })
            }
          }

          export default defineAgent({
            capabilities: [
              title({ execute: async () => {
                await new Promise(resolve => setTimeout(resolve, 30))
                return "Generated inventory title"
              } }),
              progressSummary({ execute: () => {
                console.log("PROGRESS_TICK")
                return "Checking inventory"
              }, intervalMs: 50 }),
            ],
            channels: { web: webChat() },
            driver: { run: () => new HybridResult() },
          })
        `, "utf8"),
        writeFile(join(appDir, "package.json"), JSON.stringify({
          dependencies: {
            "@vite-hub/agent": specs["@vite-hub/agent"],
            "@vite-hub/channels": specs["@vite-hub/channels"],
            "@vite-hub/database": specs["@vite-hub/database"],
            "@vite-hub/sandbox": specs["@vite-hub/sandbox"],
            "@vite-hub/workflow": specs["@vite-hub/workflow"],
            "drizzle-orm": "1.0.0-rc.6",
            h3: "2.0.8",
            ...consumerNuxt.dependencies,
            rolldown: "1.1.5",
            unplugin: "3.3.0",
            vite: "8.0.8",
            "vite-hub": specs["vite-hub"],
          },
          devDependencies: {
            libsql: "0.5.29",
            typescript: "6.0.3",
            "vite-plus": "0.1.24",
            "vue-tsc": "3.3.7",
          },
          optionalDependencies: {
            "@libsql/linux-x64-gnu": "0.5.29",
          },
          packageManager: "pnpm@10.33.0",
          private: true,
          scripts: { build: "nuxt build", typecheck: "nuxt typecheck" },
          type: "module",
        }, null, 2), "utf8"),
        writeFile(join(appDir, "tsconfig.json"), '{"extends":"./.nuxt/tsconfig.json"}\n', "utf8"),
        writeFile(join(appDir, "pnpm-workspace.yaml"), workspaceConfig(specs, {
          "oxc-parser": "0.140.0",
          ...consumerNuxt.overrides,
          "nitro>h3": "2.0.8",
        }), "utf8"),
      ])

      await installApp(appDir, "--no-strict-peer-dependencies")
      await assertOnlyViteHubDependencies(appDir, ["@vite-hub/agent", "@vite-hub/channels", "@vite-hub/database", "@vite-hub/sandbox", "@vite-hub/workflow", "vite-hub"])
      await run("pnpm", ["run", "typecheck"], appDir)
      await run("pnpm", ["run", "build"], appDir)

      const server = await withNodeServer(join(appDir, ".output/server/index.mjs"), appDir, async (origin) => {
        const request = {
          body: JSON.stringify({
            id: "packed-contract",
            messages: [{ id: "user-1", parts: [{ text: "Explain inventory health", type: "text" }], role: "user" }],
          }),
          headers: { "content-type": "application/json" },
          method: "POST",
        } as const
        const response = await fetch(`${origin}/_vitehub/agents/contract/chat`, request)
        const body = await response.text()
        const disabledResponse = await fetch(`${origin}/_vitehub/agents/disabled/chat`, request)
        const disabledBody = await disabledResponse.text()
        await new Promise(resolve => setTimeout(resolve, 50))
        return {
          body,
          disabledBody,
          disabledStatus: disabledResponse.status,
          headers: Object.fromEntries(response.headers),
          status: response.status,
        }
      })
      const events = server.value.body
        .split(/\r?\n/)
        .filter(line => line.startsWith("data: ") && line !== "data: [DONE]")
        .map(line => JSON.parse(line.slice(6)) as { data?: { summary?: string, title?: string }, delta?: string, id?: string, type: string })
      const titles = events.filter(event => event.type === "data-title")
      const finishIndex = events.findIndex(event => event.type === "finish")
      const progressIndex = events.findIndex(event => event.type === "data-progress-summary")
      const titleIndexes = events.flatMap((event, index) => event.type === "data-title" ? [index] : [])
      const logs = `${server.logs().stdout}\n${server.logs().stderr}`

      expect(server.value.status, `${server.value.body}\n${server.logs().stdout}\n${server.logs().stderr}`).toBe(200)
      expect(server.value.headers["x-vercel-ai-ui-message-stream"]).toBe("v1")
      expect(events[0]?.type).toBe("start")
      expect(titles).toEqual([
        expect.objectContaining({ data: expect.objectContaining({ title: "Explain inventory health" }), id: "title" }),
        expect.objectContaining({ data: expect.objectContaining({ title: "Generated inventory title" }), id: "title" }),
      ])
      expect(titleIndexes.every(index => index > 0 && index < finishIndex)).toBe(true)
      expect(progressIndex).toBeGreaterThan(0)
      expect(progressIndex).toBeLessThan(finishIndex)
      expect(events, `${server.logs().stdout}\n${server.logs().stderr}`).toContainEqual(expect.objectContaining({ data: expect.objectContaining({ summary: "Checking inventory" }), type: "data-progress-summary" }))
      expect(events).toContainEqual(expect.objectContaining({ delta: "NATIVE_OUTPUT", type: "text-delta" }))
      expect(server.value.body).not.toContain("GENERIC_OUTPUT")
      expect(server.value.disabledStatus).toBe(404)
      expect(server.value.disabledBody).not.toContain("DISABLED_OUTPUT")
      expect(events.at(-1)?.type).toBe("finish")
      expect(logs.match(/PROGRESS_TICK/g)?.length).toBeGreaterThan(1)
      expect(logs).not.toMatch(/AbortError|progressSummary\(\) generation failed|unhandledRejection/i)
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 600_000)

  it("serves Console operations on the Nuxt development server", async () => {
    const root = await mkdtemp(join(tmpdir(), "vite-hub-nuxt-console-dev-consumer-"))
    const appDir = join(root, "app")
    const packDir = join(root, "packs")

    try {
      await Promise.all([
        mkdir(join(appDir, "app"), { recursive: true }),
        mkdir(packDir, { recursive: true }),
      ])
      const specs = await packWorkspacePackages(packDir)
      await Promise.all([
        writeFile(join(appDir, "app/app.vue"), "<template><main>ViteHub</main></template>\n", "utf8"),
        writeFile(join(appDir, "nuxt.config.ts"), `
          export default defineNuxtConfig({
            compatibilityDate: "2026-10-01",
            modules: ["vite-hub/nuxt"],
            vitehub: { console: { auth: false }, comments: false, kv: true, host: "node" },
          })
        `, "utf8"),
        writeFile(join(appDir, "package.json"), JSON.stringify({
          dependencies: {
            "@vite-hub/kv": specs["@vite-hub/kv"],
            h3: "2.0.8",
            ...consumerNuxt.dependencies,
            rolldown: "1.1.5",
            unplugin: "3.3.0",
            vite: "8.0.8",
            "vite-hub": specs["vite-hub"],
          },
          devDependencies: { "vite-plus": "0.1.24" },
          packageManager: "pnpm@10.33.0",
          private: true,
          type: "module",
        }, null, 2), "utf8"),
        writeFile(join(appDir, "pnpm-workspace.yaml"), workspaceConfig(specs, {
          "oxc-parser": "0.140.0",
          ...consumerNuxt.overrides,
          "nitro>h3": "2.0.8",
        }), "utf8"),
      ])
      await installApp(appDir, "--no-strict-peer-dependencies")

      const server = await withDevServer("pnpm", ["exec", "nuxt", "dev", "--no-fork"], appDir, /Ready in/, async (origin) => {
        const sections = await fetch(`${origin}/_vitehub/rpc`, {
          body: JSON.stringify({ m: "sections.list", a: [{}], t: "q", i: "sections" }),
          headers: { "content-type": "application/json", "x-vitehub-console": "1" },
          method: "POST",
        })
        return {
          sections: { body: await sections.text(), status: sections.status },
        }
      })

      expect(server.value.sections.status, server.value.sections.body).toBe(200)
      const sections = JSON.parse(server.value.sections.body)
      expect(sections).toMatchObject({ i: "sections", r: { sections: expect.arrayContaining(["kv", "env"]) }, t: "s" })
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 600_000)

  it("builds Nuxt database middleware with the app's Database package", async () => {
    const root = await mkdtemp(join(tmpdir(), "vite-hub-nuxt-consumer-"))
    const appDir = join(root, "app")
    const packDir = join(root, "packs")

    try {
      await Promise.all([
        mkdir(appDir, { recursive: true }),
        mkdir(packDir, { recursive: true }),
      ])
      const specs = await packWorkspacePackages(packDir)
      await mkdir(join(appDir, "server/databases/default/migrations"), { recursive: true })
      await Promise.all([
        writeFile(join(appDir, "app.vue"), "<template><main>ViteHub</main></template>\n", "utf8"),
        writeFile(join(appDir, "server/databases/default.ts"), [
          'import { defineDatabase } from "vite-hub/database"',
          "export default defineDatabase({ schema: {} })",
          "",
        ].join("\n"), "utf8"),
        writeFile(join(appDir, "server/databases/default/migrations/0001_portable.sql"), "SELECT 1;\n", "utf8"),
        writeFile(join(appDir, "nuxt.config.ts"), `
          export default defineNuxtConfig({
            modules: ["vite-hub/nuxt"],
            nitro: { cloudflare: { deployConfig: true }, preset: "cloudflare_module" },
            vitehub: {
              database: {
                driver: "cloudflare",
                databaseId: "00000000-0000-0000-0000-000000000000",
                databaseName: "portable-db",
              },
              host: "cloudflare",
            },
          })
        `, "utf8"),
        writeFile(join(appDir, "package.json"), JSON.stringify({
          dependencies: {
            "@vite-hub/database": specs["@vite-hub/database"],
            "drizzle-orm": "1.0.0-rc.6",
            h3: "2.0.8",
            ...consumerNuxt.dependencies,
            rolldown: "1.1.5",
            unplugin: "3.3.0",
            vite: "8.0.8",
            "vite-hub": specs["vite-hub"],
          },
          devDependencies: { "drizzle-kit": "1.0.0-rc.6", "vite-plus": "0.1.24" },
          packageManager: "pnpm@10.33.0",
          private: true,
          scripts: { build: "nuxt build" },
          type: "module",
        }, null, 2), "utf8"),
        writeFile(join(appDir, "pnpm-workspace.yaml"), workspaceConfig(specs, {
          "oxc-parser": "0.140.0",
          ...consumerNuxt.overrides,
          "nitro>h3": "2.0.8",
        }), "utf8"),
      ])
      await installApp(appDir, "--no-strict-peer-dependencies")

      await assertOnlyViteHubDependencies(appDir, ["@vite-hub/database", "vite-hub"])
      await run("pnpm", ["run", "build"], appDir)

      const middleware = await readFile(join(appDir, ".vitehub/nitro/database/middleware.ts"), "utf8")
      expect(middleware).toMatch(/ from "[^"]*@vite-hub\+database@[^"]*\/runtime\/state[^"]*"/u)
      expect(middleware).not.toContain("from 'nitro'")

      const artifactDir = join(root, "artifact")
      await cp(join(appDir, ".output/server"), artifactDir, { recursive: true })
      await rm(join(appDir, "server"), { recursive: true })
      const wrangler = JSON.parse(await readFile(join(artifactDir, "wrangler.json"), "utf8")) as {
        d1_databases?: Array<{ migrations_dir?: string }>
      }
      const migrationsDir = wrangler.d1_databases?.[0]?.migrations_dir
      expect(migrationsDir).toBeDefined()
      expect(isAbsolute(migrationsDir!)).toBe(false)
      expect(existsSync(resolve(artifactDir, migrationsDir!))).toBe(true)
      const migrations = await run(process.execPath, [
        join(repoRoot, "node_modules/wrangler/bin/wrangler.js"),
        "d1",
        "migrations",
        "list",
        "DB",
        "--local",
        "--config",
        join(artifactDir, "wrangler.json"),
        "--persist-to",
        join(artifactDir, ".wrangler"),
      ], artifactDir)
      expect(migrations.stdout).toContain("0001_portable.sql")
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 600_000)

  it("imports packed Channels without the Agent peer", async () => {
    const root = await mkdtemp(join(tmpdir(), "vite-hub-channels-consumer-"))
    const appDir = join(root, "app")
    const packDir = join(root, "packs")

    try {
      await Promise.all([mkdir(appDir), mkdir(packDir)])
      const specs = await packWorkspacePackages(packDir, new Set(["vite-hub", "@vite-hub/channels"]))
      await Promise.all([
        writeFile(join(appDir, "package.json"), JSON.stringify({
          dependencies: { "@vite-hub/channels": specs["@vite-hub/channels"], "vite-hub": specs["vite-hub"] },
          private: true,
          type: "module",
        })),
        writeFile(join(appDir, "pnpm-workspace.yaml"), workspaceConfig(specs)),
      ])
      await installApp(appDir, "--no-strict-peer-dependencies")
      const installed = await readdir(join(appDir, "node_modules/.pnpm"))
      expect(installed.some(entry => entry.startsWith("@vite-hub+agent@"))).toBe(false)
      await run(process.execPath, ["--input-type=module", "-e", `
        import assert from 'node:assert/strict'
        import { defineChannel, defineChannelTrigger, ignored } from 'vite-hub/channels'
        const channel = defineChannel({ adapter: { kind: 'log', send: text => ({ id: text }) } })
        assert.deepEqual(await channel.adapter.send('sent'), { id: 'sent' })
        assert.equal(defineChannelTrigger({ invoke: () => ignored('later') }).invoke().status, 200)
      `], appDir)
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 120_000)

  it("publishes Browser actions without installing Playwright by default", async () => {
    const root = await mkdtemp(join(tmpdir(), "vite-hub-browser-consumer-"))
    const appDir = join(root, "app")
    const packDir = join(root, "packs")

    try {
      await Promise.all([
        mkdir(appDir, { recursive: true }),
        mkdir(packDir, { recursive: true }),
      ])
      const specs = await packWorkspacePackages(packDir, new Set([
        "@vite-hub/browser",
        "@vite-hub/runtime",
      ]))
      await Promise.all([
        writeFile(join(appDir, "index.ts"), `
          import { useBrowser } from "@vite-hub/browser"
          export async function load() {
            return await useBrowser().content("https://example.com")
          }
        `, "utf8"),
        writeFile(join(appDir, "package.json"), JSON.stringify({
          dependencies: {
            "@vite-hub/browser": specs["@vite-hub/browser"],
          },
          devDependencies: {
            "@types/node": "24.13.3",
          },
          private: true,
          type: "module",
        }, null, 2), "utf8"),
        writeFile(join(appDir, "pnpm-workspace.yaml"), workspaceConfig(specs), "utf8"),
      ])
      await installApp(appDir, "--strict-peer-dependencies")
      await assertOnlyViteHubDependencies(appDir, ["@vite-hub/browser"])
      const { stdout: prodDependencies } = await run("pnpm", ["list", "--depth", "Infinity", "--prod", "--json"], appDir)
      expect(prodDependencies).not.toContain("@cloudflare/playwright")
      expect(prodDependencies).not.toContain("playwright-core")
      await run(process.execPath, [
        resolve(repoRoot, "node_modules/typescript/bin/tsc"),
        "--module",
        "NodeNext",
        "--moduleResolution",
        "NodeNext",
        "--noEmit",
        "--strict",
        "--target",
        "ESNext",
        "--types",
        "node",
        "index.ts",
      ], appDir)
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 120_000)

  it("reports the missing Workspace shell runtime from a packed consumer", async () => {
    const root = await mkdtemp(join(tmpdir(), "vite-hub-workspace-consumer-"))
    const appDir = join(root, "app")
    const packDir = join(root, "packs")

    try {
      await Promise.all([
        mkdir(appDir, { recursive: true }),
        mkdir(packDir, { recursive: true }),
      ])
      const specs = await packWorkspacePackages(packDir, new Set([
        "@vite-hub/forge",
        "@vite-hub/sandbox",
        "@vite-hub/markdown-template",
        "@vite-hub/runtime",
        "@vite-hub/source",
        "@vite-hub/workspace",
      ]))
      await Promise.all([
        writeFile(join(appDir, "index.ts"), `
          import { createWorkspace } from "@vite-hub/workspace"
          import type {
            History,
            HistoryCheckpoint,
            HistoryCheckpointOptions,
            WorkspacePrepareSessionProgressEvent,
            WorkspaceSessionHost,
          } from "@vite-hub/workspace"

          declare const host: WorkspaceSessionHost
          declare const history: History<HistoryCheckpoint>
          const checkpointOptions: HistoryCheckpointOptions = { message: "packed consumer" }
          void history.checkpoint(checkpointOptions)
          const workspace = createWorkspace({ name: "packed-consumer" })
          void workspace.startSession({
            signal: new AbortController().signal,
            host,
            onProgress(event: WorkspacePrepareSessionProgressEvent) {
              console.log(event.id, event.durationMs, event.data?.bytes, event.data?.files)
            },
            writeBack: { exclude: [".consumer-cache"] },
          })
        `, "utf8"),
        writeFile(join(appDir, "package.json"), JSON.stringify({
          dependencies: {
            "@vite-hub/workspace": specs["@vite-hub/workspace"],
            ai: "7.0.19",
          },
          private: true,
          type: "module",
        }, null, 2), "utf8"),
        writeFile(join(appDir, "pnpm-workspace.yaml"), workspaceConfig(specs), "utf8"),
      ])
      await installApp(appDir, "--strict-peer-dependencies")
      await run(process.execPath, [
        resolve(repoRoot, "node_modules/typescript/bin/tsc"),
        "--module",
        "NodeNext",
        "--moduleResolution",
        "NodeNext",
        "--noEmit",
        "--skipLibCheck",
        "--strict",
        "--target",
        "ESNext",
        "index.ts",
      ], appDir)
      const missingShell = await run("node", ["--input-type=module", "--eval", `
        import { createWorkspaceTools } from "@vite-hub/workspace"
        let shellResolved = true
        try { import.meta.resolve("@vite-hub/shell") } catch { shellResolved = false }
        try {
          await createWorkspaceTools({}).shell.execute({ command: "pwd" })
          throw new Error("Workspace shell unexpectedly loaded")
        }
        catch (error) {
          process.stdout.write(JSON.stringify({
            causeCode: error.cause?.code,
            code: error.code,
            message: error.message,
            name: error.name,
            shellResolved,
          }))
        }
      `], appDir)
      expect(JSON.parse(missingShell.stdout)).toEqual({
        causeCode: "ERR_MODULE_NOT_FOUND",
        code: "WORKSPACE_FAILED",
        message: "[vitehub] Install @vite-hub/shell to use Workspace Tools shell commands.",
        name: "ViteHubError",
        shellResolved: false,
      })
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 120_000)

  it("installs, typechecks, and builds without workspace or hoisting access", async () => {
    const root = await mkdtemp(join(tmpdir(), "vite-hub-consumer-"))
    const appDir = join(root, "app")
    const packDir = join(root, "packs")

    try {
      await Promise.all([
        cp(fixtureRoot, appDir, { recursive: true }),
        mkdir(packDir, { recursive: true }),
      ])
      await assertOnlyViteHubDependencies(appDir, fixtureViteHubPackages)

      const specs = await packWorkspacePackages(packDir)
      await usePackedPeerManifests(appDir, specs)
      await writeFile(join(appDir, "pnpm-workspace.yaml"), workspaceConfig(specs), "utf8")
      await installApp(appDir, "--strict-peer-dependencies")

      const appRequire = createRequire(join(appDir, "package.json"))
      const authRequire = createRequire(appRequire.resolve("@vite-hub/auth/package.json"))
      for (const peer of ["better-auth", "@better-auth/drizzle-adapter/relations-v2"]) {
        expect(authRequire.resolve(peer), `packed Auth must resolve the app's ${peer}`).toBe(appRequire.resolve(peer))
      }

      await run("node", [
        "--input-type=module",
        "--eval",
        "let resolved = false; try { import.meta.resolve('@vite-hub/runtime'); resolved = true } catch {} if (resolved) throw new Error('a bundled owner package resolved from the consumer root')",
      ], appDir)
      await assertOptionalPackagesUnreachable(appDir)
      await assertStorageSdksNotInstalled(appDir)
      await assertOneWorkspaceCopy(appDir)
      await assertProviderRuntimeLoads(appDir)

      await run("pnpm", ["run", "typecheck"], appDir)
      const emailSecretSentinel = "re_vitehub-email-build-secret"
      await run("pnpm", ["run", "build"], appDir, {
        ...process.env,
        RESEND_API_KEY: emailSecretSentinel,
      })
      await run("pnpm", ["run", "typecheck"], appDir)
      const generatedEnvTypes = await readFile(join(appDir, ".vitehub/env/server.d.ts"), "utf8")
      expect(generatedEnvTypes).toMatch(/import\("[^"\n]*[\\/]env[\\/]dist[\\/]internal[\\/]server\.js"\)\.EnvAccessContext/)
      expect(generatedEnvTypes).not.toContain('import("@vite-hub/env/bridge")')
      await writeFile(join(appDir, "env-typecheck.json"), JSON.stringify({
        compilerOptions: {
          module: "ESNext",
          moduleResolution: "Bundler",
          noEmit: true,
          skipLibCheck: false,
          strict: true,
          target: "ES2022",
          types: ["node"],
        },
        files: [".vitehub/env/server.d.ts", ".vitehub/types/env.d.ts"],
      }), "utf8")
      await run("pnpm", ["exec", "tsc", "-p", "env-typecheck.json"], appDir)

      const nodeEmailSources = await readJavaScriptSources(join(appDir, ".output/server"))
      const nodeEmailOutput = Object.values(nodeEmailSources).join("\n")
      expect(nodeEmailOutput).toContain("RESEND_API_KEY")
      expect(nodeEmailOutput).toContain("api.resend.com")
      expect(nodeEmailOutput).not.toContain(emailSecretSentinel)

      const help = await run("pnpm", ["exec", "vitehub", "--help"], appDir)
      expect(help.stdout).toContain("Usage: vitehub")
    }
    finally {
      await rm(root, { force: true, recursive: true })
    }
  }, 3_600_000)
})
