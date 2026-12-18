import { createRequire } from "node:module"
import { DatabaseSync } from "node:sqlite"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

import { repoRoot } from "../lib.mjs"
import { measure, parseBenchArgs, report } from "./harness.mjs"

const args = parseBenchArgs({
  iterations: { default: "60", type: "string" },
  rounds: { default: "5", type: "string" },
  sizes: { default: "1", type: "string" },
})
const out = args.out ? resolve(args.out) : undefined

const authRequire = createRequire(join(repoRoot, "packages/auth/package.json"))
const { defineAuth } = await import(pathToFileURL(authRequire.resolve("@vite-hub/auth")).href)
const { mcpOAuth } = await import(pathToFileURL(authRequire.resolve("@vite-hub/auth/mcp")).href)
const { createAuthSqliteSchema } = await import(pathToFileURL(authRequire.resolve("@vite-hub/auth/schema")).href)
const { createAuthHandler, getAuthForDefinition, requireAuth, resetAuth, setAuthRuntimeEnvResolver } = await import(pathToFileURL(authRequire.resolve("@vite-hub/auth/internal/server")).href)
const { SecretEnv } = await import(pathToFileURL(authRequire.resolve("@vite-hub/env")).href)
const { passkey } = await import(pathToFileURL(authRequire.resolve("@better-auth/passkey")).href)
const { drizzleAdapter } = await import(pathToFileURL(authRequire.resolve("better-auth/adapters/drizzle")).href)
const { drizzle } = await import(pathToFileURL(authRequire.resolve("drizzle-orm/node-sqlite")).href)

const origin = "https://app.example"
const secretValue = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

function countedSqlite() {
  const database = new DatabaseSync(":memory:")
  let queries = 0
  const originalPrepare = database.prepare.bind(database)
  database.prepare = (sql) => {
    const stmt = originalPrepare(sql)
    for (const method of ["all", "get", "run"]) {
      const original = stmt[method].bind(stmt)
      stmt[method] = (...params) => {
        queries++
        return original(...params)
      }
    }
    return stmt
  }
  return {
    database,
    reset() {
      queries = 0
    },
    total() {
      return queries
    },
  }
}

const drizzleTablesSql = `
CREATE TABLE user (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, email_verified INTEGER NOT NULL DEFAULT 0, image TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE session (id TEXT PRIMARY KEY, expires_at INTEGER NOT NULL, token TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, ip_address TEXT, user_agent TEXT, user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE, active_organization_id TEXT);
CREATE TABLE account (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, provider_id TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE, access_token TEXT, refresh_token TEXT, id_token TEXT, access_token_expires_at INTEGER, refresh_token_expires_at INTEGER, scope TEXT, password TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE verification (id TEXT PRIMARY KEY, identifier TEXT NOT NULL, value TEXT NOT NULL, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE passkey (id TEXT PRIMARY KEY, name TEXT, public_key TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE, credential_id TEXT NOT NULL, counter INTEGER NOT NULL, device_type TEXT NOT NULL, backed_up INTEGER NOT NULL, transports TEXT, created_at INTEGER, aaguid TEXT);
CREATE TABLE jwks (id TEXT PRIMARY KEY, public_key TEXT NOT NULL, private_key TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER, alg TEXT, crv TEXT);
CREATE TABLE oauth_resource (id TEXT PRIMARY KEY, identifier TEXT NOT NULL UNIQUE, name TEXT, description TEXT, scopes TEXT, allowed_scopes TEXT, metadata TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
`

async function runCase(name, buildDatabase, useDrizzleSchema) {
  resetAuth()
  const sqlite = countedSqlite()
  const schema = createAuthSqliteSchema({})
  if (useDrizzleSchema) {
    sqlite.database.exec(drizzleTablesSql)
  }
  else {
    const migrationDef = defineAuth(() => ({
      advanced: { useSecureCookies: true },
      appName: "Example",
      baseURL: origin,
      database: sqlite.database,
      emailAndPassword: { enabled: true },
      plugins: [
        ...mcpOAuth({ loginPage: "/oauth", resource: `${origin}/mcp` }),
        passkey({ origin, rpID: "app.example", rpName: "Example" }),
      ],
      route: false,
      secret: secretValue,
      trustedOrigins: [origin],
    }))
    await (await getAuthForDefinition(migrationDef).$context).runMigrations()
    resetAuth()
  }

  const dbOption = buildDatabase(sqlite.database, schema)
  const definition = defineAuth(({ env, requestOrigin }) => ({
    access: {
      policy: {
        allow: async ({ user }) => String(env.members ?? "").includes(user.email),
      },
    },
    advanced: { useSecureCookies: true },
    appName: "Example",
    baseURL: requestOrigin,
    database: dbOption(),
    databaseHooks: {
      user: {
        create: {
          before: async user => (String(env.members ?? "").includes(user.email) ? { data: user } : false),
        },
      },
    },
    emailAndPassword: { enabled: true },
    plugins: [
      ...mcpOAuth({ loginPage: "/oauth", resource: `${requestOrigin}/mcp` }),
      passkey({ origin: requestOrigin, rpID: new URL(requestOrigin).hostname, rpName: "Example" }),
    ],
    route: false,
    secret: env.secret.unseal(),
    session: { expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 },
    trustedOrigins: [requestOrigin],
  }))

  setAuthRuntimeEnvResolver(() => ({
    members: "alice@example.com",
    secret: new SecretEnv(secretValue),
  }), definition)

  const authHandler = createAuthHandler(definition)
  const signUp = await authHandler(new Request(`${origin}/api/auth/sign-up/email`, {
    body: JSON.stringify({ email: "alice@example.com", name: "Alice", password: "password123456" }),
    headers: { "content-type": "application/json", host: "app.example" },
    method: "POST",
  }))
  if (!signUp.ok) throw new Error(`sign-up failed: ${signUp.status} ${await signUp.text()}`)
  const cookie = signUp.headers.getSetCookie().map(entry => entry.split(";")[0]).join("; ")
  const { user } = await signUp.json()
  const rawAuth = getAuthForDefinition(definition)

  const result = await measure({
    check(value) {
      if (value !== user.id) throw new Error(`unexpected user id: ${String(value)}`)
    },
    count: sqlite,
    iterations: args.iterations,
    name,
    rounds: args.rounds,
    size: 1,
    variants: {
      raw: async () => {
        const session = await rawAuth.api.getSession({ headers: new Headers({ cookie }), returnHeaders: true })
        return session.response?.user?.id
      },
      vitehub: async () => {
        const authorization = await requireAuth(new Request(`${origin}/api/workspaces`, { headers: { cookie } }), definition)
        return authorization.user.id
      },
    },
  })
  sqlite.database.close()
  return result
}

const results = [
  await runCase("requireAuth(callback+sqlite)", database => () => database, false),
  await runCase("requireAuth(callback+drizzle)", (database, schema) => {
    const db = drizzle({ client: database, schema })
    return () => drizzleAdapter(db, { provider: "sqlite", schema })
  }, true),
]

await report(results, out, "queries")
process.exit(0)
