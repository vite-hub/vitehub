import { join } from "node:path"

import { createBuilder, resolveConfig, type Plugin } from "vite"
import { expect, it } from "vitest"

import { consoleContributedSections } from "../src/console/contributions.ts"
import { vitehub } from "../src/index.ts"
import { resolveCmsStoreFeatures, withCmsStorePlugins } from "../src/internal/cms-store-features.ts"
import { viteConfigFilePlugins } from "../src/internal/vite-config-file.ts"
import { withNitroHostPlugins } from "../src/nitro-host-plugins.ts"
import { tempDir } from "./support/temp-dir.ts"

const cmsContent = (store: string) => `import { defineContent } from '@vite-hub/content'\nexport default defineContent({ collections: {}, store: { type: '${store}' } })`

it.each(["github", "blob-database"] as const)("resolves %s services for Nuxt and Vite", async store => {
  const root = await tempDir("vitehub-cms-features-", { "server/content.ts": cmsContent(store) })
  const expected = { blob: store === "github" ? undefined : true, database: true, workspace: true }
  expect(resolveCmsStoreFeatures({}, { projectRoot: root })).toEqual(expected)
  expect(resolveCmsStoreFeatures({ blob: false }, { projectRoot: root })).toEqual({ ...expected, blob: false })
  const options = { blob: undefined, database: undefined, workspace: undefined }
  let selected: typeof options | undefined
  const config = await resolveConfig({
    root,
    configFile: false,
    plugins: withCmsStorePlugins(options, resolved => [
      { name: "selected-services", config: () => { selected = resolved } },
      ...(resolved.blob ? [{ name: "blob-service" }] : []),
    ]),
  }, "build")
  expect(selected).toEqual(expected)
  expect(config.plugins.some(plugin => plugin.name === "blob-service")).toBe(store !== "github")
})

it.each([undefined, "github", "blob-database"] as const)("enables comments with the %s CMS store", async store => {
  const root = await tempDir("vitehub-comments-features-", {
    "server/comments.ts": "export default defineComments({})",
    ...(store ? { "server/content.ts": cmsContent(store) } : {}),
  })
  const expected = { blob: store === "blob-database" ? true : undefined, database: true, workspace: store ? true : undefined }
  expect(resolveCmsStoreFeatures({}, { projectRoot: root })).toEqual(expected)
  expect(resolveCmsStoreFeatures({ database: false }, { projectRoot: root })).toEqual({ ...expected, database: false })
  const options = { blob: undefined, database: undefined, workspace: undefined }
  let selected: typeof options | undefined
  const config = await resolveConfig({
    root,
    configFile: false,
    plugins: withCmsStorePlugins(options, resolved => [
      { name: "selected-services", config: () => { selected = resolved } },
      ...(resolved.database ? [{ name: "database-service" }] : []),
      ...(resolved.blob ? [{ name: "blob-service" }] : []),
      ...(resolved.workspace ? [{ name: "workspace-service" }] : []),
    ]),
  }, "build")
  expect(selected).toEqual(expected)
  expect(config.plugins.some(plugin => plugin.name === "database-service")).toBe(true)
  expect(config.plugins.some(plugin => plugin.name === "blob-service")).toBe(store === "blob-database")
  expect(config.plugins.some(plugin => plugin.name === "workspace-service")).toBe(Boolean(store))
})

it("turns the Database on for the comments option without server/comments.ts", async () => {
  const root = await tempDir("vitehub-comments-option-")
  expect(resolveCmsStoreFeatures({ comments: true }, { projectRoot: root })).toEqual({ comments: true, database: true })
  expect(resolveCmsStoreFeatures({ comments: true, database: false }, { projectRoot: root })).toEqual({ comments: true, database: false })
  expect(resolveCmsStoreFeatures({}, { projectRoot: root })).toEqual({})
})

it("turns the Database on for authDatabase() in server/auth.ts unless auth is false", async () => {
  const root = await tempDir("vitehub-auth-database-", {
    "server/auth.ts": `import { defineAuth } from 'vite-hub/auth'\nimport { authDatabase } from 'vite-hub/auth/database'\nexport default defineAuth({ database: authDatabase(), emailAndPassword: { enabled: true } })`,
  })
  expect(resolveCmsStoreFeatures({ auth: true }, { projectRoot: root })).toEqual({ auth: true, database: true })
  expect(resolveCmsStoreFeatures({ auth: false }, { projectRoot: root })).toEqual({ auth: false })
  const selected = async (auth: boolean) => {
    const config = await resolveConfig({
      root,
      configFile: false,
      plugins: withCmsStorePlugins({ auth, database: undefined }, resolved => resolved.database ? [{ name: "database-service" }] : []),
    }, "build")
    return config.plugins.some(plugin => plugin.name === "database-service")
  }
  expect(await selected(true)).toBe(true)
  expect(await selected(false)).toBe(false)
})

it("leaves the Database off for server/auth.ts without authDatabase()", async () => {
  const root = await tempDir("vitehub-auth-memory-", {
    "server/auth.ts": `import { defineAuth } from 'vite-hub/auth'\nexport default defineAuth({ database: 'memory' })`,
  })
  expect(resolveCmsStoreFeatures({ auth: true }, { projectRoot: root })).toEqual({ auth: true })
})

it("leaves the Database off for server/comments.ts with comments: false", async () => {
  const root = await tempDir("vitehub-comments-off-", { "server/comments.ts": "export default defineComments({})" })
  expect(resolveCmsStoreFeatures({ comments: false }, { projectRoot: root })).toEqual({ comments: false })
  const config = await resolveConfig({
    root,
    configFile: false,
    plugins: withCmsStorePlugins({ comments: false, database: undefined }, resolved => resolved.database ? [{ name: "database-service" }] : []),
  }, "build")
  expect(config.plugins.some(plugin => plugin.name === "database-service")).toBe(false)
})

it.each([
  ["github", {}],
  ["blob-database", { schedule: { docs: "https://vitehub.dev/docs/content/scheduling#run-due-schedules", message: "Nothing publishes scheduled documents. Add a Schedule Definition that calls `content.publishDue()`." } }],
] as const)("asks the %s CMS store for a publishDue() runner only when it can schedule", async (store, setup) => {
  const root = await tempDir("vitehub-cms-console-", { "server/content.ts": cmsContent(store) })
  const inspect = consoleContributedSections.get("content")!.documents!.inspect!
  await expect(inspect({ discoveryRoot: root, projectRoot: root, scheduleDefinitions: [] }, join(root, "server/content.ts"))).resolves.toEqual(setup)
})

it("builds plugins once synchronously without proxy getters and skips bridges when all discoverable options are explicit", async () => {
  let calls = 0
  const root = await tempDir("vitehub-single-pass-")
  const plugins = withCmsStorePlugins(
    { auth: undefined, blob: undefined, database: undefined, kv: undefined, workspace: undefined },
    resolved => {
      calls++
      return [{ name: "probe-plugin", resolveId: () => (resolved.database ? "db" : "plain") }]
    },
    { auth: true },
  )
  expect(calls).toBe(1)
  const probe = (plugins.flat() as Plugin[]).find(plugin => plugin.name === "probe-plugin")!
  expect(Object.getOwnPropertyDescriptor(probe, "resolveId")?.get).toBeUndefined()

  const config = await resolveConfig({ root, configFile: false, logLevel: "silent", plugins }, "build")
  expect(calls).toBe(1)
  const resolvedProbe = config.plugins.find(plugin => plugin.name === "probe-plugin")!
  expect(Object.getOwnPropertyDescriptor(resolvedProbe, "resolveId")?.get).toBeUndefined()
  expect(config.plugins.some(plugin => plugin.name.startsWith("vite-hub/cms-store-features/"))).toBe(false)

  let explicitCalls = 0
  const explicit = withCmsStorePlugins(
    { auth: false, blob: false, database: false, kv: false, workspace: false },
    () => {
      explicitCalls++
      return [{ name: "explicit-plugin" }]
    },
    { auth: true },
  )
  expect(explicitCalls).toBe(1)
  expect((explicit.flat() as Plugin[]).some(plugin => plugin.name.startsWith("vite-hub/cms-store-features/"))).toBe(false)
})

it("installs discovered plugins once per build environment", async () => {
  const root = await tempDir("vitehub-cms-builder-", { "server/content.ts": cmsContent("blob-database") })
  const plugins = withCmsStorePlugins({ blob: undefined }, resolved => resolved.blob ? [{ name: "blob-service" }] : [])
  const input = { root, configFile: false as const, plugins, environments: { client: {}, ssr: {} } }
  const builder = await createBuilder(input)
  expect(input.plugins).toBe(plugins)
  for (const environment of [builder.environments.client!, builder.environments.ssr!]) {
    expect(environment.plugins.filter(plugin => plugin.name === "blob-service")).toHaveLength(1)
  }
})

it.each(["vitehub", "nitro"])("isolates plugins selected by the %s config loader", async (loader) => {
  const root = await tempDir("vitehub-loader-builder-", {
    "package.json": JSON.stringify({ private: true, type: "module" }),
    [`${loader}.config.mjs`]: loader === "vitehub" ? "export default { host: 'node' }" : "export default { preset: 'node-server' }",
    "server/databases/default.ts": "export default defineDatabase({ schema: {} })",
  })
  const options = { env: false, console: false } as const
  const plugins = viteConfigFilePlugins(options, () => withNitroHostPlugins(options))
  const input = { root, configFile: false as const, plugins, environments: { client: {}, ssr: {} } }
  const builder = await createBuilder(input)
  expect(input.plugins).toBe(plugins)
  for (const environment of [builder.environments.client!, builder.environments.ssr!]) {
    expect(environment.getTopLevelConfig().plugins.filter(plugin => plugin.name === "@vite-hub/database/vite")).toHaveLength(1)
  }
})

it("keeps option validation errors synchronous in vitehub()", () => {
  expect(() => vitehub({ unknownFeatureOption: true } as Parameters<typeof vitehub>[0])).toThrow(/unknownFeatureOption/)
  expect(() => vitehub({ host: "vercel", queue: { driver: "postgres" } })).toThrow("works with the \"node\" host only")
  expect(() => vitehub({ comments: true, database: false })).toThrow(/database.*false/i)
})

it("discovers auth, database, and kv in one pass and respects explicit false opt-outs", async () => {
  const root = await tempDir("vitehub-combined-discovery-", {
    "package.json": JSON.stringify({ name: "combined-discovery", private: true, type: "module" }),
    "server/auth.ts": `import { defineAuth } from 'vite-hub/auth'\nimport { authDatabase } from 'vite-hub/auth/database'\nexport default defineAuth({ database: authDatabase() })\n`,
    "server/content.ts": `import { defineContent } from 'vite-hub/content'\nimport { github } from 'vite-hub/source'\nexport default defineContent({ sources: { docs: github({ repo: 'acme/docs', ref: 'main' }) } })\n`,
  })
  const auto = await resolveConfig({ root, configFile: false, logLevel: "silent", plugins: vitehub({ host: "node", env: false }) }, "build")
  const autoNames = auto.plugins.map(plugin => plugin.name)
  expect(autoNames).toEqual(expect.arrayContaining(["@vite-hub/auth/vite", "@vite-hub/database/vite", "@vite-hub/kv/vite"]))
  expect(autoNames.some(name => name.startsWith("vite-hub/cms-store-features/"))).toBe(false)
  const resolvedDep = auto.plugins.find(plugin => plugin.name === "vite-hub/dependencies")!
  expect(Object.getOwnPropertyDescriptor(resolvedDep, "resolveId")?.get).toBeUndefined()

  const disabled = await resolveConfig({
    root,
    configFile: false,
    logLevel: "silent",
    plugins: vitehub({ host: "node", env: false, auth: false, database: false, kv: false }),
  }, "build")
  const disabledNames = disabled.plugins.map(plugin => plugin.name)
  expect(disabledNames).not.toContain("@vite-hub/auth/vite")
  expect(disabledNames).not.toContain("@vite-hub/database/vite")
  expect(disabledNames).not.toContain("@vite-hub/kv/vite")
})

it("composes deferred discovery with vitehub.config.ts and nitro.config.mjs", async () => {
  const configFileRoot = await tempDir("vitehub-config-file-cms-", {
    "package.json": JSON.stringify({ name: "config-file-cms", private: true, type: "module" }),
    "vitehub.config.mjs": "export default { env: false, host: 'node' }\n",
    "server/content.ts": cmsContent("blob-database"),
  })
  const fromConfigFile = await resolveConfig({ root: configFileRoot, configFile: false, logLevel: "silent", plugins: vitehub() }, "build")
  expect(fromConfigFile.plugins.map(plugin => plugin.name)).toEqual(expect.arrayContaining([
    "@vite-hub/blob/vite",
    "@vite-hub/database/vite",
    "@vite-hub/workspace/vite",
  ]))

  const nitroRoot = await tempDir("vitehub-nitro-host-db-", {
    "package.json": JSON.stringify({ name: "nitro-host-db", private: true, type: "module" }),
    "nitro.config.mjs": "export default { preset: 'cloudflare-module', compatibilityDate: '2025-01-01' }\n",
    "server/databases/default.ts": "import { defineDatabase } from 'vite-hub/database'\nexport default defineDatabase({ schema: {} })\n",
  })
  const fromNitro = await resolveConfig({ root: nitroRoot, configFile: false, logLevel: "silent", plugins: vitehub({ env: false }) }, "build")
  expect(fromNitro.plugins.map(plugin => plugin.name)).toContain("@vite-hub/database/vite")
  expect((fromNitro as typeof fromNitro & { nitro?: { preset?: string } }).nitro?.preset).toBe("cloudflare-module")
})
