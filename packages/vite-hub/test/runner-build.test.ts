import { mkdir, readFile, readdir, symlink, writeFile } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"

import { retainProviderOutputSources } from "@vite-hub/internal/build/provider-output-sources"
import { prepareViteHubProviderSources, type ViteHubProviderImportContributor } from "@vite-hub/internal/build/vite"
import { createBuilder, resolveConfig } from "vite"
import { afterEach, describe, expect, it, vi } from "vitest"

import { vitehub } from "vite-hub"
import { runnerOptions } from "../src/runner-build.ts"
import { tempDir } from "./support/slice-b/temp-dir.ts"

import type { NitroPluginConfig } from "nitro/vite"
import type { ViteHubOptions } from "../src/plugins.ts"

const files = {
  "index.html": "<script type=\"module\" src=\"/src/main.ts\"></script>\n",
  "package.json": JSON.stringify({ name: "shop", private: true, type: "module" }),
  "public/app.txt": "app file\n",
  "server.ts": "export default { fetch: () => new Response(\"app-entry-marker\") }\n",
  "server/agents/learner.ts": `import { hostname } from "node:os"
import { defineAgent } from "vite-hub/agent"
export default defineAgent({ name: "learner", description: "Learns.", runner: "home", driver: { run: () => "learner-module-marker " + hostname() } })
`,
  "server/agents/support.ts": `import { defineAgent } from "vite-hub/agent"
export default defineAgent({ name: "support", driver: { run: () => "support-module-marker" } })
`,
  "server/schedules/learn.ts": `import { runAgent } from "vite-hub/agent"
import { defineSchedule } from "vite-hub/schedule"
import learner from "../agents/learner.ts"
export default defineSchedule({ cron: "0 3 * * *", runner: "home", run: async () => { await runAgent(learner, { prompt: "schedule-module-marker" }) } })
`,
  "src/main.ts": "document.title = \"client-module-marker\"\n",
}

async function project(changes: Record<string, string> = {}) {
  const root = await tempDir("vitehub-runner-build-")
  await symlink(resolve(import.meta.dirname, "../../../node_modules"), join(root, "node_modules"), "dir")
  for (const [path, source] of Object.entries({ ...files, ...changes })) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), source)
  }
  return root
}

const appOptions = { agent: true, console: true, database: true, host: "node", name: "shop", observability: { otlp: { ingest: true } }, publicUrl: "https://shop.example.com", schedule: true } as const

async function build(root: string, { base, nitroOptions, options }: { base?: string, nitroOptions?: NitroPluginConfig, options?: ViteHubOptions } = {}) {
  const { nitro } = await import("nitro/vite")
  const builder = await createBuilder({ base, configFile: false, logLevel: "silent", plugins: [vitehub({ ...appOptions, ...options }), nitro(nitroOptions)], root })
  await builder.buildApp()
  const output = join(root, ".output")
  const entries = await readdir(output, { recursive: true, withFileTypes: true })
  const paths = entries.filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name).slice(output.length + 1))
  const sources = await Promise.all(paths.filter(path => /\.m?js$/.test(path) && !path.includes("node_modules")).map(path => readFile(join(output, path), "utf8")))
  return { code: sources.join("\n"), output, paths }
}

afterEach(() => vi.unstubAllEnvs())

describe("a build for a runner", () => {
  it("has only the Agents and Schedules of the runner", async () => {
    const root = await project()
    vi.stubEnv("VITEHUB_RUNNER", "home")
    const { code, output, paths } = await build(root)
    for (const marker of ["learner-module-marker", "schedule-module-marker", "https://shop.example.com/_vitehub/otlp"]) expect(code).toContain(marker)
    for (const marker of ["support-module-marker", "app-entry-marker", "client-module-marker"]) expect(code).not.toContain(marker)
    expect(paths.filter(path => path.startsWith("public/"))).toEqual([])
    await expect(readFile(join(output, "shop-home.service"), "utf8")).resolves.toContain("HOST=127.0.0.1")
  }, 180_000)

  it("leaves out what the app gives to Nitro", async () => {
    const database = "import { db } from \"vite-hub/database\"\n"
    const handler = (marker: string) => `import { defineHandler } from "nitro"\n${database}export default defineHandler(() => ["${marker}", typeof db])\n`
    const root = await project({
      "nitro.config.ts": `import { defineConfig } from "nitro"
export default defineConfig({
  errorHandler: "./server/app-error.ts",
  handlers: [{ handler: "./server/configured.ts", route: "/configured" }],
  plugins: ["./server/app-plugin.ts"],
  routeRules: { "/old": { redirect: "/route-rule-leak" } },
  storage: { orders: { base: "./storage-leak", driver: "fs-lite" } },
})
`,
      "server/api/orders.ts": handler("scanned-route-leak"),
      "server/app-error.ts": "export default () => new Response(\"app-error-leak\")\n",
      "server/app-plugin.ts": `${database}export default () => console.log("configured-plugin-leak", typeof db)\n`,
      "server/assets/terms.txt": "server-asset-leak\n",
      "server/channels/support.ts": `${database}import { defineChannel } from "vite-hub/channels"\nimport { webhook } from "vite-hub/channels/adapters"\nexport default defineChannel({ adapter: webhook({ path: "/channel-leak", secret: false }), messages: async () => console.log(typeof db) })\n`,
      "server/comments.ts": "export default { marker: \"comments-leak\" }\n",
      "server/configured.ts": handler("configured-route-leak"),
      "server/plugins/scanned.ts": `${database}export default () => console.log("scanned-plugin-leak", typeof db)\n`,
      "server/tasks/clean.ts": `import { defineTask } from "nitro/task"\n${database}export default defineTask({ run: () => ({ result: ["task-leak", typeof db] }) })\n`,
      "src/entry-server.ts": `${database}export default { fetch: () => new Response("entry-server-leak" + typeof db) }\n`,
    })
    vi.stubEnv("VITEHUB_RUNNER", "home")
    const { code, paths } = await build(root, { base: "/shop/", nitroOptions: { serverDir: "./server" }, options: { host: "cloudflare" } })
    for (const marker of ["learner-module-marker", "https://shop.example.com/shop/_vitehub/otlp"]) expect(code).toContain(marker)
    expect([...code.matchAll(/[a-z-]+-leak/g)].map(([leak]) => leak)).toEqual([])
    expect(paths.filter(path => path.startsWith("public/"))).toEqual([])
  }, 180_000)

  it.each(["cloudflare_module", "node-cluster", "node-middleware"])("fails when nitro() sets the preset %s", async (preset) => {
    const root = await project()
    vi.stubEnv("VITEHUB_RUNNER", "home")
    await expect(build(root, { nitroOptions: { preset } })).rejects.toThrow("A runner is a standalone Node.js server")
  }, 180_000)

  it("leaves the module of the Agent and the Schedule out of the app", async () => {
    const { code, paths } = await build(await project())
    for (const marker of ["support-module-marker", "app-entry-marker"]) expect(code).toContain(marker)
    for (const marker of ["learner-module-marker", "schedule-module-marker"]) expect(code).not.toContain(marker)
    expect(paths).toContain("public/app.txt")
    expect(paths).toContain("shop.service")
  }, 180_000)

  it.each(["office", undefined])("rejects a Schedule import of an Agent assigned to %s", async (runner) => {
    const root = await project({
      "server/agents/learner.ts": files["server/agents/learner.ts"].replace('runner: "home",', runner ? `runner: "${runner}",` : ""),
    })
    vi.stubEnv("VITEHUB_RUNNER", "home")
    await expect(build(root)).rejects.toThrow("imports an Agent assigned elsewhere")
  }, 180_000)

  it.each([true, false])("replaces a runner implementation imported by a standalone Schedule with agent %s", async (agent) => {
    const root = await project({
      "server/agents/learner.ts": 'import learner from "../../lib/learner"; export { learner as default }',
      "lib/learner.ts": files["server/agents/learner.ts"],
      "server/schedules/learn.ts": files["server/schedules/learn.ts"].replace("../agents/", "../../lib/").replace('runner: "home",', ""),
    })
    const config = await resolveConfig({ configFile: false, logLevel: "silent", plugins: [vitehub({ agent, schedule: true })], root }, "build")
    const sources = await retainProviderOutputSources({
      artifactDir: await tempDir("vitehub-schedule-sources-"),
      paths: [join(root, "server/schedules/learn.ts")],
      roots: [root],
    })
    await prepareViteHubProviderSources([...config.plugins] as ViteHubProviderImportContributor[], sources)
    const file = join(root, "lib/learner.ts")
    const code = await readFile(sources.resolve(file), "utf8")
    expect(code).toContain('"driver":"external"')
    expect(code).toContain('"runner":"home"')
    expect(code).not.toContain("learner-module-marker")
    expect(await readFile(file, "utf8")).toBe(files["server/agents/learner.ts"])
  })

  it("keeps ordinary Agent exports intact for Workflow discovery", async () => {
    const root = await project()
    const config = await resolveConfig({ configFile: false, logLevel: "silent", plugins: [vitehub({ agent: true, schedule: true })], root }, "build")
    const support = join(root, "server/agents/support.ts")
    const learner = join(root, "server/agents/learner.ts")
    const sources = await retainProviderOutputSources({
      artifactDir: await tempDir("vitehub-workflow-sources-"),
      paths: [support, learner],
      roots: [root],
    })
    await prepareViteHubProviderSources([...config.plugins] as ViteHubProviderImportContributor[], { ...sources, runnerOnly: true })
    expect(await readFile(sources.resolve(support), "utf8")).toBe(files["server/agents/support.ts"])
    expect(await readFile(sources.resolve(learner), "utf8")).toContain('"driver":"external"')
  })

  it("rejects runner imports in the app without the Agent plugin", async () => {
    const root = await project({
      "server/schedules/learn.ts": files["server/schedules/learn.ts"].replace('runner: "home",', ""),
    })
    await expect(build(root, { options: { agent: false, console: false, observability: false } })).rejects.toThrow("app build imports an Agent assigned elsewhere")
  }, 180_000)

  it.each([true, false])("rejects a direct implementation import on another runner with agent %s", async (agent) => {
    const root = await project({
      "server/agents/learner.ts": 'export { default } from "../../lib/learner"',
      "lib/learner.ts": files["server/agents/learner.ts"].replace('"home"', '"office"'),
      "server/schedules/learn.ts": files["server/schedules/learn.ts"].replace("../agents/", "../../lib/"),
    })
    vi.stubEnv("VITEHUB_RUNNER", "home")
    await expect(build(root, { options: { agent } })).rejects.toThrow("imports an Agent assigned elsewhere")
  }, 180_000)

  it("checks Agent placement even without the Agent plugin", async () => {
    const root = await project({
      "server/agents/learner.ts": files["server/agents/learner.ts"].replace('"home"', '"office"'),
    })
    vi.stubEnv("VITEHUB_RUNNER", "home")
    await expect(build(root, { options: { agent: false } })).rejects.toThrow("imports an Agent assigned elsewhere")
  }, 180_000)

  it("rejects implicit Schedule discovery from a different root", async () => {
    const root = await project()
    vi.stubEnv("VITEHUB_RUNNER", "home")
    await expect(resolveConfig({ configFile: false, logLevel: "silent", plugins: [vitehub({ agent: true })], root }, "build")).rejects.toMatchObject({ code: "VITE_HUB_DEFINITION_ROOT_MISMATCH" })
  })

  it("ignores disabled integrations when checking for an empty runner", async () => {
    const root = await project()
    vi.stubEnv("VITEHUB_RUNNER", "home")
    await expect(resolveConfig({ configFile: false, logLevel: "silent", plugins: [vitehub({ agent: false, schedule: false })], root }, "build")).rejects.toMatchObject({ code: "VITE_HUB_RUNNER_EMPTY" })
  })

  it("fails when no Agent and no Schedule names the runner", async () => {
    const root = await project()
    vi.stubEnv("VITEHUB_RUNNER", "office")
    await expect(resolveConfig({ configFile: false, logLevel: "silent", plugins: [vitehub(appOptions)], root }, "build")).rejects.toMatchObject({ code: "VITE_HUB_RUNNER_EMPTY" })
  })

  it.each([["Database", "db", "vite-hub/database"], ["KV", "kv", "vite-hub/kv"], ["KV", "kv", "@vite-hub/kv"]])("fails when the Agent uses %s of the app", async (feature, name, id) => {
    const root = await project({ "server/agents/learner.ts": `import { ${name} } from "${id}"\n${files["server/agents/learner.ts"]}export const data = ${name}\n` })
    vi.stubEnv("VITEHUB_RUNNER", "home")
    await expect(build(root)).rejects.toThrow(`uses ${feature} of the app`)
  }, 180_000)

  it("keeps the settings of Agents and Schedules and turns off the app", async () => {
    const root = await project()
    const options = runnerOptions({ ...appOptions, auth: true, blob: true, console: true, database: true, mcp: true, sandbox: { driver: "container", tasks: { driver: "cloudflare" } }, schedule: { cron: { learn: "0 0 * * *" }, retention: "7d", runtime: { driver: "process", catchUp: "6h" } }, systemd: { environment: { HOST: "0.0.0.0" } } } as never, { projectRoot: root, viteRoot: root })
    expect(options.sandbox).toEqual({ driver: "container" })
    expect(options.kv).toEqual({ driver: "fs-lite" })
    expect(options.schedule).toEqual({ cron: { learn: "0 0 * * *" }, projectRoot: undefined, retention: "7d", runtime: { driver: "process", catchUp: "6h" } })
    expect(options).toMatchObject({ auth: false, blob: false, console: false, database: false, docker: false, mcp: false, systemd: { environment: { HOST: "0.0.0.0" } } })
  })
})
