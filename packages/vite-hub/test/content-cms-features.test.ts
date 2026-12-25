import { join } from "node:path"

import { resolveConfig } from "vite"
import { expect, it } from "vitest"

import { consoleContributedSections } from "../src/console/contributions.ts"
import { resolveCmsStoreFeatures, withCmsStorePlugins } from "../src/internal/cms-store-features.ts"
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
