import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

import { describe, expect, it } from "vitest"
import { resolveConfig } from "vite"

import { applyAuthClientExtensions, extendAuthClient } from "../src/client-extension.ts"
import { readAuthClientSources, resolveAuthViteConfig } from "../src/config.ts"
import { discoverAuthClient, discoverAuthClientExtensions } from "../src/discovery.ts"
import { applyAuthExtensions, extendAuth } from "../src/extension.ts"
import hubAuthNuxt from "../src/nuxt.ts"
import { resolveAuthTableSpecs } from "../src/table-specs.ts"
import { AUTH_VITE_PLUGIN_NAME, type AuthVitePlugin } from "../src/vite.ts"
import { tempDirSync } from "./support/temp-dir.ts"

function createLayeredProject(layerNames: string[]) {
  const rootDir = tempDirSync("vitehub-auth-layers-")
  const write = (path: string, source: string[]) => {
    const file = join(rootDir, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, [...source, ""].join("\n"))
    return file
  }
  const layerAppDirs = layerNames.map(name => join(rootDir, "layers", name, "app"))
  const layerAliases = Object.fromEntries(layerNames.map(name => [`#layers/${name}`, join(rootDir, "layers", name)]))
  return { rootDir, serverDirs: [join(rootDir, "server"), ...layerNames.map(name => join(rootDir, "layers", name, "server"))], layerAppDirs, layerAliases, write }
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
    const { rootDir, serverDirs, layerAliases, write } = createLayeredProject(["accounts", "billing"])
    write("layers/accounts/server/plugins.ts", ["import { admin } from 'better-auth/plugins'", "export const accountPlugins = () => [admin()]"])
    write("layers/billing/server/plugins/index.ts", ["import { stripe } from '@better-auth/stripe'", "export const billingPlugins = () => [stripe({})]"])
    write("server/auth.ts", definition(["  plugins: [...accountPlugins(), ...billingPlugins()],"], [
      "import { accountPlugins } from '#layers/accounts/server/plugins'",
      "import { billingPlugins } from '#layers/billing/server/plugins'",
    ]))

    expect(resolveAuthViteConfig(undefined, rootDir, { serverDirs, layerAliases })?.tables).toEqual({ database: "default", schema: { plugins: ["admin", "stripe"] } })
  })

  it("keeps layer columns through the resolved alias when the server directory is nested", () => {
    const { rootDir, write } = createLayeredProject(["accounts"])
    const serverDirs = [join(rootDir, "server"), join(rootDir, "layers/accounts/backend/server")]
    const layerAliases = { "#layers/identity": join(rootDir, "layers/accounts") }
    const discovery = { serverDirs, layerAliases }
    write("layers/accounts/backend/server/plugins.ts", ["export { admin } from 'better-auth/plugins'"])
    write("layers/accounts/backend/server/auth.ts", definition(["  plugins: [admin()],"], ["import { admin } from './plugins'"]))
    write("server/auth.ts", definition(["  plugins: [admin()],"], ["import { admin } from '#layers/identity/backend/server/plugins'"]))

    expect(resolveAuthViteConfig(undefined, rootDir, discovery)?.tables).toMatchObject({ schema: { plugins: ["admin"] } })
  })

  it("does not validate a custom plugin factory that the Definition does not register", () => {
    const { rootDir, write } = createLayeredProject([])
    write("server/auth.ts", definition(["  plugins: [],"], [
      "const unused = () => ({ id: 'unused', schema: { user: { fields: { missing: { type: 'string' } } } } })",
    ]))

    expect(resolveAuthViteConfig(undefined, rootDir)?.tables).toEqual({ database: "default" })
  })

  it("validates a registered plugin's schema binding and resolves its field spread", () => {
    const { rootDir, write } = createLayeredProject([])
    const bindings = [
      "const fields = { customerId: { type: 'string', required: false } }",
      "const schema = { user: { fields: { ...fields } } }",
      "const billing = () => ({ id: 'billing', schema })",
      "const plugins = [billing()]",
    ]
    write("server/auth.ts", definition(["  plugins,"], bindings))

    const tables = { database: "default", schema: { additionalFields: { user: { customerId: { type: "string" } } } } }
    expect(resolveAuthViteConfig(undefined, rootDir)?.tables).toEqual(tables)

    write("server/auth.ts", definition(["  plugins,", "  user: { additionalFields: { customerId: { type: 'string' } } },"], bindings))
    expect(resolveAuthViteConfig(undefined, rootDir)?.tables).toEqual(tables)
  })

  it("does not turn unresolved spreads or computed keys into empty field names", () => {
    const { rootDir, write } = createLayeredProject([])
    write("server/auth.ts", definition(["  plugins: [billing()],"], [
      "import { fields, key } from 'external-package'",
      "const billing = () => ({ id: 'billing', schema: { user: { fields: { ...fields, [key]: { type: 'string' } } } } })",
    ]))

    expect(() => resolveAuthViteConfig(undefined, rootDir)).toThrow(expect.objectContaining({
      code: "AUTH_PLUGIN_SCHEMA_UNREADABLE",
      why: expect.stringContaining("schema.user.fields"),
    }))
  })

  it("adds the user field of a plugin written in the project to the generated schema", () => {
    const { rootDir, serverDirs, write } = createLayeredProject(["accounts", "billing"])
    write("layers/billing/server/billing.ts", [
      "import type { BetterAuthPlugin } from 'better-auth'",
      "export const billing = () => ({",
      "  id: 'billing',",
      "  schema: { user: { fields: { customerId: { type: 'string', required: false } } }, invoice: { fields: { total: { type: 'number' } } } },",
      "}) satisfies BetterAuthPlugin",
    ])
    const layer = write("layers/accounts/server/auth.ts", definition(["  plugins: [billing()],"], ["import { billing } from '../../billing/server/billing'"]))
    const tables = {
      database: "default",
      manualModels: [{ model: "invoice", fields: ["total"], plugin: "billing", file: "layers/billing/server/billing.ts" }],
      schema: { additionalFields: { user: { customerId: { type: "string" } } } },
    }

    expect(resolveAuthViteConfig(undefined, rootDir, { serverDirs })?.tables).toEqual(tables)

    writeFileSync(layer, [...definition(["  plugins: [billing()],", "  user: { additionalFields: { customerId: { type: 'string', required: false } } },"], ["import { billing } from '../../billing/server/billing'"]), ""].join("\n"))
    expect(resolveAuthViteConfig(undefined, rootDir, { serverDirs })?.tables).toEqual(tables)
  })

  it("adds project plugin fields to optional organization tables when enabled", () => {
    const { rootDir, write } = createLayeredProject([])
    write("server/auth.ts", definition([
      "  plugins: [organization({ teams: { enabled: true }, dynamicAccessControl: { enabled: true } }), metadata()],",
    ], [
      "import { organization } from 'better-auth/plugins'",
      "const metadata = () => ({ id: 'metadata', schema: { team: { fields: { region: { type: 'string', required: false } } }, organizationRole: { fields: { description: { type: 'string', required: false } } } } })",
    ]))

    expect(resolveAuthViteConfig(undefined, rootDir)?.tables).toEqual({
      database: "default",
      schema: {
        plugins: ["organization.dynamicAccessControl", "organization.teams"],
        additionalFields: { organizationRole: { description: { type: "string" } }, team: { region: { type: "string" } } },
      },
    })
  })

  it("reports both plugins when they disagree on a generated field", () => {
    const { rootDir, serverDirs, write } = createLayeredProject(["billing"])
    write("server/auth.ts", definition(["  plugins: [{ id: 'tax', schema: { organization: { fields: { taxId: { type: 'string' } } } } }],"]))
    write("layers/billing/server/auth.extend.ts", extension(["  plugins: [{ id: 'billing', schema: { organization: { fields: { taxId: { type: 'number' } } } } }],"]))
    expect(() => resolveAuthViteConfig(undefined, rootDir, { serverDirs })).toThrow(expect.objectContaining({
      code: "AUTH_FIELD_CONFLICT",
      why: expect.stringMatching(/"tax" in server\/auth\.ts and "billing" in layers\/billing\/server\/auth\.extend\.ts declare organization\.taxId/),
    }))
  })

  it.each([
    ["taxId: { type: 'string' }, tax_id: { type: 'string' }", "tax_id"],
    ["owner: { type: 'string', references: { model: 'user', field: 'absent' } }", "user.absent"],
    ["name: { type: 'number' }", "name"],
    ["slug: { type: 'string', required: true, unique: false }", "unique"],
    ["taxId: getTaxField()", "taxId"],
    ["taxId: { type: 'string', fieldName: 'tax' }", "taxId.fieldName"],
    ["id: { type: 'string' }", "organization.id"],
  ])("rejects invalid organization fields at generation: %s", (fields, detail) => {
    const { rootDir, serverDirs, write } = createLayeredProject([])
    write("server/auth.ts", definition([`  plugins: [{ id: 'tax', schema: { organization: { fields: { ${fields} } } } }],`]))
    expect(() => resolveAuthViteConfig(undefined, rootDir, { serverDirs })).toThrow(expect.objectContaining({
      code: "AUTH_PLUGIN_SCHEMA_UNREADABLE",
      why: expect.stringContaining(`"tax" in server/auth.ts`),
      message: expect.stringContaining(detail),
    }))
  })

  it.each([
    ["schema: sharedSchema", "`schema` must be an inline object literal"],
    ["schema: { user: { fields: sharedFields } }", "`schema.user.fields` must be an inline object literal"],
    ["schema: { user: { fields: { customerId: sharedField } } }", "schema.user.fields.customerId must be an inline object"],
  ])("fails when the build cannot read %s of a plugin", (schema, detail) => {
    const { rootDir, serverDirs, write } = createLayeredProject([])
    write("server/auth.ts", definition([`  plugins: [{ id: 'billing', ${schema} }],`]))

    expect(() => resolveAuthViteConfig(undefined, rootDir, { serverDirs })).toThrow(expect.objectContaining({
      code: "AUTH_PLUGIN_SCHEMA_UNREADABLE",
      why: expect.stringMatching(new RegExp(`"billing" in server/auth\\.ts.*${detail.replaceAll(".", "\\.")}`)),
    }))

    write("server/auth.ts", ["import { defineAuth } from '@vite-hub/auth'", `export default defineAuth({ database: 'memory', plugins: [{ id: 'billing', ${schema} }] })`])
    expect(resolveAuthViteConfig(undefined, rootDir, { serverDirs })?.tables).toBe(false)
  })
})

const billingPlugin = [
  "export const billing = () => ({",
  "  id: 'billing',",
  "  schema: { user: { fields: { polarCustomerId: { type: 'string', required: false } } } },",
  "})",
]

const extension = (options: string[], imports: string[] = []) => ["import { extendAuth } from '@vite-hub/auth'", ...imports, "export default extendAuth({", ...options, "})"]

describe("parts of the Auth Definition", () => {
  it("keeps UUID generation when a layer adds a plugin field", () => {
    const { rootDir, serverDirs, write } = createLayeredProject(["payments"])
    write("server/auth.ts", definition(["  advanced: { database: { generateId: 'uuid' } },"]))
    write("layers/payments/server/auth.extend.ts", extension([
      "  plugins: [{ id: 'billing', schema: { user: { fields: { customerId: { type: 'string' } } } } }],",
    ]))
    const tables = resolveAuthViteConfig(undefined, rootDir, { serverDirs })?.tables
    expect(tables).toEqual({
      database: "default",
      schema: { generateId: "uuid", additionalFields: { user: { customerId: { type: "string", required: true } } } },
    })
  })

  it("does not scan unregistered plugin objects or known factory calls", () => {
    const { rootDir, serverDirs, write } = createLayeredProject(["payments"])
    write("server/auth.ts", definition(["  plugins: [admin()],"], ["import { admin } from 'better-auth/plugins'"]))
    write("layers/payments/server/auth.extend.ts", extension(["  plugins: [],"], [
      "import { admin } from 'better-auth/plugins'",
      "const unusedAdmin = admin()",
      "const unusedPlugin = { id: 'unused', schema: { user: { fields: { ignored: { type: 'string' } } } } }",
    ]))
    expect(resolveAuthViteConfig(undefined, rootDir, { serverDirs })?.tables).toEqual({ database: "default", schema: { plugins: ["admin"] } })
  })

  it("rejects a registered local factory whose control flow hides its schema", () => {
    const { rootDir, serverDirs, write } = createLayeredProject(["payments"])
    write("server/auth.ts", definition([]))
    write("layers/payments/server/auth.extend.ts", extension(["  plugins: [billing(key)],"], ["import { billing } from './billing'"]))
    write("layers/payments/server/billing.ts", [
      "export function billing(key) {",
      "  if (!key) throw new Error('Missing configuration')",
      "  return { id: 'billing', schema: { user: { fields: { customerId: { type: 'string' } } } } }",
      "}",
    ])
    expect(() => resolveAuthViteConfig(undefined, rootDir, { serverDirs })).toThrow(expect.objectContaining({ code: "AUTH_PLUGIN_SCHEMA_UNREADABLE", why: expect.stringContaining("billing.ts") }))
  })

  it.each(["returned", "input"])("compares %s on registered plugin fields before projecting SQL", (attribute) => {
    const { rootDir, serverDirs, write } = createLayeredProject(["payments"])
    write("server/auth.ts", definition([`  plugins: [{ id: 'first', schema: { user: { fields: { plan: { type: 'string', ${attribute}: false } } } } }],`]))
    write("layers/payments/server/auth.extend.ts", extension(["  plugins: [{ id: 'second', schema: { user: { fields: { plan: { type: 'string' } } } } }],"]))
    expect(() => resolveAuthViteConfig(undefined, rootDir, { serverDirs })).toThrow(expect.objectContaining({ code: "AUTH_FIELD_CONFLICT", why: expect.stringContaining(attribute) }))
  })

  it("rejects a plugin constraint that would be discarded on an existing core column", () => {
    const { rootDir, write } = createLayeredProject([])
    write("server/auth.ts", definition([]))
    write("server/auth.extend.ts", extension(["  plugins: [{ id: 'profile', schema: { user: { fields: { image: { type: 'string', unique: true } } } } }],"]))
    expect(() => resolveAuthViteConfig(undefined, rootDir)).toThrow(expect.objectContaining({ code: "AUTH_PLUGIN_SCHEMA_UNREADABLE", why: expect.stringContaining("user.image") }))
  })

  it("compares plugin fields with additionalFields at runtime for other adapters", () => {
    const part = extendAuth({ plugins: [{ id: "profile", schema: { user: { fields: { plan: { type: "string", required: false, returned: false } } } } }] })
    const options = { database: "memory", user: { additionalFields: { plan: { type: "string" } } } } as const
    expect(() => applyAuthExtensions({ options }, "server/auth.ts", [{ file: "server/auth.extend.ts", extension: part }])).toThrow(expect.objectContaining({ code: "AUTH_FIELD_CONFLICT", why: expect.stringContaining("returned") }))
  })

  it("compares omitted plugin required with explicit required at build time and runtime", () => {
    const { rootDir, write } = createLayeredProject([])
    const plugin = { id: "profile", schema: { user: { fields: { plan: { type: "string" } } } } } as const
    const part = extendAuth({ plugins: [plugin] })
    const parts = [{ file: "server/auth.extend.ts", extension: part }]
    write("server/auth.extend.ts", extension([`  plugins: [${JSON.stringify(plugin)}],`]))
    for (const required of [true, false]) {
      write("server/auth.ts", definition([`  user: { additionalFields: { plan: { type: 'string', required: ${required} } } },`]))
      const options = { database: "memory", user: { additionalFields: { plan: { type: "string", required } } } } as const
      const generate = () => resolveAuthViteConfig(undefined, rootDir)
      const merge = () => applyAuthExtensions({ options }, "server/auth.ts", parts)
      if (required) {
        expect(generate).not.toThrow()
        expect(merge).not.toThrow()
      }
      else {
        const conflict = expect.objectContaining({ code: "AUTH_FIELD_CONFLICT", why: expect.stringContaining("required") })
        expect(generate).toThrow(conflict)
        expect(merge).toThrow(conflict)
      }
    }
  })

  it("adds the plugins and user fields of each part to the Definition of a layer, the app first", () => {
    const { rootDir, serverDirs, write } = createLayeredProject(["accounts", "payments"])
    const accounts = write("layers/accounts/server/auth.ts", definition(["  plugins: [admin()],"], ["import { admin } from 'better-auth/plugins'"]))
    write("layers/payments/server/billing.ts", billingPlugin)
    const payments = write("layers/payments/server/auth.extend.ts", extension(["  plugins: [billing(), username()],"], ["import { username } from 'better-auth/plugins'", "import { billing } from './billing'"]))
    const app = write("server/auth.extend.ts", extension(["  user: { additionalFields: { plan: { type: 'string', required: true } } },"]))

    const config = resolveAuthViteConfig(undefined, rootDir, { serverDirs })
    expect(config?.tables).toEqual({
      database: "default",
      schema: { plugins: ["admin", "username"], additionalFields: { user: { plan: { type: "string", required: true }, polarCustomerId: { type: "string" } } } },
    })
    expect(Object.keys(resolveAuthTableSpecs(config!.tables ? config!.tables.schema : undefined).user!.fields)).toEqual(expect.arrayContaining(["role", "username", "plan", "polarCustomerId"]))
    expect(config?.sources).toEqual([
      { file: accounts, name: "layers/accounts/server/auth.ts", plugins: ["admin()"], fields: [] },
      { file: app, name: "server/auth.extend.ts", plugins: [], fields: ["user.plan"] },
      { file: payments, name: "layers/payments/server/auth.extend.ts", plugins: ["billing()", "username()"], fields: ["user.polarCustomerId"] },
    ])
  })

  it("fails when a part has no Auth Definition to add to", () => {
    const { rootDir, serverDirs, write } = createLayeredProject(["payments"])
    write("layers/payments/server/auth.extend.ts", extension(["  plugins: [],"]))

    expect(() => resolveAuthViteConfig(undefined, rootDir, { serverDirs })).toThrow(expect.objectContaining({
      code: "AUTH_EXTENSION_WITHOUT_DEFINITION",
      why: expect.stringContaining("layers/payments/server/auth.extend.ts adds to the Auth Definition"),
    }))
  })

  it("fails when two sources add the same plugin", () => {
    const { rootDir, serverDirs, write } = createLayeredProject(["accounts", "payments"])
    write("server/auth.ts", definition(["  plugins: [admin()],"], ["import { admin } from 'better-auth/plugins'"]))
    const layer = write("layers/accounts/server/auth.extend.ts", extension(["  plugins: [admin()],"], ["import { admin } from 'better-auth/plugins'"]))

    expect(() => resolveAuthViteConfig(undefined, rootDir, { serverDirs })).toThrow(expect.objectContaining({
      code: "AUTH_DUPLICATE_PLUGIN",
      why: "Two Auth sources add the Better Auth plugin \"admin\": server/auth.ts and layers/accounts/server/auth.extend.ts. Auth does not pick one.",
    }))

    writeFileSync(layer, [...extension(["  plugins: [{ id: 'billing', schema: {} }],"]), ""].join("\n"))
    write("layers/payments/server/auth.extend.ts", extension(["  plugins: [{ id: 'billing', schema: {} }],"]))
    expect(() => resolveAuthViteConfig(undefined, rootDir, { serverDirs })).toThrow(expect.objectContaining({
      code: "AUTH_DUPLICATE_PLUGIN",
      why: expect.stringContaining("\"billing\": layers/accounts/server/auth.extend.ts and layers/payments/server/auth.extend.ts"),
    }))
  })

  it("fails when two sources declare one field with different attributes, and takes the same declaration twice", () => {
    const { rootDir, serverDirs, write } = createLayeredProject(["payments"])
    write("server/auth.ts", definition(["  user: { additionalFields: { plan: { type: 'string', required: true } } },"]))
    const layer = write("layers/payments/server/auth.extend.ts", extension(["  user: { additionalFields: { plan: { type: 'number', required: true, unique: true } } },"]))

    expect(() => resolveAuthViteConfig(undefined, rootDir, { serverDirs })).toThrow(expect.objectContaining({
      code: "AUTH_FIELD_CONFLICT",
      why: "server/auth.ts and layers/payments/server/auth.extend.ts declare user.plan with a different `type`, `unique`. Auth does not pick one.",
    }))

    writeFileSync(layer, [...extension(["  user: { additionalFields: { plan: { type: 'string', required: true } } },"]), ""].join("\n"))
    expect(resolveAuthViteConfig(undefined, rootDir, { serverDirs })?.tables).toEqual({ database: "default", schema: { additionalFields: { user: { plan: { type: "string", required: true } } } } })
  })

  it.each([
    ["  trustedOrigins: ['https://example.com'],", "sets `trustedOrigins`"],
    ["  user: { modelName: 'people' },", "sets `user.modelName`"],
    ["  ...shared,", "sets `...`"],
  ])("fails when a part has %s", (option, why) => {
    const { rootDir, serverDirs, write } = createLayeredProject(["payments"])
    write("server/auth.ts", definition([]))
    write("layers/payments/server/auth.extend.ts", extension([option]))

    expect(() => resolveAuthViteConfig(undefined, rootDir, { serverDirs })).toThrow(expect.objectContaining({
      code: "AUTH_EXTENSION_OPTION_INVALID",
      why: expect.stringContaining(`layers/payments/server/auth.extend.ts ${why}`),
    }))
  })

  it("fails when a part is not an inline extendAuth() call", () => {
    const { rootDir, serverDirs, write } = createLayeredProject(["payments"])
    write("server/auth.ts", definition([]))
    write("layers/payments/server/auth.extend.ts", ["const part = { plugins: [] }", "export default part"])

    expect(() => resolveAuthViteConfig(undefined, rootDir, { serverDirs })).toThrow(expect.objectContaining({
      code: "AUTH_EXTENSION_OPTION_INVALID",
      why: expect.stringContaining("must have `export default extendAuth({ ... })`"),
    }))
  })

  it("merges at runtime in source order, on each resolution of a Definition callback", () => {
    const plugin = (id: string) => ({ id })
    const parts = [
      { file: "server/auth.extend.ts", extension: extendAuth({ plugins: [plugin("app")], user: { additionalFields: { plan: { type: "string" } } } }) },
      { file: "layers/payments/server/auth.extend.ts", extension: extendAuth({ plugins: [plugin("payments-a"), plugin("payments-b")] }) },
    ]
    const options = { appName: "Example", plugins: [plugin("definition")], user: { modelName: "people", additionalFields: { locale: { type: "string" as const } } } }
    const expected = {
      appName: "Example",
      plugins: [plugin("definition"), plugin("app"), plugin("payments-a"), plugin("payments-b")],
      user: { modelName: "people", additionalFields: { locale: { type: "string" }, plan: { type: "string" } } },
    }

    expect(applyAuthExtensions({ options }, "server/auth.ts", parts).options).toEqual(expected)
    const resolved = applyAuthExtensions({ options: () => options }, "server/auth.ts", parts).options
    expect(typeof resolved === "function" && resolved({ env: {} } as never)).toEqual(expected)
    expect(applyAuthExtensions({ cacheByInput: true, options: () => options }, "server/auth.ts", parts).cacheByInput).toBe(true)
    expect(applyAuthExtensions({ options: () => options }, "server/auth.ts", parts).cacheByInput).toBeUndefined()
  })

  it("fails at runtime for a plugin id or a field that the build could not compare", () => {
    const polar = { file: "layers/payments/server/auth.extend.ts", extension: extendAuth({ plugins: [{ id: "polar" }], user: { additionalFields: { plan: { type: "number" } } } }) }

    expect(() => applyAuthExtensions({ options: { plugins: [{ id: "polar" }] } }, "server/auth.ts", [polar])).toThrow(expect.objectContaining({
      code: "AUTH_DUPLICATE_PLUGIN",
      why: expect.stringContaining("\"polar\": server/auth.ts and layers/payments/server/auth.extend.ts"),
    }))
    expect(() => applyAuthExtensions({ options: { user: { additionalFields: { plan: { type: "string" } } } } }, "server/auth.ts", [polar])).toThrow(expect.objectContaining({ code: "AUTH_FIELD_CONFLICT" }))
  })

  it("refuses an option that a part cannot set when the type check did not run", () => {
    const options: object = { trustedOrigins: ["https://example.com"] }
    expect(() => extendAuth(options)).toThrow(expect.objectContaining({ code: "AUTH_EXTENSION_OPTION_INVALID" }))
    expect(() => extendAuthClient(options)).toThrow(expect.objectContaining({ code: "AUTH_EXTENSION_OPTION_INVALID" }))
  })
})

describe("parts of the Auth client options", () => {
  it("finds the part of the app first, then the parts of layers", () => {
    const { rootDir, layerAppDirs, write } = createLayeredProject(["accounts", "payments"])
    const client = write("layers/accounts/app/auth.client.ts", ["export default defineAuthClient({ plugins: [adminClient()] })"])
    const payments = write("layers/payments/app/auth.client.extend.ts", ["export default extendAuthClient({ plugins: [polarClient({ debug: true })] })"])
    const app = write("app/auth.client.extend.ts", ["export default extendAuthClient({ plugins: [] })"])

    const extensions = discoverAuthClientExtensions(join(rootDir, "app"), { layerAppDirs })
    expect(extensions).toEqual([app, payments])
    expect(discoverAuthClient(join(rootDir, "app"), { layerAppDirs })).toBe(client)
    expect(readAuthClientSources(client, extensions, rootDir)).toEqual([
      { file: client, name: "layers/accounts/app/auth.client.ts", plugins: ["adminClient()"], fields: [] },
      { file: app, name: "app/auth.client.extend.ts", plugins: [], fields: [] },
      { file: payments, name: "layers/payments/app/auth.client.extend.ts", plugins: ["polarClient()"], fields: [] },
    ])
  })

  it.each([
    [["export default extendAuthClient({ plugins: [], baseURL: 'https://example.com' })"], "sets `baseURL`"],
    [["export default { plugins: [] }"], "must have `export default"],
  ])("fails when a part is %j", (source, why) => {
    const { rootDir, write } = createLayeredProject([])
    const file = write("app/auth.client.extend.ts", source)

    expect(() => readAuthClientSources(undefined, [file], rootDir)).toThrow(expect.objectContaining({
      code: "AUTH_EXTENSION_OPTION_INVALID",
      why: expect.stringContaining(`app/auth.client.extend.ts ${why}`),
    }))
  })

  it("adds the client plugins of each part after the plugins of auth.client.ts, and fails for one id in two files", () => {
    const plugin = (id: string) => ({ id })
    const parts = [
      { file: "app/auth.client.extend.ts", extension: extendAuthClient({ plugins: [plugin("app")] }) },
      { file: "layers/payments/app/auth.client.extend.ts", extension: extendAuthClient({ plugins: [plugin("polar")] }) },
    ]

    expect(applyAuthClientExtensions({ basePath: "/auth", plugins: [plugin("admin")] }, parts)).toEqual({ basePath: "/auth", plugins: [plugin("admin"), plugin("app"), plugin("polar")] })
    expect(applyAuthClientExtensions(undefined, parts)).toEqual({ plugins: [plugin("app"), plugin("polar")] })
    expect(applyAuthClientExtensions({ basePath: "/auth" }, undefined)).toEqual({ basePath: "/auth" })
    expect(() => applyAuthClientExtensions({ plugins: [plugin("polar")] }, parts)).toThrow(expect.objectContaining({
      code: "AUTH_DUPLICATE_PLUGIN",
      why: expect.stringContaining("\"polar\": auth.client.ts and layers/payments/app/auth.client.extend.ts"),
    }))
  })
})

describe("Auth client options of Nuxt layers", () => {
  it("passes Nuxt's resolved alias and app directories to Vite and Database discovery", async () => {
    const { rootDir, write } = createLayeredProject([])
    const srcDir = join(rootDir, "frontend")
    const serverDir = join(rootDir, "server")
    const layerRoot = join(rootDir, "layers/accounts")
    const layerServerDir = join(layerRoot, "backend/server")
    const layerAppDir = join(layerRoot, "ui")
    const withAdmin = definition(["  plugins: [admin()],"], ["import { admin } from '#layers/identity/backend/server/plugins'"])
    write("layers/accounts/backend/server/plugins.ts", ["export { admin } from 'better-auth/plugins'"])
    write("layers/accounts/backend/server/billing.ts", billingPlugin)
    const layerExtension = write("layers/accounts/backend/server/auth.extend.ts", extension([
      "  plugins: [billing()],",
    ], ["import { billing } from '#layers/identity/backend/server/billing'"]))
    write("layers/accounts/backend/server/auth.ts", withAdmin)
    write("server/auth.ts", withAdmin)
    const layerClient = write("layers/accounts/ui/auth.client.ts", ["export default {}"])
    write("layers/accounts/ui/auth.client.extend.ts", ["export default extendAuthClient({ plugins: [] })"])
    write("frontend/auth.client.extend.ts", ["export default extendAuthClient({ plugins: [] })"])
    const nuxt = {
      options: {
        rootDir,
        srcDir,
        serverDir,
        alias: { "#layers/identity": layerRoot },
        _layers: [
          { config: { rootDir, srcDir, serverDir } },
          { config: { rootDir: layerRoot, srcDir: layerAppDir, serverDir: layerServerDir } },
        ],
        vite: { plugins: [] as AuthVitePlugin[] },
      },
    }
    hubAuthNuxt({ env: false }, nuxt)
    const plugin = nuxt.options.vite.plugins.find(plugin => plugin.name === AUTH_VITE_PLUGIN_NAME)!
    write("server/auth.ts", definition([]))
    await expect(plugin.vitehub.databases({
      root: rootDir, rootDir, projectRoot: rootDir, serverDirs: [serverDir, layerServerDir],
    })).rejects.toMatchObject({ code: "AUTH_LAYER_DEFINITION_REPLACED", why: expect.stringContaining("user.role") })

    write("server/auth.ts", withAdmin)
    const resolved = await resolveConfig({ ...nuxt.options.vite, configFile: false, root: rootDir }, "build")
    const schemaModule = join(rootDir, ".vitehub/auth/schema.ts")
    expect(resolved.resolve.alias).toContainEqual({ find: "vite-hub/auth/schema", replacement: join(rootDir, ".vitehub/auth/public-schema.ts") })
    await expect(plugin.vitehub.databases({ root: rootDir, rootDir, projectRoot: rootDir, serverDirs: [serverDir, layerServerDir] })).resolves.toMatchObject([
      { definition: { module: schemaModule, export: "authSqliteSchema" } },
    ])
    expect(readFileSync(schemaModule, "utf8")).toContain('"polarCustomerId":{"type":"string"}')
    expect(plugin.api.getConfig()).toMatchObject({
      sources: [{ file: join(rootDir, "server/auth.ts") }, { file: layerExtension }],
      tables: { schema: { additionalFields: { user: { polarCustomerId: { type: "string" } } } } },
    })
    const types = readFileSync(join(rootDir, ".vitehub/types/auth.d.ts"), "utf8")
    expect(types).toContain("ExtendedAuthDefinition<")
    expect(types).toContain('schema: typeof import("../auth/public-schema.js")')
    expect(types).toContain("frontend/auth.client.extend.js")
    expect(types).toContain("layers/accounts/ui/auth.client.extend.js")
    const appClient = write("frontend/auth.client.ts", ["export default {}"])
    await expect(resolveConfig({ ...nuxt.options.vite, configFile: false, root: rootDir }, "build")).rejects.toMatchObject({
      code: "AUTH_LAYER_CLIENT_IGNORED",
      why: expect.stringContaining(`${appClient} and would ignore the \`auth.client.ts\` of a Nuxt layer: ${layerClient}`),
    })
  })

  it("loads the auth.client.ts of one layer when the app has none", () => {
    const { rootDir, layerAppDirs, write } = createLayeredProject(["accounts", "billing"])
    const client = write("layers/billing/app/auth.client.ts", ["export default {}"])

    expect(discoverAuthClient(join(rootDir, "app"), { layerAppDirs })).toBe(client)
  })

  it("fails when the app file would replace a layer file", () => {
    const { rootDir, layerAppDirs, write } = createLayeredProject(["billing"])
    const layer = write("layers/billing/app/auth.client.ts", ["export default {}"])
    const app = write("app/auth.client.ts", ["export default {}"])

    expect(() => discoverAuthClient(join(rootDir, "app"), { layerAppDirs })).toThrow(expect.objectContaining({
      code: "AUTH_LAYER_CLIENT_IGNORED",
      why: `Auth uses the client options of ${app} and would ignore the \`auth.client.ts\` of a Nuxt layer: ${layer}.`,
    }))
  })

  it("finds client conflicts using the layer app directory, not its server directory", () => {
    const { rootDir, write } = createLayeredProject([])
    const layer = write("layers/accounts/frontend/auth.client.ts", ["export default {}"])
    const app = write("app/auth.client.ts", ["export default {}"])
    const discovery = {
      serverDirs: [join(rootDir, "server"), join(rootDir, "layers/accounts/backend/server")],
      layerAppDirs: [join(rootDir, "layers/accounts/frontend")],
    }

    expect(() => discoverAuthClient(join(rootDir, "app"), discovery)).toThrow(expect.objectContaining({
      code: "AUTH_LAYER_CLIENT_IGNORED",
      why: expect.stringContaining(`${app} and would ignore the \`auth.client.ts\` of a Nuxt layer: ${layer}`),
    }))
  })

  it("fails when two layers have a file", () => {
    const { rootDir, layerAppDirs, write } = createLayeredProject(["accounts", "billing"])
    const files = [write("layers/accounts/app/auth.client.ts", ["export default {}"]), write("layers/billing/app/auth.client.ts", ["export default {}"])]

    expect(() => discoverAuthClient(join(rootDir, "app"), { layerAppDirs })).toThrow(expect.objectContaining({
      code: "AUTH_LAYER_CLIENT_IGNORED",
      why: expect.stringContaining(files.join(", ")),
    }))
  })
})
