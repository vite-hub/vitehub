import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { resolveAuthViteConfig } from "../src/config.ts"
import { discoverAuthClient } from "../src/discovery.ts"
import { resolveAuthTableSpecs } from "../src/table-specs.ts"

const tempDirs: string[] = []

function createLayeredProject(layerNames: string[]) {
  const rootDir = mkdtempSync(join(tmpdir(), "vitehub-auth-layers-"))
  tempDirs.push(rootDir)
  const write = (path: string, source: string[]) => {
    const file = join(rootDir, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, [...source, ""].join("\n"))
    return file
  }
  return { rootDir, serverDirs: [join(rootDir, "server"), ...layerNames.map(name => join(rootDir, "layers", name, "server"))], write }
}

const definition = (options: string[], imports: string[] = []) => [
  "import { defineAuth } from '@vite-hub/auth'",
  "import { authDatabase } from '@vite-hub/auth/database'",
  ...imports,
  "export default defineAuth({",
  "  database: authDatabase(),",
  ...options,
  "})",
]

afterEach(() => {
  for (const directory of tempDirs.splice(0)) rmSync(directory, { force: true, recursive: true })
})

describe("Auth Definitions of Nuxt layers", () => {
  it("fails when the app Definition drops the columns of a layer Definition", () => {
    const { rootDir, serverDirs, write } = createLayeredProject(["accounts"])
    write("layers/accounts/server/auth.ts", definition(["  plugins: [admin()],", "  user: { additionalFields: { plan: { type: 'string' } } },"], ["import { admin } from 'better-auth/plugins'"]))
    write("server/auth.ts", definition([]))

    expect(() => resolveAuthViteConfig(undefined, rootDir, { serverDirs })).toThrow(expect.objectContaining({
      code: "AUTH_LAYER_DEFINITION_REPLACED",
      why: expect.stringMatching(/^server\/auth\.ts replaces the Auth Definition of a Nuxt layer, layers\/accounts\/server\/auth\.ts, .*: user\.role, user\.banned, user\.banReason, user\.banExpires, user\.plan, session\.impersonatedBy\. /),
    }))
  })

  it("fails when the app Definition keeps users outside the Database of the layer Definition", () => {
    const { rootDir, serverDirs, write } = createLayeredProject(["accounts"])
    write("layers/accounts/server/auth.ts", definition([]))
    write("server/auth.ts", ["import { defineAuth } from '@vite-hub/auth'", "export default defineAuth({ database: 'memory' })"])

    expect(() => resolveAuthViteConfig(undefined, rootDir, { serverDirs })).toThrow(expect.objectContaining({
      code: "AUTH_LAYER_DEFINITION_REPLACED",
      why: expect.stringContaining("user, session, account, verification"),
    }))
  })

  it("lets the app Definition replace a layer Definition when it keeps the tables and columns of the layer", () => {
    const { rootDir, serverDirs, write } = createLayeredProject(["accounts"])
    write("layers/accounts/server/auth.ts", definition(["  plugins: [admin()],"], ["import { admin } from 'better-auth/plugins'"]))
    const app = write("server/auth.ts", definition(["  plugins: [admin(), username()],"], ["import { admin, username } from 'better-auth/plugins'"]))

    const config = resolveAuthViteConfig(undefined, rootDir, { serverDirs })
    expect(config?.definition.handler).toBe(app)
    expect(config?.tables).toEqual({ database: "default", schema: { plugins: ["admin", "username"] } })
  })

  it("builds only when the app Definition keeps every table and column of the layer Definition (#6090)", () => {
    const subsets = <T>(items: T[]): T[][] => items.reduce<T[][]>((all, item) => [...all, ...all.map(subset => [...subset, item])], [[]])
    const choices = subsets(["admin", "username"]).flatMap(plugins => subsets(["plan"]).map(fields => ({ plugins, fields })))
    const source = ({ plugins, fields }: (typeof choices)[number]) => definition([
      `  plugins: [${plugins.map(plugin => `${plugin}()`).join(", ")}],`,
      `  user: { additionalFields: { ${fields.map(field => `${field}: { type: 'string' }`).join(", ")} } },`,
    ], [`import { ${plugins.join(", ")} } from 'better-auth/plugins'`])
    const columns = (tables: NonNullable<ReturnType<typeof resolveAuthViteConfig>>["tables"] | undefined) =>
      Object.entries(resolveAuthTableSpecs(tables ? tables.schema : undefined)).flatMap(([model, spec]) => [model, ...Object.keys(spec.fields).map(field => `${model}.${field}`)])
    const { rootDir, serverDirs, write } = createLayeredProject(["accounts"])

    for (const layer of choices) {
      rmSync(join(rootDir, "server"), { force: true, recursive: true })
      write("layers/accounts/server/auth.ts", source(layer))
      const layerColumns = columns(resolveAuthViteConfig(undefined, rootDir, { serverDirs })?.tables)
      for (const app of choices) {
        write("server/auth.ts", source(app))
        const keeps = layer.plugins.every(plugin => app.plugins.includes(plugin)) && layer.fields.every(field => app.fields.includes(field))
        if (keeps) expect(columns(resolveAuthViteConfig(undefined, rootDir, { serverDirs })?.tables)).toEqual(expect.arrayContaining(layerColumns))
        else expect(() => resolveAuthViteConfig(undefined, rootDir, { serverDirs })).toThrow(expect.objectContaining({ code: "AUTH_LAYER_DEFINITION_REPLACED" }))
      }
    }
  })

  it("reads the plugins that the app imports through the #layers alias", () => {
    const { rootDir, serverDirs, write } = createLayeredProject(["accounts", "billing"])
    write("layers/accounts/server/plugins.ts", ["import { admin } from 'better-auth/plugins'", "export const accountPlugins = () => [admin()]"])
    write("layers/billing/server/plugins/index.ts", ["import { stripe } from '@better-auth/stripe'", "export const billingPlugins = () => [stripe({})]"])
    write("server/auth.ts", definition(["  plugins: [...accountPlugins(), ...billingPlugins()],"], [
      "import { accountPlugins } from '#layers/accounts/server/plugins'",
      "import { billingPlugins } from '#layers/billing/server/plugins'",
    ]))

    expect(resolveAuthViteConfig(undefined, rootDir, { serverDirs })?.tables).toEqual({ database: "default", schema: { plugins: ["admin", "stripe"] } })
  })

  it("fails when a plugin written in the app adds a field that the generated schema does not have", () => {
    const { rootDir, serverDirs, write } = createLayeredProject(["accounts", "billing"])
    write("layers/billing/server/billing.ts", [
      "import type { BetterAuthPlugin } from 'better-auth'",
      "export const billing = () => ({",
      "  id: 'billing',",
      "  schema: { user: { fields: { customerId: { type: 'string', required: false } } }, invoice: { fields: { total: { type: 'number' } } } },",
      "}) satisfies BetterAuthPlugin",
    ])
    const layer = write("layers/accounts/server/auth.ts", definition(["  plugins: [billing()],"], ["import { billing } from '../../billing/server/billing'"]))

    expect(() => resolveAuthViteConfig(undefined, rootDir, { serverDirs })).toThrow(expect.objectContaining({
      code: "AUTH_PLUGIN_FIELD_NOT_IN_SCHEMA",
      why: expect.stringContaining("The Better Auth plugin \"billing\" in layers/billing/server/billing.ts adds user.customerId to a table"),
    }))

    writeFileSync(layer, [...definition(["  plugins: [billing()],", "  user: { additionalFields: { customerId: { type: 'string', required: false } } },"], ["import { billing } from '../../billing/server/billing'"]), ""].join("\n"))
    expect(resolveAuthViteConfig(undefined, rootDir, { serverDirs })?.tables).toEqual({
      database: "default",
      schema: { additionalFields: { user: { customerId: { type: "string" } } } },
    })
  })
})

describe("Auth client options of Nuxt layers", () => {
  it("loads the auth.client.ts of one layer when the app has none", () => {
    const { rootDir, serverDirs, write } = createLayeredProject(["accounts", "billing"])
    const client = write("layers/billing/app/auth.client.ts", ["export default {}"])

    expect(discoverAuthClient(join(rootDir, "app"), { serverDirs })).toBe(client)
  })

  it("fails when the app file would replace a layer file", () => {
    const { rootDir, serverDirs, write } = createLayeredProject(["billing"])
    const layer = write("layers/billing/app/auth.client.ts", ["export default {}"])
    const app = write("app/auth.client.ts", ["export default {}"])

    expect(() => discoverAuthClient(join(rootDir, "app"), { serverDirs })).toThrow(expect.objectContaining({
      code: "AUTH_LAYER_CLIENT_IGNORED",
      why: `Auth uses the client options of ${app} and would ignore the \`auth.client.ts\` of a Nuxt layer: ${layer}.`,
    }))
  })

  it("fails when two layers have a file", () => {
    const { rootDir, serverDirs, write } = createLayeredProject(["accounts", "billing"])
    const files = [write("layers/accounts/app/auth.client.ts", ["export default {}"]), write("layers/billing/app/auth.client.ts", ["export default {}"])]

    expect(() => discoverAuthClient(join(rootDir, "app"), { serverDirs })).toThrow(expect.objectContaining({
      code: "AUTH_LAYER_CLIENT_IGNORED",
      why: expect.stringContaining(files.join(", ")),
    }))
  })
})
