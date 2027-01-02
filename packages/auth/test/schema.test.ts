import { apiKey } from "@better-auth/api-key"
import { oauthProvider } from "@better-auth/oauth-provider"
import { passkey } from "@better-auth/passkey"
import { stripe } from "@better-auth/stripe"
import { getAuthTables } from "better-auth/db"
import { getTableName } from "drizzle-orm"
import type { SQL } from "drizzle-orm"
import { admin, anonymous, jwt, lastLoginMethod, organization, phoneNumber, twoFactor, username } from "better-auth/plugins"
import Stripe from "stripe"
import { PgDialect, getTableConfig as getPostgresTableConfig } from "drizzle-orm/pg-core"
import { postgresJsCodecs } from "drizzle-orm/postgres-js"
import postgresJs from "postgres"
import { getTableConfig as getSqliteTableConfig } from "drizzle-orm/sqlite-core"
import { describe, expect, it } from "vitest"

import { authPluginSchemas, authPostgresSchema, authSqliteSchema, authTableSpecs, createAuthPostgresSchema, createAuthSqliteSchema, resolveAuthTableSpecs } from "../src/schema.ts"
import { authTableNames } from "../src/table-names.ts"
import { authSqlName } from "../src/table-specs.ts"
import { assertAuthDatabaseNames } from "../src/database-schema-options.ts"

import type { BetterAuthOptions } from "better-auth"
import type { AuthSchemaPlugin, AuthTableField, AuthTableSpec } from "../src/schema.ts"

const shippedPlugins = () => [jwt(), oauthProvider({ consentPage: "/sign-in", loginPage: "/sign-in" }), organization(), passkey()]

function betterAuthTables(options: BetterAuthOptions = { plugins: shippedPlugins(), rateLimit: { storage: "database" } }): Record<string, AuthTableSpec> {
  const tables = getAuthTables(options)
  return Object.fromEntries(Object.entries(tables).map(([model, table]) => {
    const fields = Object.fromEntries(Object.entries(table.fields).map(([key, field]) => {
      const spec: AuthTableField = { type: field.type as AuthTableField["type"] }
      if (field.required) spec.required = true
      if (field.unique) spec.unique = true
      if (field.index) spec.index = true
      const value: unknown = field.defaultValue
      if (value !== undefined) spec.defaultValue = typeof value === "function" ? "now" : value as AuthTableField["defaultValue"]
      if (field.onUpdate) spec.onUpdate = true
      if (field.bigint) spec.bigint = true
      if (field.references) spec.references = { model: field.references.model as never, field: field.references.field, onDelete: (field.references.onDelete ?? "cascade") as "cascade" }
      return [key, spec]
    }))
    const unique = table.indexes?.filter(index => index.unique).map(index => index.fields)
    return [model, { fields, ...(unique?.length ? { unique } : {}) }]
  }))
}

function normalized(specs: Readonly<Record<string, AuthTableSpec>>) {
  return JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(specs).map(([model, spec]) => [model, {
    ...spec,
    fields: Object.fromEntries(Object.entries(spec.fields).map(([key, field]) => [key, { ...field, ...(field.references ? { references: { ...field.references, onDelete: field.references.onDelete ?? "cascade" } } : {}) }])),
  }]))))
}

describe("Auth tables", () => {
  it("accepts the shipped plugins and rejects renamed tables and columns", () => {
    expect(() => assertAuthDatabaseNames({ plugins: [...shippedPlugins(), twoFactor(), apiKey()] })).not.toThrow()
    expect(() => assertAuthDatabaseNames({ plugins: [apiKey({ schema: { apikey: { modelName: "api_keys" } } })] })).toThrow(/apikey.modelName/)
    expect(() => assertAuthDatabaseNames({ user: { fields: { email: "email_address" } } })).toThrow(/user.email cannot map/)
  })

  it("match Better Auth's tables for jwt(), oauthProvider(), organization(), and passkey()", () => {
    const expected = betterAuthTables()
    const expectedPasskey = expected.passkey!
    expectedPasskey.fields = { ...expectedPasskey.fields, counter: { ...expectedPasskey.fields.counter!, bigint: true } }
    expected.user!.fields = { ...expected.user!.fields, createdAt: { ...expected.user!.fields.createdAt!, index: true } }
    expected.session!.fields = { ...expected.session!.fields, expiresAt: { ...expected.session!.fields.expiresAt!, index: true } }
    expected.verification!.fields = { ...expected.verification!.fields, expiresAt: { ...expected.verification!.fields.expiresAt!, index: true } }
    expected.oauthClient!.fields = { ...expected.oauthClient!.fields, createdAt: { ...expected.oauthClient!.fields.createdAt!, index: true } }
    expected.oauthClient!.fields = {
      ...expected.oauthClient!.fields,
      idTokenSignedResponseAlg: { type: "string" },
      sectorIdentifier: { type: "string" },
      expiresAt: { type: "date" },
      frontchannelLogoutUri: { type: "string" },
      frontchannelLogoutSessionRequired: { type: "boolean" },
      requirePushedAuthorizationRequests: { type: "boolean", defaultValue: false },
    }
    expected.oauthResource!.fields = {
      ...expected.oauthResource!.fields,
      accessTokenFormat: { type: "string" },
    }
    expected.oauthRefreshToken!.fields = {
      ...expected.oauthRefreshToken!.fields,
      grantId: { type: "string" },
      acr: { type: "string" },
      amr: { type: "string[]" },
    }
    expected.oauthAccessToken!.fields = {
      ...expected.oauthAccessToken!.fields,
      grantId: { type: "string", index: true },
      act: { type: "json" },
      accessTokenClaims: { type: "json" },
    }
    expected.oauthConsent!.indexes = [{ name: "oauthConsent_userId_clientId_idx", columns: ["userId", "clientId"] }]
    expected.member!.unique = [["userId", "organizationId"]]
    expected.passkey!.unique = [["credentialID"]]
    expected.invitation!.fields = { ...expected.invitation!.fields, inviterId: { ...expected.invitation!.fields.inviterId!, index: true } }
    expected.session!.indexes = [
      { name: "session_active_organization_idx", columns: ["activeOrganizationId"], where: "active_organization_id IS NOT NULL" },
    ]
    expected.account!.unique = [["providerId", "accountId"]]
    expected.invitation!.indexes = [
      { name: "invitation_email_status_idx", columns: ["email", "status"] },
      { name: "invitation_lower_email_status_expires_idx", columns: [{ expression: "lower(email)" }, "status", "expiresAt"] },
      { name: "invitation_org_status_expires_idx", columns: ["organizationId", "status", "expiresAt"] },
    ]
    expect(normalized(authTableSpecs)).toEqual(normalized(expected))
  })

  it("includes composite, partial, and expression lookup indexes on session and invitation in both dialects", () => {
    const sqliteNames = (table: typeof authSqliteSchema[keyof typeof authSqliteSchema]) =>
      getSqliteTableConfig(table).indexes.map(index => index.config.name)
    const postgresNames = (table: typeof authPostgresSchema[keyof typeof authPostgresSchema]) =>
      getPostgresTableConfig(table).indexes.map(index => index.config.name)

    expect(sqliteNames(authSqliteSchema.session)).toContain("session_active_organization_idx")
    expect(postgresNames(authPostgresSchema.session)).toContain("session_active_organization_idx")
    expect(sqliteNames(authSqliteSchema.invitation)).toEqual(expect.arrayContaining([
      "invitation_lower_email_status_expires_idx",
      "invitation_org_status_expires_idx",
    ]))
    expect(postgresNames(authPostgresSchema.invitation)).toEqual(expect.arrayContaining([
      "invitation_lower_email_status_expires_idx",
      "invitation_org_status_expires_idx",
    ]))
  })

  it("names SQLite and Postgres columns as the Better Auth CLI does", () => {
    for (const [model, spec] of Object.entries(authTableSpecs)) {
      const sqlite = getSqliteTableConfig(authSqliteSchema[model as keyof typeof authSqliteSchema])
      const postgres = getPostgresTableConfig(authPostgresSchema[model as keyof typeof authPostgresSchema])
      const keys = ["id", ...Object.keys(spec.fields)]
      for (const config of [sqlite, postgres]) {
        expect(config.columns.map(column => column.name)).toEqual(keys.map(key => key.replace(/([a-z\d])([A-Z])/g, "$1_$2").toLowerCase()))
        expect(config.columns.filter(column => column.notNull && !column.primary).length).toBe(Object.values(spec.fields).filter(field => field.required).length)
        expect(config.foreignKeys.length).toBe(Object.values(spec.fields).filter(field => field.references).length)
      }
    }
    expect(getSqliteTableConfig(authSqliteSchema.oauthClient).name).toBe("oauth_client")
    expect(getSqliteTableConfig(authSqliteSchema.oauthClientResource).indexes.map(index => [index.config.name, index.config.unique])).toEqual([
      ["oauthClientResource_clientId_resourceId_uidx", true],
      ["oauthClientResource_resourceId_idx", false],
    ])
  })

  it("stores the full unsigned 32-bit passkey counter range as JavaScript numbers", () => {
    const postgres = authPostgresSchema.passkey.counter!
    const sqlite = authSqliteSchema.passkey.counter!
    const dialect = new PgDialect({ codecs: postgresJsCodecs(postgresJs()) })
    expect(postgres.getSQLType()).toBe("bigint")
    expect(postgres.dataType).toBe("number int53")
    expect(sqlite.getSQLType()).toBe("integer")
    for (const counter of [0, 2 ** 31 - 1, 2 ** 31, 2 ** 32 - 1]) {
      expect(postgres.mapToDriverValue(counter)).toBe(counter)
      expect(dialect.codecs.apply(postgres, "normalize", String(counter))).toBe(counter)
      expect(sqlite.mapFromDriverValue(counter)).toBe(counter)
    }
  })

  it("makes each Postgres ID and each reference to one `uuid` for `generateId: \"uuid\"`, as Better Auth's schema generator does", () => {
    const options = { generateId: "uuid", plugins: ["admin", "apiKey", "stripe", "twoFactor"] } as const
    const specs = resolveAuthTableSpecs(options)
    const postgres = createAuthPostgresSchema(options)
    const sqlite = createAuthSqliteSchema(options)
    for (const [model, spec] of Object.entries(specs)) {
      const columns = Object.fromEntries(getPostgresTableConfig(postgres[model as keyof typeof postgres]).columns.map(column => [column.name, column]))
      expect(columns.id).toMatchObject({ primary: true, hasDefault: true })
      expect(new PgDialect().sqlToQuery(columns.id!.default as SQL).sql, model).toBe("gen_random_uuid()")
      const expected = Object.fromEntries([["id", "uuid"], ...Object.entries(spec.fields).filter(([, field]) => field.type === "string").map(([key, field]) => [authSqlName(key), field.references?.field === "id" ? "uuid" : "text"])])
      expect(Object.fromEntries(Object.keys(expected).map(name => [name, columns[name]!.getSQLType()])), model).toEqual(expected)
      expect(getSqliteTableConfig(sqlite[model as keyof typeof sqlite]).columns.filter(column => column.name === "id" || column.name.endsWith("_id")).map(column => column.getSQLType()), model).not.toContain("uuid")
    }
    expect(postgres.session.userId.getSQLType()).toBe("uuid")
    expect(postgres.twoFactor.userId.getSQLType()).toBe("uuid")
    expect(postgres.oauthAccessToken.refreshId.getSQLType()).toBe("uuid")
    expect(postgres.oauthAccessToken.clientId.getSQLType()).toBe("text")
    expect(authPostgresSchema.user.id.getSQLType()).toBe("text")
  })

  it("stores monthly API-key durations as JavaScript numbers in both dialects", () => {
    const postgres = createAuthPostgresSchema({ plugins: ["apiKey"] }).apikey
    const sqlite = createAuthSqliteSchema({ plugins: ["apiKey"] }).apikey
    const dialect = new PgDialect({ codecs: postgresJsCodecs(postgresJs()) })
    const duration = 30 * 24 * 60 * 60 * 1000
    for (const key of ["refillInterval", "rateLimitTimeWindow"] as const) {
      const column = postgres[key]
      expect(column.getSQLType()).toBe("bigint")
      expect(column.dataType).toBe("number int53")
      expect(column.mapToDriverValue(duration)).toBe(duration)
      expect(dialect.codecs.apply(column, "normalize", String(duration))).toBe(duration)
      expect(sqlite[key].mapFromDriverValue(duration)).toBe(duration)
    }
  })

  const pluginFactories: Record<AuthSchemaPlugin, () => NonNullable<BetterAuthOptions["plugins"]>[number]> = {
    admin: () => admin(),
    anonymous: () => anonymous(),
    apiKey: () => apiKey(),
    lastLoginMethod: () => lastLoginMethod({ storeInDatabase: true }),
    "organization.teams": () => organization({ teams: { enabled: true } }),
    "organization.dynamicAccessControl": () => organization({ dynamicAccessControl: { enabled: true } }),
    phoneNumber: () => phoneNumber(),
    stripe: () => stripe({ stripeClient: new Stripe("sk_test_vitehub"), stripeWebhookSecret: "whsec_vitehub", subscription: { enabled: true, plans: [] }, organization: { enabled: true } }),
    twoFactor: () => twoFactor(),
    username: () => username(),
  }

  it.each(Object.keys(pluginFactories) as AuthSchemaPlugin[])("match Better Auth's tables and columns for %s()", (plugin) => {
    const core = betterAuthTables(plugin.startsWith("organization.") ? { plugins: [organization()] } : {})
    const expected = betterAuthTables({ plugins: [pluginFactories[plugin]()] })
    if (plugin === "organization.dynamicAccessControl") {
      expected.organizationRole!.unique = [["organizationId", "role"]]
    }
    if (plugin === "apiKey") {
      const apikey = expected.apikey!
      apikey.fields = {
        ...apikey.fields,
        refillInterval: { ...apikey.fields.refillInterval!, bigint: true },
        rateLimitTimeWindow: { ...apikey.fields.rateLimitTimeWindow!, bigint: true },
      }
    }
    if (plugin === "stripe") {
      expected.user!.fields = {
        ...expected.user!.fields,
        stripeCustomerId: { ...expected.user!.fields.stripeCustomerId!, index: true },
      }
      expected.organization!.fields = {
        ...expected.organization!.fields,
        stripeCustomerId: { ...expected.organization!.fields.stripeCustomerId!, index: true },
      }
      expected.subscription!.fields = {
        ...expected.subscription!.fields,
        referenceId: { ...expected.subscription!.fields.referenceId!, index: true },
        stripeCustomerId: { ...expected.subscription!.fields.stripeCustomerId!, index: true },
        stripeSubscriptionId: { ...expected.subscription!.fields.stripeSubscriptionId!, index: true },
      }
    }
    const fields: Record<string, Record<string, AuthTableField>> = {}
    const tables: Record<string, AuthTableSpec> = {}
    for (const [model, spec] of Object.entries(expected)) {
      if (!Object.hasOwn(authTableSpecs, model)) tables[model] = spec
      else {
        const added = Object.fromEntries(Object.entries(spec.fields).filter(([key]) => !Object.hasOwn(core[model]?.fields ?? {}, key)))
        if (Object.keys(added).length) fields[model] = added
      }
    }
    const schema = authPluginSchemas[plugin]
    expect(normalized(schema?.tables ?? {})).toEqual(normalized(tables))
    expect(JSON.parse(JSON.stringify(schema.fields ?? {}))).toEqual(JSON.parse(JSON.stringify(fields)))
  })

  it("makes dynamic role names unique within each organization in both dialects", () => {
    const options = { plugins: ["organization.dynamicAccessControl"] } as const
    const sqlite = getSqliteTableConfig(createAuthSqliteSchema(options).organizationRole)
    const postgres = getPostgresTableConfig(createAuthPostgresSchema(options).organizationRole)
    for (const table of [sqlite, postgres]) {
      expect(table.indexes.filter(index => index.config.unique).map(index => index.config.columns)).toMatchObject([
        [{ name: "organization_id" }, { name: "role" }],
      ])
    }
  })

  it("builds the plugin tables and additional columns for both dialects", () => {
    const options = {
      plugins: ["apiKey", "stripe", "twoFactor"] as const satisfies AuthSchemaPlugin[],
      additionalFields: {
        user: { login: { type: "string" } },
        session: { device: { type: "string", index: true } },
        organization: { taxId: { type: "string" } },
        twoFactor: { attempts: { type: "number" } },
      } as const,
    }
    const sqlite = createAuthSqliteSchema(options)
    const postgres = createAuthPostgresSchema(options)
    type Model = keyof typeof sqlite & keyof typeof postgres
    for (const describe of [(model: Model) => getSqliteTableConfig(sqlite[model]), (model: Model) => getPostgresTableConfig(postgres[model])]) {
      expect(describe("apikey").name).toBe("apikey")
      expect(describe("organization").columns.map(column => column.name)).toContain("tax_id")
      expect(describe("twoFactor").columns.map(column => column.name)).toContain("attempts")
      expect(describe("twoFactor").name).toBe("two_factor")
      expect(describe("twoFactor").foreignKeys).toHaveLength(1)
      expect(describe("subscription").columns.map(column => column.name)).toContain("stripe_customer_id")
      expect(describe("user").columns.map(column => column.name)).toEqual(expect.arrayContaining(["login", "two_factor_enabled", "stripe_customer_id"]))
      expect(describe("session").indexes.map(index => index.config.name)).toContain("session_device_idx")
    }
    expect(Object.keys(sqlite)).toEqual(Object.keys(resolveAuthTableSpecs(options)))
    expect(Object.keys(postgres)).toEqual(Object.keys(resolveAuthTableSpecs(options)))
  })

  it("rejects fields that conflict with a table, and fields of a table that Auth does not create", () => {
    expect(() => resolveAuthTableSpecs({ additionalFields: { user: { emailVerified: { type: "string" } } } })).toThrow(expect.objectContaining({ code: "AUTH_C0056" }))
    expect(() => resolveAuthTableSpecs({ additionalFields: { user: { owner: { type: "string", references: { model: "team", field: "id" } } } } })).toThrow(/"team" table, which Auth does not create/)
    expect(Object.keys(resolveAuthTableSpecs({ additionalFields: { user: { role: { type: "string" } } } }).user!.fields)).toContain("role")
  })

  it("lists every schema key and SQL name for the Database contribution", () => {
    for (const schema of [authSqliteSchema, authPostgresSchema]) {
      expect(Object.fromEntries(Object.entries(schema).map(([key, table]) => [key, getTableName(table)]))).toEqual(authTableNames)
    }
  })
})

it("adds the admin() columns only for an Auth Definition that calls admin()", () => {
  const columns = (options: Parameters<typeof createAuthSqliteSchema>[0]) => {
    const schema = createAuthSqliteSchema(options)
    return [...getSqliteTableConfig(schema.user).columns, ...getSqliteTableConfig(schema.session).columns].map(column => column.name)
  }
  expect(columns({}).filter(name => ["role", "banned", "ban_reason", "ban_expires", "impersonated_by"].includes(name))).toEqual([])
  expect(columns({ plugins: ["admin"] })).toEqual(expect.arrayContaining(["role", "banned", "ban_reason", "ban_expires", "impersonated_by"]))
})

it("preserves NOT NULL on optional existing Auth fields", () => {
  const schema = createAuthSqliteSchema({ plugins: ["admin"] }, { user: {
    columns: { role: { notNull: true, default: "'user'" } },
    indexes: [], uniques: [], foreignKeys: [],
  } })
  expect(getSqliteTableConfig(schema.user).columns.find(column => column.name === "role")?.notNull).toBe(true)
})

it("keeps existing users unbackfilled when adding a nullable unique field", () => {
  const schema = createAuthSqliteSchema({ additionalFields: { user: { code: { type: "string", unique: true, defaultValue: "default" } } } }, { user: {
    columns: {}, indexes: [], uniques: [], foreignKeys: [],
  } })
  const user = getSqliteTableConfig(schema.user)
  expect(user.columns.find(column => column.name === "code")).toMatchObject({ default: undefined, notNull: false })
  expect(user.indexes.find(index => index.config.name === "user_code_uidx")?.config.unique).toBe(true)
})

it("makes accounts, passkeys, and members unique without a redundant index in both dialects", () => {
  for (const describe of [(model: "account" | "member" | "passkey") => getSqliteTableConfig(authSqliteSchema[model]), (model: "account" | "member" | "passkey") => getPostgresTableConfig(authPostgresSchema[model])]) {
    const indexes = (model: Parameters<typeof describe>[0]) => describe(model).indexes.map(index => [index.config.name, index.config.unique])
    expect(indexes("account")).toEqual([["account_providerId_accountId_uidx", true], ["account_userId_idx", false]])
    expect(indexes("member")).toEqual([["member_userId_organizationId_uidx", true], ["member_organizationId_idx", false]])
    expect(indexes("passkey")).toEqual([["passkey_credentialID_uidx", true], ["passkey_userId_idx", false]])
  }
  const slug = (columns: readonly { name: string, isUnique: boolean }[]) => columns.find(column => column.name === "slug")?.isUnique
  const sqlite = getSqliteTableConfig(authSqliteSchema.organization)
  expect([sqlite.indexes.map(index => index.config.name), slug(sqlite.columns)]).toEqual([["organization_slug_uidx"], false])
  const postgres = getPostgresTableConfig(authPostgresSchema.organization)
  expect([postgres.indexes, slug(postgres.columns)]).toEqual([[], true])
})

it("uses bigint elements for a Postgres number array marked bigint", () => {
  const schema = createAuthPostgresSchema({ additionalFields: { user: { counters: { type: "number[]", bigint: true } } } })
  expect(schema.user.counters?.getSQLType()).toBe("bigint")
  expect(schema.user.counters?.dimensions).toBe(1)
})

it("emits all additive hot-path and sweep non-unique indexes in both dialects", () => {
  const sqlite = createAuthSqliteSchema({ plugins: ["stripe"] })
  const postgres = createAuthPostgresSchema({ plugins: ["stripe"] })
  const expected: Array<[keyof typeof sqlite & keyof typeof postgres, string, string[]]> = [
    ["session", "session_expiresAt_idx", ["expires_at"]],
    ["verification", "verification_expiresAt_idx", ["expires_at"]],
    ["oauthClient", "oauthClient_createdAt_idx", ["created_at"]],
    ["oauthConsent", "oauthConsent_userId_clientId_idx", ["user_id", "client_id"]],
    ["user", "user_createdAt_idx", ["created_at"]],
    ["invitation", "invitation_inviterId_idx", ["inviter_id"]],
    ["invitation", "invitation_email_status_idx", ["email", "status"]],
    ["member", "member_organizationId_idx", ["organization_id"]],
    ["subscription", "subscription_referenceId_idx", ["reference_id"]],
    ["subscription", "subscription_stripeCustomerId_idx", ["stripe_customer_id"]],
    ["subscription", "subscription_stripeSubscriptionId_idx", ["stripe_subscription_id"]],
    ["user", "user_stripeCustomerId_idx", ["stripe_customer_id"]],
    ["organization", "organization_stripeCustomerId_idx", ["stripe_customer_id"]],
  ]
  for (const [model, indexName, columns] of expected) {
    const sqliteIdx = getSqliteTableConfig(sqlite[model]).indexes.find(entry => entry.config.name === indexName)
    const postgresIdx = getPostgresTableConfig(postgres[model]).indexes.find(entry => entry.config.name === indexName)
    for (const idx of [sqliteIdx, postgresIdx]) {
      expect(idx, `${model}.${indexName}`).toBeDefined()
      expect(idx?.config.unique, `${model}.${indexName}`).toBe(false)
      expect(idx?.config.columns.map(column => "name" in column ? column.name : undefined), `${model}.${indexName}`).toEqual(columns)
    }
  }
})

it("splits SQLite and Postgres schema factories into dialect-pure modules", async () => {
  const sqliteMod = await import("../src/schema-sqlite.ts")
  const postgresMod = await import("../src/schema-postgres.ts")
  expect(Object.keys(sqliteMod).sort()).toEqual(["authPluginSchemas", "authTableSpecs", "createAuthSqliteSchema", "resolveAuthTableSpecs"])
  expect(Object.keys(postgresMod).sort()).toEqual(["authPluginSchemas", "authTableSpecs", "createAuthPostgresSchema", "resolveAuthTableSpecs"])
})
