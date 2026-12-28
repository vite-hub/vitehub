import { registerHooks } from "node:module"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

import { describe, expect, it, onTestFinished, vi } from "vitest"

import { resolveDefaultDeployTarget } from "../src/setup/deploy.ts"
import { createProject, pnpmManifest, runSetup, viteConfig } from "./setup-helpers.ts"
import { nuxtProject, viteProject } from "./support/temp.ts"

import type { SetupError, SetupFeatureStatus, SetupStatus } from "../src/setup/index.ts"

function feature(status: SetupStatus, id: SetupFeatureStatus["id"]): SetupFeatureStatus {
  return status.features.find(item => item.id === id)!
}

function status(root: string, env: NodeJS.ProcessEnv = {}) {
  return runSetup<SetupStatus>(["status", "--json"], root, env)
}

describe("vitehub status", () => {
  it.each([
    ['export default { host: "cloudflare" }', "{}", { name: "cloudflare", source: "config" }, "cloudflare"],
    ['export default { host: ["cloud", "flare"].join("") }', "{}", { name: "unknown", source: "config" }, "cloudflare"],
    ['export default { host: ["cloud", "flare"].join("") }', '{ ...{ host: "node" }, host: undefined }', { name: "unknown", source: "config" }, "cloudflare"],
    ['export default { host: ["cloud", "flare"].join("") }', '{ host: undefined, ...{ host: "node" } }', { name: "unknown", source: "config" }, "unknown"],
  ])("reads a literal host in status and resolves a computed file host only if it can apply (%s, %s)", async (file, inline, host, deployHost) => {
    const root = await viteProject(inline, {
      "vitehub.config.mjs": file,
      "node_modules/vite-hub/package.json": '{"name":"vite-hub","type":"module","exports":"./index.js"}',
      "node_modules/vite-hub/index.js": 'import { pathToFileURL } from "node:url"; import { join } from "node:path"; export async function loadVitehubConfig(root) { return { options: (await import(pathToFileURL(join(root, "vitehub.config.mjs")).href)).default } }',
    })
    const { json, loadConfig } = await status(root)
    expect(json.host).toEqual(host)
    expect(loadConfig).not.toHaveBeenCalled()
    await expect(resolveDefaultDeployTarget(root, {}, "vitehub provision plan")).resolves.toEqual({ host: deployHost, link: undefined })
  })

  it.each([
    ["app/server/databases/default/index.ts", "on"],
    ["app/server/databases/default/seed.ts", "off"],
    ["app/server/databases/default/migrations/old.ts", "off"],
  ])("uses the configured Vite root and ignores Database helper files: %s", async (file, enabled) => {
    const root = await createProject({
      "package.json": pnpmManifest,
      "vite.config.ts": 'import { vitehub } from "vite-hub"; export default { root: "app", plugins: [vitehub()] }',
      "server/databases/default.ts": "export {}",
      [file]: "export {}",
    })
    const { json } = await status(root)
    expect(feature(json, "database").enabled).toBe(enabled)
  })

  it.each([
    '{ sqlite: { runMigrations: true } }',
    '{ postgres: { schema: "custom" } }',
    '{ sqlite: { path: "   " } }',
    '{ postgres: { url: "" } }',
    '{ driver: "openworkflow" }',
    '{ sqlite: { path: ".data/workflows.db" } }',
    '{ postgres: { url: "postgres://localhost/workflows" } }',
  ])("needs only the Workflow package for Workflow storage options (%s)", async (options) => {
    const root = await viteProject(`{ host: "node", workflow: ${options} }`)
    const { exitCode, json } = await status(root)
    expect(exitCode).toBe(0)
    expect(feature(json, "workflow").missingPackages).toEqual(["@vite-hub/workflow"])
    expect(feature(json, "workflow").fix).toBe("pnpm add @vite-hub/workflow")
  })

  it.each([
    ["{ host: \"node\", sandbox: { tasks: true } }", "on"],
    ["{ host: \"node\", sandbox: { tasks: { driver: \"vercel\" } } }", "on"],
    ["{ host: \"node\", sandbox: { driver: \"vercel\" } }", "off"],
    ["{ host: \"node\", sandbox: false }", "off"],
  ] as const)("reads Sandbox Tasks from sandbox.tasks (%s)", async (options, enabled) => {
    const root = await viteProject(options)
    const { exitCode, json } = await status(root)
    expect(exitCode).toBe(0)
    expect(feature(json, "sandbox").enabled).toBe(enabled)
  })

  it("asks for sandbox.tasks.driver only when the host has no Sandbox", async () => {
    const root = await viteProject('{ host: "netlify", sandbox: { tasks: true } }')
    const { json } = await status(root)
    expect(JSON.stringify(feature(json, "sandbox"))).toContain("sandbox.tasks.driver")
  })

  it.each([
    ["blob", '{ driver: "s3", bucket: "assets" }', ["@aws-sdk/client-s3", "@aws-sdk/lib-storage", "@aws-sdk/s3-presigned-post", "@aws-sdk/s3-request-presigner"]],
    ["blob", '{ stores: { default: { driver: "s3", bucket: "assets" } } }', ["@aws-sdk/client-s3", "@aws-sdk/lib-storage", "@aws-sdk/s3-presigned-post", "@aws-sdk/s3-request-presigner"]],
  ] as const)("reports missing provider packages for %s: %s", async (id, options, packages) => {
    const root = await viteProject(`{ host: "node", ${id}: ${options} }`)
    const { json } = await status(root)
    expect(feature(json, id).missingPackages).toEqual(expect.arrayContaining([...packages]))
    for (const name of packages) expect(feature(json, id).fix).toContain(name)
  })

  it.each([
    ["node", ["@vite-hub/email", "nodemailer"]],
    ["cloudflare", ["@vite-hub/email"]],
  ] as const)("asks for nodemailer for the SMTP Email driver only where it runs (%s)", async (host, packages) => {
    const root = await viteProject(`{ host: "${host}", email: { driver: "smtp" } }`)
    const { json } = await status(root)
    expect(feature(json, "email").missingPackages).toEqual([...packages])
  })

  it("reads the host from config without loading it", async () => {
    const root = await createProject({
      "package.json": pnpmManifest,
      "vite.config.ts": `globalThis.__vitehubEvaluated = true\nthrow new Error("boom")\n${viteConfig(`{ host: "cloudflare", kv: true }`)}`,
    })

    const { exitCode, json, loadConfig, stderr } = await status(root)

    expect(exitCode).toBe(0)
    expect(stderr).toBe("")
    expect(loadConfig).not.toHaveBeenCalled()
    expect(Reflect.get(globalThis, "__vitehubEvaluated")).toBeUndefined()
    expect(json).toMatchObject({
      config: { file: "vite.config.ts", form: "vite-call" },
      framework: "vite",
      host: { name: "cloudflare", source: "config" },
      packageManager: "pnpm",
      schemaVersion: 1,
    })
    expect(feature(json, "kv")).toMatchObject({ enabled: "on", reason: "config", support: { driver: "cloudflare", level: "native" } })
  })

  it.each([
    'import * as hub from "vite-hub"; export default { plugins: [hub.vitehub({ kv: true })] }',
    'import { vitehub } from "vite-hub"; const config = { plugins: [vitehub({ kv: true })] }; export { config as default }',
  ])("reports configured features with alternate ESM syntax: %s", async (code) => {
    const root = await createProject({ "package.json": pnpmManifest, "vite.config.ts": code })
    const { json, loadConfig } = await status(root)
    expect(json.config).toMatchObject({ file: "vite.config.ts", form: "vite-call" })
    expect(feature(json, "kv")).toMatchObject({ enabled: "on", reason: "config" })
    expect(loadConfig).not.toHaveBeenCalled()
  })

  it("reads the host from the Nuxt module tuple", async () => {
    const root = await nuxtProject(`modules: [["vite-hub/nuxt", { host: "vercel" }]]`)

    const { json } = await status(root)

    expect(json).toMatchObject({ config: { file: "nuxt.config.ts", form: "nuxt-module-tuple" }, framework: "nuxt", host: { name: "vercel", source: "config" } })
  })

  it("falls back to detectHost, then node", async () => {
    const root = await viteProject("{ kv: true }")

    expect((await status(root, { NETLIFY: "true" })).json.host).toEqual({ name: "netlify", source: "env" })
    expect((await status(root, { NITRO_PRESET: "cloudflare_module" })).json.host).toEqual({ name: "cloudflare", source: "env" })
    expect((await status(root)).json.host).toEqual({ name: "node", source: "default" })
  })

  it("reads the host from the preset of nitro.config.ts when host is not set", async () => {
    const root = await viteProject("{ kv: true }", {
      "nitro.config.ts": `import { defineNitroConfig } from "nitro/config"\nexport default defineNitroConfig({ preset: "cloudflare_module" })\n`,
    })
    expect((await status(root, { NETLIFY: "true" })).json.host).toEqual({ name: "cloudflare", source: "config" })
  })

  it("lets host in vitehub() win over the preset of nitro.config.ts", async () => {
    const root = await viteProject(`{ host: "vercel" }`, {
      "nitro.config.ts": `export default { preset: "cloudflare_module" }\n`,
    })
    expect((await status(root)).json.host).toEqual({ name: "vercel", source: "config" })
  })

  it.each([`{ host: process.env.DEPLOY_TARGET, agent: true }`, `{ host: "vercel", ...shared, agent: true }`])("keeps a dynamic host unknown: %s", async (options) => {
    const root = await viteProject(options)
    const { json } = await status(root, { NETLIFY: "true" })
    expect(json.host).toEqual({ name: "unknown", source: "config" })
    expect(feature(json, "agent").support).toMatchObject({ level: "unknown" })
    const human = await runSetup(["status"], root)
    expect(human.stdout).toContain("unknown (config)")
  })

  it.each(["cts", "cjs"])("reads merged Nuxt options in nuxt.config.%s", async (extension) => {
    const root = await createProject({
      [`nuxt.config.${extension}`]: `export default defineNuxtConfig({ modules: [["vite-hub/nuxt", { host: "vercel", kv: false }]], vitehub: { host: "node", kv: true, queue: true } })`,
      "package.json": pnpmManifest,
    })
    const { json } = await status(root)
    expect(json).toMatchObject({ config: { file: `nuxt.config.${extension}`, form: "nuxt-module-tuple" }, framework: "nuxt", host: { name: "vercel", source: "config" } })
    expect(feature(json, "kv")).toMatchObject({ enabled: "off", reason: "config" })
    expect(feature(json, "queue")).toMatchObject({ enabled: "on", reason: "config" })
  })

  it("discovers Comments and its Database unless explicitly disabled", async () => {
    for (const disabled of [false, true]) {
      const root = await viteProject(disabled ? "{ comments: false }" : "{}", {
        "server/comments.ts": `throw new Error("must not load discovery files")`,
      })
      const { json } = await status(root)
      expect(feature(json, "comments")).toMatchObject({ enabled: disabled ? "off" : "on", reason: disabled ? "config" : "default" })
      expect(feature(json, "database").enabled).toBe(disabled ? "off" : "on")
      if (!disabled) expect(feature(json, "database").missingPackages).toContain("@vite-hub/database")
    }
  })

  it.each([
    ['"../frontend"', "on"],
    ["process.env.VITE_ROOT", "unknown"],
  ])("checks Daemon discovery with Vite root %s", async (viteRoot, enabled) => {
    const workspace = await createProject({
      "frontend/src/poller.daemon.ts": 'throw new Error("must not load discovery files")',
      "frontend/package.json": pnpmManifest,
      "config/package.json": pnpmManifest,
      "config/vite.config.ts": `import { vitehub } from "vite-hub"; export default { root: ${viteRoot}, plugins: [vitehub()] }`,
    })
    const { json } = await runSetup<SetupStatus>(["status", "--offline", "--json"], join(workspace, "config"))
    expect(feature(json, "daemon")).toMatchObject({ enabled, reason: "default" })
  })

  it.each([
    ['export function loader() { return "Use defineAgent()" }', "off"],
    ['export { default as loader } from "./shared"', "off"],
    ['export { loader, default } from "./shared"', "on"],
    ["export const loader = ;", "on"],
  ])("checks Daemon route exports in %s", async (source, enabled) => {
    const root = await nuxtProject('modules: ["vite-hub/nuxt"]', { "app/routes/status.daemon.ts": source })
    const { json } = await status(root)
    expect(feature(json, "daemon").enabled).toBe(enabled)
  })

  it("keeps a JavaScript Daemon with a TypeScript syntax error", async () => {
    const root = await nuxtProject('modules: ["vite-hub/nuxt"]', { "src/poller.daemon.js": "export const loader: number = 1" })
    const { json } = await status(root)
    expect(feature(json, "daemon").enabled).toBe("on")
  })

  it.each([
    ["site/src/poller.daemon.ts", "on"],
    ["src/poller.daemon.ts", "off"],
  ])("scans only the Nuxt root for Daemon suffixes in %s", async (file, enabled) => {
    const root = await nuxtProject('modules: ["vite-hub/nuxt"], rootDir: "site"', {
      [file]: 'throw new Error("must not load discovery files")',
      "site/package.json": pnpmManifest,
    })
    const { json } = await status(root)
    expect(feature(json, "daemon")).toMatchObject({ enabled, reason: "default" })
  })

  it.each([
    [`srcDir: "src"`, "server/comments.ts", "on"],
    [`srcDir: "src"`, "src/server/comments.ts", "off"],
  ])("discovers Nuxt Comments in the root server directory with %s: %s", async (options, file, enabled) => {
    const root = await nuxtProject(`modules: ["vite-hub/nuxt"], ${options}`, {
      [file]: `throw new Error("must not load discovery files")`,
    })
    const { json } = await status(root)
    expect(feature(json, "comments")).toMatchObject({ enabled, reason: "default" })
    expect(feature(json, "queue")).toMatchObject({ enabled: "off", reason: "default" })
  })

  it.each([
    ["backend", "backend/comments.ts", "on"],
    ["backend", "server/comments.ts", "off"],
    ["", "server/comments.ts", "on"],
  ])("discovers Nuxt Comments only in serverDir %j: %s", async (serverDir, file, enabled) => {
    const root = await nuxtProject(`modules: ["vite-hub/nuxt"], serverDir: ${JSON.stringify(serverDir)}`, {
      [file]: `throw new Error("must not load discovery files")`,
    })
    const { json } = await status(root)
    expect(feature(json, "comments")).toMatchObject({ enabled, reason: "default" })
    expect(feature(json, "database")).toMatchObject({ enabled, reason: enabled === "on" ? "implied" : "default" })
    if (enabled === "on") expect(feature(json, "database").missingPackages).toContain("@vite-hub/database")
  })

  it.each([
    [`serverDir: process.env.SERVER_DIR`, {}],
    ['srcDir: "src", $development: { serverDir: "backend" }', { "backend/comments.ts": "export default {}" }],
    [`extends: ["./base"]`, { "base/nuxt.config.ts": "export default {}", "base/server/comments.ts": "export default {}" }],
    ["", { "layers/base/nuxt.config.ts": "export default {}", "layers/base/server/comments.ts": "export default {}" }],
  ])("keeps unresolved Nuxt discovery unknown: %s", async (options, files) => {
    const root = await nuxtProject(`modules: ["vite-hub/nuxt"], ${options}`, files)
    const { json } = await status(root)
    expect(feature(json, "comments").enabled).toBe("unknown")
    expect(feature(json, "database").enabled).toBe("unknown")
    expect(feature(json, "kv").enabled).toBe("off")
  })

  it("keeps explicit false authoritative with unresolved Nuxt discovery", async () => {
    const root = await nuxtProject(`modules: ["vite-hub/nuxt"], serverDir: process.env.SERVER_DIR, vitehub: { comments: false, connections: false }`)
    const { json } = await status(root)
    expect(feature(json, "comments")).toMatchObject({ enabled: "off", reason: "config" })
    expect(feature(json, "database")).toMatchObject({ enabled: "unknown", reason: "default" })
  })

  it.each<Record<string, string>>([
    { "nuxt.config.ts": `export default defineNuxtConfig({ extends: ["./base"] })`, "base/nuxt.config.ts": `export default { modules: ["vite-hub/nuxt"], vitehub: { kv: true } }` },
    { "nuxt.config.ts": `export default defineNuxtConfig({})`, "layers/base/nuxt.config.ts": `export default { modules: ["vite-hub/nuxt"], vitehub: { kv: true } }` },
    { "nuxt.config.ts": `export default defineNuxtConfig({ modules: [...(enabled ? ["vite-hub/nuxt"] : [])] })` },
    { "vite.config.ts": `import { vitehub } from "vite-hub"; export default { plugins: enabled ? [vitehub({ kv: true })] : [] }` },
  ])("keeps unresolved plugin registration unknown: %j", async (files) => {
    const root = await createProject({ ...files, "package.json": pnpmManifest })
    const { json } = await status(root)
    expect(json.config).toMatchObject({ manual: "dynamic-options" })
    expect(feature(json, "kv")).toMatchObject({ enabled: "unknown", reason: "config" })
    expect(json.host.name).toBe("unknown")
  })

  it.each(["vite", "nuxt"])("reports CommonJS %s config as manual instead of absent", async (framework) => {
    const root = await createProject({
      [`${framework}.config.cjs`]: framework === "vite"
        ? `const { vitehub } = require("vite-hub"); module.exports = { plugins: [vitehub({ kv: true })] }`
        : `module.exports = { modules: ["vite-hub/nuxt"], vitehub: { kv: true } }`,
      "package.json": pnpmManifest,
    })
    const { json } = await status(root)
    expect(json.config).toMatchObject({ manual: "dynamic-options" })
    expect(json.host.name).toBe("unknown")
    expect(feature(json, "kv")).toMatchObject({ enabled: "unknown", reason: "config" })
  })

  it.each([
    ['modules: ["vite-hub/nuxt"], vitehub: { kv: true }, ...shared', "unknown"],
    ['...shared, modules: ["vite-hub/nuxt"], vitehub: { kv: true }', "on"],
  ])("preserves Nuxt root spread precedence: %s", async (properties, enabled) => {
    const root = await nuxtProject(properties)
    const { json } = await status(root)
    expect(feature(json, "kv")).toMatchObject({ enabled, reason: "config" })
    if (enabled === "unknown") {
      expect(json.config).toMatchObject({ manual: "spread" })
      expect(json.host.name).toBe("unknown")
    }
  })

  it("uses the active package resolver for dependencies outside node_modules", async () => {
    const root = await createProject({
      ".yarn/cache/schedule/index.cjs": `throw new Error("must not load installed packages")`,
      "package.json": JSON.stringify({ packageManager: "yarn@4.0.0" }),
      "vite.config.ts": viteConfig("{ schedule: true }"),
    })
    const hooks = registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier === "@vite-hub/schedule" && context.parentURL === pathToFileURL(join(root, "package.json")).href) {
          return { shortCircuit: true, url: pathToFileURL(join(root, ".yarn/cache/schedule/index.cjs")).href }
        }
        return nextResolve(specifier, context)
      },
    })
    onTestFinished(() => {
      hooks.deregister()
    })
    const { json } = await status(root)
    expect(json.packageManager).toBe("yarn")
    expect(feature(json, "schedule").missingPackages).toEqual([])
    expect(feature(json, "schedule").fix).toBeUndefined()
  })

  it("excludes packages resolved only through NODE_PATH", async () => {
    const root = await viteProject("{ schedule: true }")
    const global = await createProject({
      "node_modules/@vite-hub/schedule/package.json": JSON.stringify({ name: "@vite-hub/schedule", main: "index.cjs" }),
      "node_modules/@vite-hub/schedule/index.cjs": `throw new Error("must not load global packages")`,
    })
    vi.stubEnv("NODE_PATH", join(global, "node_modules"))
    const hooks = registerHooks({
      resolve(specifier, context, nextResolve) {
        if (context.parentURL === pathToFileURL(join(root, "package.json")).href && (specifier === "@vite-hub/schedule" || specifier === "@vite-hub/schedule/package.json")) {
          const file = specifier.endsWith("/package.json") ? "package.json" : "index.cjs"
          return { shortCircuit: true, url: pathToFileURL(join(global, "node_modules/@vite-hub/schedule", file)).href }
        }
        return nextResolve(specifier, context)
      },
    })
    onTestFinished(() => {
      hooks.deregister()
      vi.unstubAllEnvs()
    })
    const { json } = await status(root)
    expect(feature(json, "schedule").missingPackages).toEqual(["@vite-hub/schedule"])
  })

  it.each([
    ["{ agent: process.env.AGENT === '1' }", "workflow", "off"],
    ["{ console: true }", "comments", "off"],
    ["{ comments: process.env.COMMENTS === '1' }", "database", "unknown"],
    ["{ comments: process.env.COMMENTS === '1', database: false }", "database", "off"],
    ["{ console: process.env.CONSOLE === '1' }", "comments", "off"],
    ["{ console: process.env.CONSOLE === '1' }", "database", "off"],
    ["{ console: process.env.CONSOLE === '1', comments: false }", "database", "off"],
    ["{ console: process.env.CONSOLE === '1', database: false }", "database", "off"],
    ["{ kv: true, ...shared }", "kv", "unknown"],
    ["{ ...shared, kv: true }", "kv", "on"],
  ] as const)("propagates only possible implications: %s / %s", async (options, id, enabled) => {
    const root = await viteProject(options)
    const { json } = await status(root)
    expect(feature(json, id).enabled).toBe(enabled)
  })

  it("reports factored plugin calls as manual instead of absent", async () => {
    const root = await createProject({
      "package.json": pnpmManifest,
      "vite.config.ts": `import { vitehub } from "vite-hub"\nconst plugin = vitehub({ kv: true }); export default { plugins: [plugin] }`,
    })
    const { json } = await status(root)
    expect(json.config).toMatchObject({ manual: "dynamic-options" })
    expect(feature(json, "kv").enabled).toBe("unknown")
  })

  it("lists the install command for a missing owner package", async () => {
    const root = await viteProject("{ schedule: true, database: true }")
    const installed = await viteProject("{ schedule: true, database: true }", {
      "node_modules/@vite-hub/schedule/package.json": "{}",
      "node_modules/drizzle-orm/package.json": JSON.stringify({ exports: { ".": "./index.js" }, name: "drizzle-orm" }),
    })
    const issuers = new Set([root, installed].map(directory => pathToFileURL(join(directory, "package.json")).href))
    const packageDirs = [root, installed].map(directory => `${pathToFileURL(join(directory, "node_modules")).href}/`)
    const hooks = registerHooks({
      resolve(specifier, context, nextResolve) {
        const result = nextResolve(specifier, context)
        if (issuers.has(context.parentURL ?? "") && !packageDirs.some(directory => result.url.startsWith(directory))) throw new Error("Package is outside the test fixture")
        return result
      },
    })
    onTestFinished(() => {
      hooks.deregister()
    })
    const missing = (await status(root)).json
    expect(feature(missing, "schedule")).toMatchObject({ fix: "pnpm add @vite-hub/schedule", missingPackages: ["@vite-hub/schedule"] })
    expect(feature(missing, "database")).toMatchObject({
      fix: 'pnpm add @vite-hub/database "drizzle-orm@1.0.0-rc.5 || 1.0.0-rc.6 || ^1.0.0" && pnpm add -D "drizzle-kit@1.0.0-rc.5 || 1.0.0-rc.6 || ^1.0.0"',
      missingPackages: ["@vite-hub/database", "drizzle-orm", "drizzle-kit"],
    })

    const found = (await status(installed)).json
    expect(feature(found, "schedule").missingPackages).toEqual([])
    expect(feature(found, "schedule").fix).toBeUndefined()
    expect(feature(found, "database").missingPackages).toEqual(["@vite-hub/database", "drizzle-kit"])
  })

  it("reports env on by default and keeps workflow off for agent", async () => {
    const node = await viteProject("{ agent: true }")
    const { json } = await status(node)
    expect(feature(json, "env")).toMatchObject({ enabled: "on", reason: "default" })
    expect(feature(json, "workflow")).toMatchObject({ enabled: "off", reason: "default" })
    expect(feature(json, "kv")).toMatchObject({ enabled: "off", reason: "default" })

    const disabled = await viteProject("{ agent: true, workflow: false, env: false }")
    const off = (await status(disabled)).json
    expect(feature(off, "workflow")).toMatchObject({ enabled: "off", reason: "config" })
    expect(feature(off, "env")).toMatchObject({ enabled: "off", reason: "config" })
  })

  it("reports unknown for a non-literal option and exits 0", async () => {
    const expression = await viteProject(`{ kv: process.env.KV === "1" }`)
    const run = await status(expression)
    expect(run.exitCode).toBe(0)
    expect(feature(run.json, "kv")).toMatchObject({ enabled: "unknown", reason: "config", missingPackages: [] })

    const dynamic = await createProject({
      "package.json": pnpmManifest,
      "vite.config.ts": `import { vitehub } from "vite-hub"\nconst options = { kv: true }\nexport default { plugins: [vitehub(options)] }\n`,
    })
    const manual = await status(dynamic)
    expect(manual.exitCode).toBe(0)
    expect(manual.json.config).toEqual({ file: "vite.config.ts", line: 3, manual: "dynamic-options" })
    expect(feature(manual.json, "kv")).toMatchObject({ enabled: "unknown", reason: "config" })

    const human = await runSetup(["status"], dynamic)
    expect(human.exitCode).toBe(0)
    expect(human.stdout).toMatch(/^config +vite\.config\.ts:3: manual \(dynamic-options\)$/mu)
  })

  it("returns SETUP_NOT_A_PROJECT with exit 1 without package.json", async () => {
    const root = await createProject()

    const { exitCode, json, stderr } = await runSetup<{ schemaVersion: number, error: SetupError }>(["status", "--json"], root)

    expect(exitCode).toBe(1)
    expect(stderr).toBe("")
    expect(json).toEqual({
      error: {
        code: "SETUP_NOT_A_PROJECT",
        docs: "https://vitehub.dev/docs/cli/diagnostics/setup_not_a_project",
        fix: "Run the command in the folder of your Vite or Nuxt app, where its package.json is.",
        message: `${root} has no package.json, vite.config, or nuxt.config file.`,
        why: `${root} has no package.json, vite.config, or nuxt.config file.`,
      },
      schemaVersion: 1,
    })

    const human = await runSetup(["status"], root)
    expect(human.exitCode).toBe(1)
    expect(human.stdout).toBe("")
    expect(human.stderr).toContain("SETUP_NOT_A_PROJECT")
  })
})
