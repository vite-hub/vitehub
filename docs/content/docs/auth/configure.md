---
title: Auth configuration
description: Write the Auth Definition, pass runtime options, and choose where users and sessions live.
navigation.title: Configure
navigation.order: 3
icon: i-lucide-sliders-horizontal
---

## Auth Definition

The Auth Definition is the `defineAuth()` file: `server/auth.ts` or `server.auth.ts`, also as `.mts`, `.cts`, `.js`, `.mjs`, or `.cjs`. Two Definitions fail the build.

In Nuxt, a layer can supply `server/auth.ts`, and the app's own Definition replaces it. Definitions in two layers fail the build until the app defines one. With `authDatabase()`, the app's Definition must keep the plugins and the `additionalFields` of the layer Definition it replaces. Otherwise the build and `vitehub database generate` fail with `AUTH_LAYER_DEFINITION_REPLACED` and list the tables and columns that the next migration would drop. A layer that only adds plugins or `user` fields uses [`server/auth.extend.ts`](#add-plugins-and-fields-from-a-nuxt-layer) instead.

`defineAuth()` takes Better Auth server options at the top level, plus these ViteHub fields. See [Create your first Auth session](/docs/auth/get-started#define-auth) for a minimal `server/auth.ts`.

### Add plugins and fields from a Nuxt layer

A Nuxt layer that does not own the Auth Definition can add to it. The layer exports `extendAuth()` from `server/auth.extend.ts`, and the app names no layer. The app can have the file too. In a Vite app without Nuxt, the file is `server/auth.extend.ts` in the project.

```ts [layers/payments/server/polar.ts]
import type { BetterAuthPlugin } from 'better-auth'

export const polar = () => ({
  id: 'polar',
  schema: { user: { fields: { polarCustomerId: { type: 'string', required: false } } } },
}) satisfies BetterAuthPlugin
```

```ts [layers/payments/server/auth.extend.ts]
import { extendAuth } from 'vite-hub/auth'
import { polar } from './polar'

export default extendAuth({
  plugins: [polar()],
  user: {
    additionalFields: {
      plan: { type: 'string', required: false },
    },
  },
})
```

- `extendAuth()` takes `plugins` and `user.additionalFields` only. Each other option, such as `trustedOrigins`, stays in `defineAuth()`, or the build fails with `AUTH_EXTENSION_OPTION_INVALID` and names the file and the option. Write the object inline in the default export.
- The file needs an Auth Definition from the app or a layer. Without one, the build fails with `AUTH_EXTENSION_WITHOUT_DEFINITION`.
- Auth merges in a fixed order: the Definition, then the file of the app, then the files of the layers in Nuxt priority order. The plugins of each file keep their order.
- Two files cannot add a plugin with the same id. The build fails with `AUTH_DUPLICATE_PLUGIN` and names the id and both files. The app cannot remove a plugin of a layer.
- Two files can declare the same `user` field with the same attributes. With different attributes, the build fails with `AUTH_FIELD_CONFLICT` and names the field, the files, and the attributes.
- With `authDatabase()`, the generated schema, `vitehub database generate`, and the types of `useAuth()` get the plugins and the fields of each file. `vitehub inspect definitions` lists each file with the plugins and the fields that it adds.
- The dev server reads the list of files when it starts. Restart it after you add or delete one.

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| Better Auth options | `AuthBetterAuthOptions` | Better Auth defaults | Passed to `betterAuth()` without the ViteHub fields. |
| `database` | `authDatabase(name?)` or `"memory"` | Memory on a development server. A build fails with `AUTH_C0063`. | [`authDatabase()`](#keep-users-in-the-app-database) keeps users and sessions in an app Database and adds the Better Auth tables to it. Return another Better Auth adapter from the Definition callback. See [Storage adapters](#storage-adapters). |
| `secondaryStorage` | None in the static options | Disabled | Return a Better Auth `secondaryStorage` adapter from the Definition callback. |
| `preset` | `stateless()` | None | Sets a preset's Better Auth options and checks the other options against it. See [Sessions without a database](#sessions-without-a-database). |
| `basePath` | `string` | `/api/auth` | Auth Base Path. Must start with `/`. |
| `route` | `false` | Enabled | Turns off the automatic Auth route. |
| `access.routes` | `AuthAccessRoute[]` | `[]` | Routes that the generated access middleware guards. A route string, or an object with `route` and optional `method` and `authorize`. |
| `access.public` | `string[]` | `[]` | Paths that no access route guards. With `routes: ['/**']`, the only paths a signed-out visitor can open, with the Auth route `<basePath>/**`, which is always public. See [Make every route private](/docs/auth/server-api#make-every-route-private). |
| `access.policy` | `{ allow, recheck? }` | None | Who can sign in and stay signed in, decided in code. For a list of people, set [`VITEHUB_MEMBERS`](#choose-who-can-sign-in). See [Decide who can stay signed in](/docs/auth/server-api#decide-who-can-stay-signed-in). |
| `access.signIn` | `string` or `{ provider, errorCallbackURL?, requestSignUp?, scopes? }` | `'/login'` | Where a signed-out visitor signs in. A path is your sign-in page, which the [Nuxt page guard](/docs/auth/protect-pages#choose-where-visitors-go) opens. A provider is also where `withAuth()` and `requireAuth()` send HTML requests, and it serves `GET /api/auth/sign-in` and `GET /api/auth/sign-out`. See [Sign in and out with a link](/docs/auth/server-api#sign-in-and-out-with-a-link). |
| `access.afterSignIn` | `string` | `'/'` | Where a provider sign-in without `?redirect=` comes back to, and where the page guard sends signed-in users from `'guest'` pages. |
| `access.pages` | `Record<string, 'user' \| 'guest' \| false>` | None | Nuxt pages that the [page guard](/docs/auth/protect-pages#guard-pages-from-one-route-map) protects, by route pattern, such as `{ '/dashboard/**': 'user' }`. Nuxt only. |
| `session.onRefresh` | `({ session, user, refresh, clear }) => void` | None | Runs when Better Auth refreshes a stored session. See [Session refresh](#session-refresh). |

`baseURL`, `secret`, and `secrets` are runtime-only. Return them from a Definition callback, never as static top-level fields. `access.routes`, `access.public`, `access.signIn`, `access.afterSignIn`, and `access.pages` must be static so the Vite integration can register middleware and the page guard.

### Secret

When the deployment sets [`VITEHUB_SECRET`](/docs/env/app-secret), you need no Better Auth secret. Without `secret`, `secrets`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_SECRETS`, or `AUTH_SECRET`, Auth signs with `deriveSecret('vitehub:auth')`.

- Auth reads `VITEHUB_SECRET`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_SECRETS`, and `AUTH_SECRET` from the process environment and the request's Cloudflare bindings.
- A configured Better Auth secret takes precedence over `VITEHUB_SECRET`.
- Without a configured secret, Better Auth can use its development default on a development server. A production build or server fails Auth requests with `AUTH_SECRET_MISSING`, even without `NODE_ENV=production`.
- A root secret shorter than 32 characters throws `AUTH_R0016`.
- Rotating `VITEHUB_SECRET` signs out every session.

### Type the Definition in a composite project

A `tsconfig.json` with `composite: true`, such as the `tsconfig.node.json` of a Vite app, writes declarations. TypeScript cannot write the inferred type of a Definition with some Better Auth plugins, such as `apiKey()`, and fails with `TS7056`. Pass an explicit options type to `defineAuth()` and default-export the Definition:

```ts [server/auth.ts] fragment
import { apiKey } from '@better-auth/api-key'
import { defineAuth } from 'vite-hub/auth'
import { authDatabase } from 'vite-hub/auth/database'

type Options = {
  database: ReturnType<typeof authDatabase>
  plugins: [ReturnType<typeof apiKey>]
}

const auth = defineAuth<Options>(({ requestOrigin }) => ({
  baseURL: requestOrigin,
  database: authDatabase(),
  plugins: [apiKey()],
}))

export default auth
```

The type keeps the plugin endpoints, such as `useAuth(event).api.createApiKey`. The Vite plugin reads the `defineAuth()` call of the exported `const` like an inline `export default defineAuth(...)`.

## Runtime options

When values depend on the request, Server Env, provider credentials, or request origin, pass a callback to `defineAuth()`. The callback returns all the options, the static ones too. Auth does not merge it with other options, so each nested object, such as `advanced`, has all its fields in one place. Declare the secrets in [Env](/docs/env) first.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
import { env } from 'vite-hub/env'

export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: {
    env: {
      server: {
        auth: {
          github: {
            clientId: env({ source: env.source('GITHUB_CLIENT_ID') }),
            clientSecret: env({ secret: true, source: env.source('GITHUB_CLIENT_SECRET') }),
          },
          secret: env({ secret: true, source: env.source('BETTER_AUTH_SECRET') }),
        },
      },
    },
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'
import { env } from 'vite-hub/env'

export default defineConfig({
  plugins: [vitehub({
    env: {
      server: {
        auth: {
          github: {
            clientId: env({ source: env.source('GITHUB_CLIENT_ID') }),
            clientSecret: env({ secret: true, source: env.source('GITHUB_CLIENT_SECRET') }),
          },
          secret: env({ secret: true, source: env.source('BETTER_AUTH_SECRET') }),
        },
      },
    },
  })],
})
```
:::
::

```ts [server/auth.ts]
import { defineAuth } from 'vite-hub/auth'

export default defineAuth(({ env, requestOrigin }) => ({
  appName: 'Acme',
  baseURL: requestOrigin,
  secret: env.auth.secret.unseal(),
  socialProviders: {
    github: {
      clientId: env.auth.github.clientId,
      clientSecret: env.auth.github.clientSecret.unseal(),
    },
  },
}))
```

| Callback input | Value |
| --- | --- |
| `env` | Typed Server Env, when the Env Vite integration is registered. `vitehub()` registers it by default. |
| `requestOrigin` | The current request's origin. With [`advanced.trustedProxyHeaders`](#behind-a-proxy-that-ends-tls), the origin the client used. When `VITEHUB_PUBLIC_URL` or `vitehub({ publicUrl })` sets one public origin, that origin. Code that runs without a request, such as a scheduled job, also gets that origin, and `http://localhost` when none is set. Same-origin apps need no separate auth URL variable. |
| `request` | The current request headers and URL, if there is a request. |

Without a `baseURL`, Auth uses `vitehub({ publicUrl })`. It uses the request origin only when `publicUrl` is unset. When Nitro serves the app below a path, such as Nuxt `app.baseURL: '/app/'`, Auth routes and OAuth callbacks live below it, such as `/app/api/auth`. Set `baseURL` to an origin only, because Better Auth ignores `basePath` when `baseURL` has a path. Each Auth request or route guard runs the Definition callback once (twice with proxy trust, below). Each new request gets fresh options. Requests with equal options share one Better Auth instance, and all guards of one request share one session lookup. A change to a variable that the instance uses, such as `VITEHUB_SECRET`, `BETTER_AUTH_SECRET`, `VITEHUB_ADMINS`, or `VITEHUB_MEMBERS`, gives a new instance on the next request. A callback that creates plugins or adapters on each call, other than `authDatabase()`, gets a new instance on each request. Create them outside the callback when they do not depend on the request.

### Behind a proxy that ends TLS

Behind Caddy, nginx, or Traefik, Node sees `http://` requests on an internal address, so `requestOrigin` and the default `baseURL` start with `http://`. When the proxy sends the client's `Host` header, set [`vitehub({ trustProxy: true })`](/docs/hosts/node-self-hosted#run-behind-a-reverse-proxy): the request URL of every route, Auth included, becomes `https://`. Otherwise, set Better Auth's `advanced.trustedProxyHeaders` to read the origin from the first `X-Forwarded-Proto` and `X-Forwarded-Host` values. Without `X-Forwarded-Host`, the host comes from the request. `vitehub({ publicUrl })` still wins over both. `advanced.trustedProxyHeaders` does not change the client IP: Auth reads it as [Rate limiting](#rate-limiting) says.

```ts [server/auth.ts]
import { defineAuth } from 'vite-hub/auth'

export default defineAuth(({ env, requestOrigin }) => ({
  advanced: { trustedProxyHeaders: true },
  baseURL: requestOrigin,
  secret: env.auth.secret.unseal(),
}))
```

::warning
Turn it on only when a proxy you run sets these headers. Without one, a client can send them and choose the origin of callback URLs and emailed links.
::

The callback first runs with the request URL's origin. If proxy trust is then on and the forwarded origin differs, they run again with that origin. If that run turns trust off, Auth drops the forwarded values and proxy trust. By default, Auth checks each request's `Origin` against the final `baseURL`.

Auth keeps the `Origin` check on in dev, in tests, and in production. A `POST` that carries the session cookie, and every sign-in or sign-up `POST` that sends an `Origin`, answers `403` with `INVALID_ORIGIN` when the `Origin` is not `baseURL` or in `trustedOrigins`. Better Auth turns this check off when `TEST` or `NODE_ENV=test` is set, but Auth does not, so a server that a Vitest run starts checks the `Origin` as production does. To turn the check off, set `advanced.disableOriginCheck: true`.

## Sessions without a database

Use the `stateless()` preset when users sign in only with social providers and the app has no database. Each session lives in an encrypted cookie, so it survives restarts and works across replicas and Workers.

```ts [server/auth.ts]
import { defineAuth } from 'vite-hub/auth'
import { stateless } from 'vite-hub/auth/presets'

export default defineAuth(({ env, requestOrigin }) => ({
  baseURL: requestOrigin,
  preset: stateless({ maxAge: '7d' }),
  socialProviders: {
    github: {
      clientId: env.auth.github.clientId,
      clientSecret: env.auth.github.clientSecret.unseal(),
    },
  },
}))
```

`maxAge` is the session lifetime: a number of seconds, or a duration such as `'30m'`, `'12h'`, `'7 days'`, or `'2w'`. The default is 7 days. The preset sets these Better Auth options:

| Better Auth option | Value |
| --- | --- |
| `session.expiresIn` | `maxAge` |
| `session.cookieCache` | `{ enabled: true, strategy: 'jwe', refreshCache: true, maxAge }` |
| `account.storeStateStrategy` | `'cookie'` |
| `account.storeAccountCookie` | `true` |

- Every instance must use the same [secret](#secret). It encrypts the cookies, so an instance with another secret sees no session.
- The session ends `maxAge` after sign-in. Use does not extend it.
- You cannot revoke one session. Sign-out removes the cookies from that browser only. To sign out every user, change `session.cookieCache.version` or rotate the secret.
- The cookie holds a copy of the user from sign-in and the provider tokens. Large provider tokens can go over browser or proxy header limits.

Because `preset` is a ViteHub option, ViteHub checks the other options against it. These combinations fail when the Definition is created, or when a callback resolves:

| Code | Combination |
| --- | --- |
| `AUTH_C0044` | `database` |
| `AUTH_C0045` | `secondaryStorage` |
| `AUTH_C0046` | `emailAndPassword.enabled`, because users and passwords need a database |
| `AUTH_C0047` | A Better Auth plugin that adds tables or fields, such as `jwt()`, `admin()`, or `organization()`, or one that stores verification tokens, such as `magicLink()`, `emailOTP()`, or `oneTimeToken()` |
| `AUTH_C0048` | An option that the preset sets, from the table above. Pass `maxAge` to `stateless()` instead. |

For revocable sessions, stored users, or email and password, remove the preset and use [`authDatabase()`](#keep-users-in-the-app-database).

### User ID

With no stored users, Better Auth creates the user again at each sign-in. The preset sets its ID to the first 32 hex digits of SHA-256 over the provider ID, such as `github`, and the provider's account ID. One provider account gets the same `user.id` on every sign-in, instance, and restart, so you can key app data and [Agent Invokers](/docs/agents/invokers) by it. The same account ID on two providers gives two IDs. The ID does not use the secret, so anyone who knows the provider account ID can compute it.

The preset sets the ID through Better Auth's `user.validateUserInfo` and `databaseHooks.user.create.before`, after your `create.before` hook, so that hook cannot change it. A provider that returns no account ID fails sign-in with `vitehub_account_subject_missing`. A user who signs in with two providers gets two IDs, but a process that keeps one Better Auth instance can link them by email until it restarts.
## Session refresh

Better Auth extends a stored session once it is older than `session.updateAge`. `session.onRefresh` runs then, so you can check the user again, for example against a ban list.

```ts [server/auth.ts] fragment
import { defineAuth } from 'vite-hub/auth'

export default defineAuth({
  session: {
    updateAge: 60 * 60,
    async onRefresh({ session, user, refresh, clear }) {
      const account = await findAccount(user.id)
      if (account.banned) return clear()
      refresh()
    },
  },
})
```

| Call | Result |
| --- | --- |
| `refresh()` | Better Auth extends the session by `session.expiresIn`. |
| `refresh(fields)` | Better Auth extends the session and writes `fields`, such as session `additionalFields`, to it. The response and cookie cache include them. |
| Neither | The session keeps its expiry. The next request that reaches the refresh runs the hook again. |
| `clear()` | Better Auth deletes the session, removes its cookies, and answers `401`. `withAuth()` and route guards treat it as no session. `clear()` wins over `refresh()`. |

The hook gets the `session` and `user` as stored before the refresh. To change user fields, update your own store. The current response still has the user from before the refresh.

The hook runs on every Better Auth path that refreshes a stored session: `/get-session`, `auth.api.getSession()`, and endpoints that read the session. Other session updates, such as `/update-session`, do not run it.

`onRefresh` needs a Better Auth `database` or `secondaryStorage` adapter, or Auth fails with `AUTH_C0042`.

- A stateless cookie cache (`session.cookieCache.refreshCache`) refreshes without a hook, so `onRefresh` cannot run there.
- With a cookie cache in front of a database, the hook runs only when Better Auth reads the database.
- It does not run with `session.disableSessionRefresh`, or for a session created without "remember me".
- With `session.deferSessionRefresh`, it runs on the `POST` that writes the refresh.

## Let users delete their account

Set `deleteAccount: true`. Better Auth then serves `deleteUser`, and Auth also deletes the rows that ViteHub Server Primitives keep for that user. Use stored Auth without `stateless()` or `session.cookieCache.enabled` so deletion can revoke existing sessions.

In the browser, call `useAuthClient().deleteUser({ password })`. Without a password, Better Auth wants a session that started in the last day (`session.freshAge`).

When a user deletes the account, this happens in order:

1. Your `beforeDelete` runs, when you pass one.
2. Each Server Primitive deletes the rows of the user. The table below lists them.
3. Auth deletes the rows of the other Better Auth tables that name the user, such as passkeys, two-factor secrets, organization memberships, invitations that the user sent, and MCP tokens. It also deletes database-backed API keys for the user-owned configurations you list.
4. Better Auth deletes the user, the sessions, and the accounts.

| Owner | Rows that Auth deletes |
| --- | --- |
| [Agent](/docs/agents/invocation-storage#delete-the-records-of-a-user) | The Invocation records of each journal, with their claims and step logs, when the Invoker is the user. Agent requests cancellation of running Invocations. Custom Drivers must handle the abort signal. Records written before ViteHub stored the user ID stay. The app deletes its own memory stores. |
| [Comments](/docs/comments) | The messages of the user. A thread with no message left goes too. A thread that the user started keeps the replies of other people, without the user's name and image. A thread that the user resolved forgets who resolved it. |
| [Forms](/docs/forms/protect#what-is-stored-about-the-sender) | The submissions that the user sent while signed in. |
| Auth | Each row of a Better Auth table with a field that references the user, and matching `apikey` rows in `deleteAccount.userApiKeyConfigIds`. An organization and its API keys stay, also when the user was its last member. |

Set `deleteAccount: { userApiKeyConfigIds: ['personal'] }` if `apiKey()` uses the database and the `personal` configuration references users. Use `'default'` for an unnamed user-owned configuration. Do not list organization-owned configurations: Better Auth does not expose their ownership to Auth, and a user and an organization can have the same ID. With no IDs listed, Auth leaves API keys alone.

Auth does not delete your own tables, files in Blob, or keys in KV, because it cannot know which ones belong to the user. Delete them in `beforeDelete`, one of the Better Auth `user.deleteUser` options supported by `deleteAccount`:

```ts [server/auth.ts] fragment
import { APIError } from 'better-auth/api'
import { eq } from 'drizzle-orm'
import { defineAuth } from 'vite-hub/auth'
import { authDatabase } from 'vite-hub/auth/database'
import { db } from 'vite-hub/database'
import { invoices, teams } from './databases/default'

export default defineAuth({
  database: authDatabase(),
  emailAndPassword: { enabled: true },
  deleteAccount: {
    async beforeDelete(user) {
      const [team] = await db.select().from(teams).where(eq(teams.ownerId, user.id))
      if (team) throw new APIError('BAD_REQUEST', { message: 'Give your team to someone else first.' })
      await db.delete(invoices).where(eq(invoices.userId, user.id))
    },
  },
})
```

- Throw an `APIError` in `beforeDelete` to keep the account. Nothing is deleted then.
- When a Server Primitive fails, Auth keeps the account and fails with `AUTH_DELETE_ACCOUNT_FAILED`. The user can try again. Rows that were deleted before the failure stay deleted.
- Auth Events keep their `user.removed` event and the earlier events of the user, as an audit log.
- Better Auth `user.deleteUser` fails with `AUTH_DELETE_USER_UNSUPPORTED`. Use `deleteAccount`.
- Removing a user with the `admin()` plugin does not run `beforeDelete`. Then only the `on delete cascade` foreign keys of the Database delete other rows.
- API keys that `apiKey()` keeps in `secondaryStorage` stay there.

## Session marker cookie

With the session cookie, Auth also sets `vitehub_session=1`, with the same lifetime, path, domain, `SameSite`, `Secure`, and `Partitioned` attributes. Better Auth clears both together, such as on sign-out. It is not `HttpOnly`, so page scripts can read it. It holds no secret and proves nothing: the server still checks the session on every request. The [page tools](/docs/comments/configure#turn-comment-mode-on-and-off) read it to load comment mode right after sign-in.

When a session starts or ends, Auth clears the `vitehub-tools` cookie of the [ViteHub tools pill](/docs/comments/configure#turn-comment-mode-on-and-off). The next page checks if the new person may use Comments, so the pill appears at sign-in and goes away at sign-out. A session refresh keeps the cookie.

In a WebContainer, Auth sets `advanced.defaultCookieAttributes.httpOnly` to `false` if you do not set it. The preview proxy drops `Set-Cookie` headers with `HttpOnly`. Without `HttpOnly`, page scripts can read the session token, not just the marker. If you set `httpOnly: true` explicitly, Auth keeps it and the preview can fail to store the session cookie. On other hosts, Auth does not change this setting.

## Keep users in the app Database

Pass `authDatabase()` as `database`. Better Auth then keeps users, sessions, accounts, and verifications in the app Database, and Auth adds their tables through the Database integration:

```ts [server/auth.ts]
import { admin } from 'better-auth/plugins'
import { defineAuth } from 'vite-hub/auth'
import { authDatabase } from 'vite-hub/auth/database'

export default defineAuth({
  database: authDatabase(),
  emailAndPassword: { enabled: true },
  plugins: [admin()],
})
```

Install Database, and Drizzle Kit to write the migration of the tables. Then generate and apply it:

```bash pm
pnpm add @vite-hub/database
pnpm add -D drizzle-kit@1.0.0-rc.6
```

```bash [Terminal]
pnpm vitehub database generate
pnpm vitehub database migrate
```

- `authDatabase()` turns the Database on. You do not set `database` in `vitehub()`. `database: false` with `authDatabase()` fails the build with `AUTH_DATABASE_DISABLED`.
- `authDatabase()` uses the `default` Database. For a Named Database, pass its name, such as `authDatabase('content')`. Write the call inline in `defineAuth()`, in the object or the object the callback returns, so the Vite integration can read it.
- Keep one unconditional Database target. A callback must return one object with the inline call. Branches cannot pick another target. Other runtime options still work.
- The tables use text IDs and references. Use Better Auth's default ID generator or a custom function that returns strings. For `uuid` IDs, see [Use uuid IDs](#use-uuid-ids). `advanced.database.generateId` values `serial` and `false` need another adapter and your own schema. `authDatabase()` rejects them with `AUTH_C0053`.
- The tables are the Better Auth core tables (`user`, `session`, `account`, `verification`), the `jwks` and `oauth*` tables for [MCP OAuth](#sign-mcp-clients-in), the [`organization()`](https://www.better-auth.com/docs/plugins/organization) tables (`organization`, `member`, `invitation`, and `session.activeOrganizationId`), the [`passkey()`](https://www.better-auth.com/docs/plugins/passkey) table, and the `rate_limit` table of the [limiter](#rate-limiting). The [`admin()`](https://www.better-auth.com/docs/plugins/admin) fields (`user.role`, bans, and `session.impersonatedBy`) are added only when the Definition calls `admin()`. Column names follow the Better Auth CLI.
- With `organization({ teams: { enabled: true } })`, Auth adds `team`, `teamMember`, `session.activeTeamId`, and `invitation.teamId`. With `dynamicAccessControl: { enabled: true }`, it adds `organizationRole`. A unique index on `(organization_id, role)` lets different organizations use the same role name and prevents duplicates within one organization. If a runtime value can enable either feature, Auth includes its schema so the same migration works with either value.
- The tables use the target Database's dialect: SQLite, libSQL, Cloudflare D1, or Postgres. Without a Database Definition, the Database integration adds the implicit `default` Database.
- `vitehub inspect definitions --kind database` lists the `auth` tables with `@vite-hub/auth/vite` as their plugin. Server code can read them from `useDatabase(name).schema`.
- Model and field remapping (`modelName`, `fields`, `fieldName`) fails with `AUTH_C0056`. Each table keeps its Better Auth key.
- Without the tables, the adapter fails with `AUTH_R0019`. It never falls back to the in-memory store.

If you defined `organizationRole` in your Database Definition before Auth generated it, remove that schema entry to avoid `DATABASE_DUPLICATE_TABLE`. Keep the existing table and migration history. Run `pnpm vitehub database generate` and review the migration diff before you apply it. If the generated schema differs, prepare a migration that keeps the existing role data. Do not apply a migration that drops the table or recreates it without its data.

### Check for duplicates before you upgrade

The database rejects a second `account` row with the same provider and account ID, a second `passkey` row with the same credential ID, and a second `member` row for the same user and organization. If your app has Auth tables from an earlier version, run this query on its database before you apply the migration:

```sql
SELECT 'account' AS duplicate, provider_id AS first_value, account_id AS second_value, count(*) AS row_count FROM account GROUP BY provider_id, account_id HAVING count(*) > 1
UNION ALL
SELECT 'passkey', credential_id, '', count(*) FROM passkey GROUP BY credential_id HAVING count(*) > 1
UNION ALL
SELECT 'member', CAST(organization_id AS text), CAST(user_id AS text), count(*) FROM member GROUP BY organization_id, user_id HAVING count(*) > 1;
```

Leave out the tables that your app does not have. If the query returns no rows, run `pnpm vitehub database generate` and review the migration. It changes these tables with `CREATE UNIQUE INDEX` and `DROP INDEX` only. If the query returns rows, keep one row of each group first, because the migration fails while duplicates exist.

On Postgres, `generate` asks if each of the three new indexes is new or renamed. Answer that it is new. Without a terminal, pass the `create` hints that the command prints. See [Rename a column or table](/docs/database/migrations#rename-a-column-or-table).

### Use uuid IDs

Set Better Auth's `advanced.database.generateId` to `'uuid'`. Write it inline in the Auth Definition, so that the Auth Vite plugin can read it:

```ts [server/auth.ts]
import { defineAuth } from 'vite-hub/auth'
import { authDatabase } from 'vite-hub/auth/database'

export default defineAuth({
  database: authDatabase(),
  emailAndPassword: { enabled: true },
  advanced: { database: { generateId: 'uuid' } },
})
```

On Postgres, the `id` of each Auth table is `uuid` with a `gen_random_uuid()` default, and each column that references an `id`, such as `session.user_id`, is `uuid`. This includes the tables of the plugins. The database makes each ID, as Better Auth expects on Postgres.

For a foreign key from your own table, use a `uuid` column and reference the generated `authPostgresSchema` table:

```ts [server/databases/default.ts]
import { pgTable, serial, uuid } from 'drizzle-orm/pg-core'
import { authPostgresSchema } from 'vite-hub/auth/schema'
import { defineDatabase } from 'vite-hub/database'

const { user } = authPostgresSchema

export const order = pgTable('order', {
  id: serial('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
})

export default defineDatabase({ dialect: 'postgresql', schema: { order } })
```

- A Postgres Database that has uuid IDs with `gen_random_uuid()` defaults already needs no migration for the ID columns. A default that your schema wrote as `pg_catalog.gen_random_uuid()`, as the Better Auth CLI does, gives one `SET DEFAULT` statement that changes no row.
- SQLite, libSQL, and Cloudflare D1 have no uuid type. There the columns stay text and Better Auth makes each UUID, so `generateId: 'uuid'` changes no table.
- A text column that holds an ID without a foreign key, such as `session.active_organization_id` or `session.impersonated_by`, stays text. Better Auth's own schema does the same.
- On Postgres, the adapter reports `AUTH_C0053` if `generateId` does not match the ID type declared in the Drizzle schema. This can happen when `generateId` is not written inline. This check does not read the live database. Run `vitehub database generate` and apply the migration before using Auth.
- Do not change `generateId` on a Database that has rows. Postgres cannot change a text ID column to `uuid` without a cast that you write yourself.

If you upgrade an existing app and want to keep the Admin columns, add `admin()` before running `vitehub database generate`. Otherwise, the generated migration drops those columns and `vitehub database migrate` refuses to apply it by default. If you intend to drop them, review the generated SQL and follow the [data-loss migration instructions](/docs/database/migrations#apply-migrations).

### Deploy to Cloudflare D1

A Cloudflare build keeps the tables in D1 and needs the database name and ID in `server/databases/default.ts` (`schema: {}` is enough when the Database has only the Auth tables). Without a Database Definition, the build fails with `DATABASE_MISSING_D1_RESOURCE`. See [Better Auth on Cloudflare](/docs/auth/cloudflare#deploy-better-auth-to-cloudflare) to provision D1 and apply migrations, or [Use Cloudflare D1](/docs/database/cloudflare-d1#generate-and-apply-the-d1-migration) to pass `CLOUDFLARE_D1_DATABASE_ID` and `CLOUDFLARE_D1_DATABASE_NAME` directly.

### Add fields and plugin tables

Auth also adds a column for each `additionalFields` entry, and the tables and columns of the plugins that `server/auth.ts` and its local imports call:

```ts [server/auth.ts]
import { twoFactor, username } from 'better-auth/plugins'
import { defineAuth } from 'vite-hub/auth'
import { authDatabase } from 'vite-hub/auth/database'

export default defineAuth({
  database: authDatabase(),
  emailAndPassword: { enabled: true },
  user: {
    additionalFields: {
      login: { type: 'string', required: false },
      language: { type: ['en', 'es'], required: false, defaultValue: 'en' },
    },
  },
  plugins: [twoFactor(), username()],
})
```

Run `vitehub database generate` again after you change the fields or the plugins.

Read and write the new columns through the tables of `useDatabase()`. ViteHub types them from `server/auth.ts`:

```ts [server/api/settings.get.ts] fragment
import { eq } from 'drizzle-orm'
import { defineHandler } from 'vite-hub/server'
import { requireAuth } from 'vite-hub/auth/server'
import { useDatabase } from 'vite-hub/database'

export default defineHandler(async (event) => {
  const { user } = await requireAuth(event)
  const { db, schema } = useDatabase('default')
  const [settings] = await db
    .select({ login: schema.user.login, language: schema.user.language })
    .from(schema.user)
    .where(eq(schema.user.id, user.id))
  return settings
})
```

`authSqliteSchema` and `authPostgresSchema` from `vite-hub/auth/schema` are the same tables, with the same columns. Use them where you build your own tables and relations.

- Write `additionalFields` inline, with a literal `type` and literal `required`, `unique`, `index`, and `bigint`. A list of values, such as `['en', 'es']`, is a text column. Otherwise Auth fails with `AUTH_C0055`. On a new table, `required: true` makes the column `NOT NULL`. On an existing SQLite table, the generated types keep the snapshot's nullability and defaults, and a new required field without a default stays nullable so old rows still work.
- Auth adds the tables of these plugins when `server/auth.ts` imports and calls them: `admin()`, `twoFactor()`, `username()`, `anonymous()`, `phoneNumber()`, and `lastLoginMethod({ storeInDatabase: true })` from `better-auth/plugins`, `apiKey()` from `@better-auth/api-key`, and `stripe()` from `@better-auth/stripe`. Auth also finds them in the exports that `server/auth.ts` imports with a relative path, such as `authPlugins()` from `../src/server/auth-plugins.ts`, or through a `#layers/<name>/` alias that Nuxt provides, and in the code those exports use. Import each plugin by name, such as `import { admin } from "better-auth/plugins"`, or as a namespace from its package. Auth does not read a default import of a plugin, a namespace that a local file re-exports, other aliases such as `~/`, or the code of other packages. To read the `subscription` table of `stripe()` as a user's plan in Quotas, see [Plan from a Better Auth subscription](/docs/quotas/configure#plan-from-a-better-auth-subscription).
- By default, `lastLoginMethod()` uses a cookie. Auth skips `user.last_login_method` for a call without options or when inline options show that `storeInDatabase` is absent or literal `false`. Auth keeps the column when it cannot rule out database storage, including when you pass an options variable that could change at runtime. If a previous migration added this column for a cookie-only configuration, review the generated `DROP COLUMN` before migrating. To keep the column and store the method on sign-in, set `storeInDatabase: true` before generating the migration.
- `genericOAuth()` adds no tables, so it works without a change.
- A plugin in the project can add fields to any table that Auth generates. For example, `schema: { organization: { fields: { taxId: { type: 'string', required: false } } } }` adds an optional `organization.taxId` on SQLite and Postgres. Plugin fields are required unless you set `required: false`. If you already have a nullable plugin column, set `required: false` to keep it optional or backfill null rows before applying a migration that makes it required. This also works in `server/auth.extend.ts` and its local imports. Write the schema with static keys and literal column attributes. Auth reads the source without running the plugin.
- If the plugin needs its own table, declare it in the Database Definition. For example, an `invoice` model with a `total` field needs Drizzle keys `invoice.id` and `invoice.total`. Auth checks these keys but does not generate columns or interpret their constraints. You can keep other columns and choose the SQL names. A missing key fails generation with `AUTH_PLUGIN_FIELD_NOT_IN_SCHEMA`.
- Generation reports the plugin and file when a field cannot be read, conflicts with a generated column, or references a missing column. Check `AUTH_PLUGIN_SCHEMA_UNREADABLE` for the field path. If two declarations disagree, `AUTH_FIELD_CONFLICT` lists the attributes to align. The adapter checks the final schema at runtime, including plugins from external packages, and reports missing columns with `AUTH_C0056`.

### Move your own Better Auth tables to `authDatabase()`

An app that wrote the Better Auth tables itself can switch to `authDatabase()`. Delete your tables from the Database Definition, keep their migrations, and import the tables from `vite-hub/auth/schema` where your own tables reference them:

```ts [server/databases/default.ts]
import { sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { authSqliteSchema } from 'vite-hub/auth/schema'
import { defineDatabase } from 'vite-hub/database'

export const budget = sqliteTable('budget', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull().references(() => authSqliteSchema.user.id, { onDelete: 'cascade' }),
})

export default defineDatabase({ schema: { budget } })
```

Then run `vitehub database generate`. On SQLite, libSQL, and Cloudflare D1, Auth reads its tables from the latest migration and keeps what SQLite changes only with a table rebuild: column defaults, unique keys and indexes, and foreign keys. The migration then adds columns, tables, and indexes. A rebuild drops the old table, and D1 deletes the rows of each table that references it with `ON DELETE CASCADE`. A column that Auth adds to an existing table is nullable, because SQLite adds a `NOT NULL` column only with a default. `vitehub database migrate` refuses a migration that rebuilds a table that other tables reference with an `ON DELETE` action.

A Postgres app whose Better Auth IDs are `uuid` sets `generateId: 'uuid'` first. See [Use uuid IDs](#use-uuid-ids).

### Relate your tables to the Auth tables

Import the Auth tables from `vite-hub/auth/schema`, and pass them to Drizzle's `defineRelationsPart()` with your own tables. With `authDatabase()`, the import gives the tables that Auth adds to the Database, with the columns of your plugins and `additionalFields`. A Nuxt layer writes the same code in its own Database Definition.

```ts [server/databases/default.ts]
import { defineRelationsPart } from 'drizzle-orm'
import { pgTable, serial, text } from 'drizzle-orm/pg-core'
import { authPostgresSchema } from 'vite-hub/auth/schema'
import { defineDatabase } from 'vite-hub/database'

const { user } = authPostgresSchema

export const order = pgTable('order', {
  id: serial('id').primaryKey(),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
})

export default defineDatabase({
  dialect: 'postgresql',
  schema: { order },
  relations: defineRelationsPart({ user, order }, r => ({
    order: { user: r.one.user({ from: r.order.userId, to: r.user.id }) },
    user: { orders: r.many.order() },
  })),
})
```

```ts [server/api/orders.get.ts] fragment
const orders = await useDatabase('default').db.query.order.findMany({ with: { user: true } })
```

Each order has its `user`, with the plugin and additional columns such as `role` and `language`. If Postgres Auth uses [uuid IDs](#use-uuid-ids), use `uuid` instead of `text` for `user_id`. Use `authSqliteSchema` for SQLite, libSQL, and Cloudflare D1. Keep the Auth tables out of `schema`: Auth adds them. A relation that holds another object for an Auth table, such as a table that you build with `createAuthPostgresSchema()`, fails with `DATABASE_INVALID_RELATIONS`.

Better Auth's own adapters still work. To use another database, return one from the Definition callback.

## Rate limiting

Better Auth's limiter allows 100 requests per 10 seconds per client IP and path, 3 per 10 seconds for sign-in and sign-up, plus stricter plugin rules. Auth sets it up the same way on every host:

- It is on outside a dev server. The Auth Vite plugin marks `vite dev` and a Nitro dev server, so a Cloudflare Worker, which has no `NODE_ENV`, still limits requests. Set `rateLimit.enabled` to choose yourself.
- The client IP is the address the host reports: `cf-connecting-ip` on Cloudflare, `X-Forwarded-For` as Vercel sets it, `x-nf-client-connection-ip` on Netlify, and the peer address on Node, Bun, and Deno. On Deno Deploy the peer can be the edge server. Auth ignores a client's `X-Forwarded-For`. On the Node host behind your own proxy, set [`vitehub({ trustProxy: true })`](/docs/hosts/node-self-hosted#run-behind-a-reverse-proxy) to use the last `X-Forwarded-For` value, which the proxy adds. To read other headers, set `advanced.ipAddress.ipAddressHeaders`.
- With [`authDatabase()`](#keep-users-in-the-app-database), counters live in the `rate_limit` table, shared by every instance and every per-request Auth. With `secondaryStorage`, they live in that store. Otherwise they live in process memory. Set `rateLimit.storage` or `rateLimit.customStorage` to choose yourself.

Auth passes the address in the `x-vitehub-client-address` header and removes any value a client sends. `auth.api` calls skip the limiter. An `auth.api` call with only `headers` has no client IP, so its sessions have an empty `session.ipAddress`.

A manual host that turns requests into plain Web `Request` objects must call the `createAuthHandler()` handler as `handler(request, { clientAddress })` with the host's peer address. Without it, these requests share one rate-limit bucket with no address. See [Mount a server handler](/docs/hosts/node-self-hosted#mount-a-server-handler).

## Give the first admin role

An app needs one admin before anyone can manage roles. Pick one way to make the first admin. All three need Better Auth's `admin()` plugin in `plugins`, or Auth fails with `AUTH_C0051`.

- [The first user](#make-the-first-user-admin) is the admin. Use it when the first person to sign in is the owner.
- [`VITEHUB_ADMINS`](#grant-admin-on-every-sign-in) lists the admin accounts. Use it on a public host, and to recover an app that has no admin.
- [A claim code](#claim-the-admin-role-with-a-code) is for an app with no verified identity to list.

Better Auth stores the role in `user.role`. A signed-in admin changes roles in the [Auth Console](/docs/auth/console#app-roles). Auth does not let you remove the admin role from the last admin, or delete the last admin. The change fails with `AUTH_LAST_ADMIN_PROTECTED`. Give the role to another user first. This check is off when `admin({ adminUserIds })` names admins.

### Make the first user admin

Set `firstUserAdmin: true` in `defineAuth()` (with `plugins: [admin()]`) to give the admin role to the first user of an empty Auth database. The option is off by default, so a fresh preview or test database does not give the role to the first sign-up. When it is on, Auth gives the role once for each database. A later sign-up never gets the role. Anonymous users do not count.

Anyone who can sign up can be the first user. On a public host, set [`VITEHUB_MEMBERS`](#choose-who-can-sign-in) or `VITEHUB_ADMINS` before the first deploy. The option does nothing when `VITEHUB_ADMINS`, `VITEHUB_ADMIN_CLAIM`, or `admin({ adminUserIds })` names the admins. The Auth Console lists the rule in its access notes.

### Grant admin on every sign-in

Set `VITEHUB_ADMINS` to the social accounts and verified emails that get the admin role, separated by commas. An account entry is `<provider>:<account id>`, the pair that Better Auth stores in the `account` table:

```bash [Terminal]
VITEHUB_ADMINS=github:22072217,ada@example.com pnpm dev
```

A GitHub entry uses the numeric account id, because someone can rename a login and someone else can take the old one. Find it with `gh api users/<login> --jq .id`.

When a listed account signs in, or is linked to a user, the user gets the first role of `admin({ adminRoles })`, `admin` by default. The role replaces the default role of `admin()` and joins the user's other roles. An entry added later works on the account's next sign-in. Removing an entry does not remove the role: an admin changes it in the Auth Console, which shows the rule in its access notes.

On Cloudflare, Vercel, Netlify, and Deno, store it as a host variable or secret, for example `pnpm exec wrangler secret put VITEHUB_ADMINS`. It also recovers an app that has users and no admin: set it, sign in with the listed account, then remove it. The role stays.

An email entry, such as `ada@example.com`, matches only a verified email. An email and password sign-up does not prove that the person owns the email, so the user gets the role when they open the verification link of [`emailVerification`](https://www.better-auth.com/docs/concepts/email#email-verification), or sign in with a provider that verified the email. Write the email without a prefix: `email:ada@example.com` fails with `AUTH_C0058`.

### Claim the admin role with a code

An app with only email and password sign-in and no email verification has no account or verified email to list. Create a one-time claim code instead:

```bash [Terminal]
$ vitehub auth claim
Claim code: 7KQF-2M9D-XW4P-R8TB
This is the only time the code is shown. Keep it private.

Set this variable on the host, for example as a Worker secret:
VITEHUB_ADMIN_CLAIM=sha256:3f9a...
```

Set `VITEHUB_ADMIN_CLAIM` to the printed value. The host stores only the SHA-256 of the code. Then sign in to the app, and send the code to the claim route below, for example from your own admin page. The first signed-in user who enters it gets the admin role, and the code stops working. A database row in the `verification` table marks the use, so two instances cannot both accept the code. Better Auth's rate limit allows five tries a minute.

The routes are `GET <auth base>/vitehub/admin-claim/status`, which answers `{ "available": true }` until the code is used, and `POST <auth base>/vitehub/admin-claim` with `{ "code": "..." }`. Both need a session. A wrong code answers `403` and a used code `409`. Run `vitehub auth claim --json` for the code and value as JSON. A value that is not `sha256:` and 64 hex characters fails with `AUTH_C0059`.

Set `adminClaim: false` on another Auth Definition to make it ignore the host's claim value.

With a claim code set, Auth sets `verification.storeInDatabase: true`, including when sessions use `secondaryStorage`. Claim markers use only the database, so a secondary-storage outage cannot block reservation recovery. A failed role grant releases the reservation so the code can be tried again.

## Choose who can sign in

Two settings decide who can sign up. The sign-up mode says whether a new person needs an invitation. `VITEHUB_MEMBERS` says who is allowed at all.

### Choose the sign-up mode

Set `signUpMode: "open"` in `defineAuth()` to keep sign-ups open in every environment. Auth hides the Console setting and still checks `VITEHUB_MEMBERS`.

Omit the option or set `signUpMode: "console"` to let admins control sign-ups. An admin picks the mode in the [Auth Console](/docs/auth/console), under Users, with the Sign-ups select:

- **Invitation only** is the default. A new person can sign up only with a pending, unexpired team invitation for the email that the sign-in provider verified. This needs Better Auth's `organization()` plugin.
- **Anyone** lets in every person that `VITEHUB_MEMBERS` allows, or everyone when it is not set.

Auth stores the mode in its database, so no environment variable sets it. The mode checks only new users. Existing users keep signing in. These people always get in: the first user of an empty database, anonymous users, and the accounts and verified emails in `VITEHUB_ADMINS`.

An email that the provider did not verify, such as one from an email and password sign-up, matches no invitation. An app without `organization()` has no invitations, so it needs Anyone. By default, every signed-in user can create a team and invite people, so limit who can invite in `organization()` when that is too wide. Auth gates sign-ups only when it has a database and Better Auth's `admin()` plugin, because only an admin can change the mode. Without them, anyone that `VITEHUB_MEMBERS` allows can sign up. It keeps the mode in the `verification` table, so it sets `verification.storeInDatabase: true`, including when sessions use `secondaryStorage`. Add the table to such an app before you upgrade.

When the invitation rule blocks an email and password sign-up, Auth returns `403` with `AUTH_SIGN_UP_INVITATION_REQUIRED`, even when the app requires email verification.

### Limit who can sign up

By default, `VITEHUB_MEMBERS` is not set and it lets in everyone that the sign-up mode allows. Set it to let only some people sign up and sign in. Separate the entries with commas:

```bash [Terminal]
VITEHUB_MEMBERS=github:22072217,ada@example.com,@acme.com,github-org:acme pnpm dev
```

| Entry | Who it lets in |
| --- | --- |
| `<provider>:<account id>`, such as `github:22072217` | The user with this linked account. Write it as in `VITEHUB_ADMINS`. |
| `ada@example.com` | The user with this email, when the sign-in provider verified it. |
| `@acme.com` | Users with a verified email at this domain. Subdomains do not match. |
| `github-org:acme` | Active members of this GitHub organization. Auth adds the `read:org` scope to the GitHub provider. |

The accounts and verified emails in `VITEHUB_ADMINS` and users with the admin role of `admin()` can always sign in.

- Auth refuses to create a user that no entry lets in, so a refused sign-up leaves no row. A refused request answers `403` with the code [`AUTH_NOT_MEMBER`](/docs/auth/diagnostics/auth_not_member). An OAuth sign-in redirects to its `errorCallbackURL` with `?error=AUTH_NOT_MEMBER`.
- An email that is not verified does not count. With email and password sign-in, turn on `emailAndPassword.requireEmailVerification`, so the person signs in after they open the link.
- A person you remove from the list cannot sign in again, and loses a running session within five minutes, or the `recheck` of `access.policy`. MCP access tokens stop working too. It works like [`access.policy`](/docs/auth/server-api#decide-who-can-stay-signed-in), and both must allow the user.
- When GitHub cannot answer the membership check, Auth refuses a sign-in with `AUTH_GITHUB_UNAVAILABLE` and keeps a running session.
- For a request with a user id but no session, such as an upload link, call [`checkAuthMember()`](/docs/auth/server-api#check-a-member-without-a-session).
- Auth must store sessions to end them. With `stateless()`, Auth fails with `AUTH_MEMBERS_SESSION_STORE_REQUIRED`. An invalid entry fails with `AUTH_MEMBERS_ENTRY_INVALID`.

On Cloudflare, store it as a Worker variable or secret, for example `pnpm exec wrangler secret put VITEHUB_MEMBERS`. The Auth Console shows the list in its access notes, with the number of emails in place of the emails.

## Sign in through a trusted proxy

A reverse proxy can sign people in before the request reaches the app, such as oauth2-proxy, Cloudflare Access, or Tailscale Serve. The proxy sends the person's identity, or a credential for it, in a request header. `forwardAuth()` turns that header into a Better Auth session.

Anyone who reaches the app without the proxy can send the same header. So Auth trusts the header only when your `verify` function proves it and returns the identity. This example proves the GitHub token that oauth2-proxy forwards with `--pass-access-token`, by asking GitHub who owns it:

```ts [server/auth.ts]
import { defineAuth } from 'vite-hub/auth'
import { forwardAuth } from 'vite-hub/auth/forward'

interface GitHubUser {
  id: number
  login: string
  name: string | null
  email: string | null
  avatar_url: string
}

export default defineAuth({
  plugins: [
    forwardAuth({
      header: 'x-auth-request-access-token',
      verify: async ({ value }) => {
        const response = await fetch('https://api.github.com/user', {
          headers: { authorization: `Bearer ${value}`, 'user-agent': 'acme' },
        })
        if (!response.ok) return null
        const user: GitHubUser = await response.json()
        return {
          providerId: 'github',
          accountId: String(user.id),
          email: user.email ?? `${user.id}+${user.login}@users.noreply.github.com`,
          emailVerified: user.email !== null,
          name: user.name ?? user.login,
          image: user.avatar_url,
          accessToken: value,
        }
      },
    }),
  ],
})
```

| `verify` | Result |
| --- | --- |
| Returns an identity | The request uses a session of that identity. Auth signs it in the first time, as a Better Auth account with `providerId` and `accountId`, and sets the session cookie. |
| Returns `null` | Auth ignores the header. The request keeps the session of its cookie, or stays signed out. |
| Throws | The request fails. |

- Prove the header with a credential: call the provider with the token, check the signature of a JWT such as Cloudflare Access's `cf-access-jwt-assertion`, or compare a secret header that only the proxy adds.
- Auth calls `verify` on each Better Auth request with the header, which includes every guard and `getSession()` call. Cache a slow check inside `verify`, keyed by the credential.
- The first sign-in follows Better Auth's account linking: an existing user with the same email gets the account only when `emailVerified` is `true`.
- When Better Auth refuses an identity that `verify` returned, Auth calls `onRefused({ code, identity, headers, request })`. `code` is one of `forwardAuthRefusalCodes`, such as `account_not_linked` for an existing user whose email the identity does not prove, or `email_not_verified` for a provider with `requireEmailVerification`. A refusal that Better Auth returns leaves the request signed out. A client error that it throws, such as the `403` of `user.validateUserInfo` or an `APIError` from a session hook, gets `code: "denied"` with the error in `error`, and the request still answers with it. Database errors and other server errors are not refusals. Auth calls `onRefused` on each such request, before the response, and a thrown error fails the request.
- [Auth events](/docs/auth/events) record the sign-up and the session that `forwardAuth()` creates with method `forward`. Another sign-in on the same request, such as `/sign-in/email`, keeps its own method.
- `accessToken` is stored on the account, so server code can use it, for example with [`checkGitHubOrgMember()`](/docs/auth/server-api#github-organization-membership).
- Signing out ends the Better Auth session, but the proxy still sends the header, so the next request signs in again. End the proxy session too, such as oauth2-proxy's `/oauth2/sign_out`.
- When the proxy is the only way in, turn off the other sign-in endpoints with Better Auth's `disabledPaths`.

## Sign MCP clients in

An app with its own MCP server, such as `/mcp`, can use Better Auth as its OAuth 2.1 authorization server. An MCP client such as Claude Code, Codex, or Cursor then registers itself, opens the browser once, and sends a bearer token.

With `server/auth.ts` and `vitehub({ mcp: true })`, the [app MCP server](/docs/mcp/configure#sign-in-with-mcp-oauth) checks the token and answers the discovery documents for you. Add `mcpOAuth()` below. The other helpers are for an MCP server that you write yourself.

Install `@better-auth/oauth-provider` at the same version as ViteHub's `better-auth`, then add `mcpOAuth()`. It returns `jwt()`, `oauthProvider()`, and a registration guard:

```ts [server/auth.ts]
import { defineAuth } from 'vite-hub/auth'
import { authDatabase } from 'vite-hub/auth/database'
import { mcpOAuth } from 'vite-hub/auth/mcp'

export default defineAuth(({ requestOrigin }) => ({
  baseURL: requestOrigin,
  database: authDatabase(),
  plugins: [...mcpOAuth({ resource: `${requestOrigin}/mcp`, loginPage: '/oauth' })],
}))
```

| Option | Default | Use |
| --- | --- | --- |
| `resource` | required | The absolute URL of the MCP endpoint, or a list. Tokens name it as their audience. |
| `loginPage` | required | The page where a signed-out person signs in. |
| `consentPage` | `loginPage` | The page where a signed-in person allows or denies the client. |
| `scopes` | none | Scopes in addition to `openid`, `profile`, `email`, and `offline_access`. |
| `issuer` | the Better Auth base URL | The `iss` of the tokens, such as `https://app.example.com/api/auth`. |
| `registration.maxBytes` | 16 KiB | The largest client registration body. |
| `provider` | none | Other `oauthProvider()` options, such as `codeExpiresIn`. They override the defaults. |

Registration is open to anyone, as MCP clients expect, so `mcpOAuth()` limits it:

- A body over `registration.maxBytes` gets `413` before Better Auth parses it.
- No redirect URI or more than 5, a field over 2048 characters, a list over 10 entries, or a `client_name` over 160 characters gets `400` with `invalid_client_metadata`.
- A client with no `application_type` and only loopback or private-use redirects, like Claude Code, Codex, and Cursor, counts as a native client.
- Better Auth's limiter allows 5 registrations per minute per client IP. [Rate limiting](#rate-limiting) says when it is on and where it keeps counters.

With a Better Auth `secondaryStorage` adapter, also set `session: { storeSessionInDatabase: true }`. OAuth Provider needs database sessions with secondary storage, also when `rateLimit.storage` is `secondary-storage`.

These helpers support only bearer tokens. Registration with `dpop_bound_access_tokens: true` gets `400 invalid_client_metadata`, and `verifyMcpRequest()` rejects DPoP-bound tokens even when sent as bearer tokens.

The plugins keep keys, clients, and tokens in the `jwks` and `oauth*` tables, which `authDatabase()` includes.

Better Auth sends a signed-out person to `loginPage`, and a signed-in person to `consentPage`. Both pages get a signed query:

1. Better Auth sends the person to your page with a signed query: the parameters named by `ba_param`, plus `sig`.
2. Send those parameters back unchanged, in order, as `oauth_query` in the sign-in request body, such as `/api/auth/sign-in/email`. The response has the `url` of the next step.
3. The signed-in person comes back to the consent page. Show the client name from `/api/auth/oauth2/public-client?client_id=…`, and send `{ accept, oauth_query }` to `/api/auth/oauth2/consent`.
4. Go to the `url` in its response.

Better Auth's `oauthProviderClient()` adds `oauth_query` to client requests for you.

### Serve discovery at the origin root

MCP clients look for metadata at the origin root, but Better Auth serves issuer metadata only below its base path. `serveMcpOAuthDiscovery(request)` answers `/.well-known/oauth-protected-resource/mcp` (RFC 9728) for each resource, and `/.well-known/oauth-authorization-server/api/auth` and `/.well-known/openid-configuration/api/auth` for the issuer. The bare paths answer too. Other paths return `undefined`:

```ts [server/middleware/mcp-oauth.ts]
import { defineHandler } from 'vite-hub/server'
import { serveMcpOAuthDiscovery } from 'vite-hub/auth/mcp'

export default defineHandler(event => serveMcpOAuthDiscovery(event.req, {
  resourceName: 'My app',
  resourceDocumentation: 'https://app.example.com/docs/agents',
}))
```

`resourceName` is the name a client shows before sign-in. Every document allows any origin with CORS, and an `OPTIONS` preflight gets `204`, so MCP clients that run in a browser, such as the MCP Inspector, can read them. With the Console on, the Console answers its own resource and issuer first and leaves the others.

### Check the token of an MCP request

`verifyMcpRequest(request)` returns `[error, caller]`. `caller` has the `user`, approved `scopes`, `clientId`, and the registered `clientName`, such as `Claude Code`:

```ts [server/routes/mcp.ts]
import { verifyMcpRequest } from 'vite-hub/auth/mcp'

export default {
  async fetch(request: Request) {
    const [error, caller] = await verifyMcpRequest(request)
    if (error) {
      return new Response(null, {
        status: 401,
        headers: { 'WWW-Authenticate': `Bearer resource_metadata="${new URL('/.well-known/oauth-protected-resource/mcp', request.url)}"${error.code === 'AUTH_MCP_TOKEN_INVALID' ? ', error="invalid_token"' : ''}` },
      })
    }
    return Response.json({ client: caller.clientName })
  },
}
```

It reads only the request URL and headers, so a Fetchable route's Request, H3's `event.req` or any value with `url` and `headers` works, and the body stays for the MCP handler. It takes the signing keys from the Auth in the same process, with no call to the authorization server, and checks:

- The signature, against the algorithms of those keys, plus the issuer, the audience, and the expiry with 30 seconds of tolerance.
- The user, read again by the `sub` claim, so a deleted or banned person loses access while the token is still valid. With [`access.policy`](/docs/auth/server-api#decide-who-can-stay-signed-in), `allow` must also accept the user.
- The OAuth client, which must still exist and be enabled.
- The session, when the token names one in `sid`. It must still exist and be unexpired, so sign-out ends access. A token with the `offline_access` scope skips this: the person allowed access while signed out, and the client keeps it until its refresh token expires or the client is disabled or deleted.

A token opens only the resource at the request's origin and path. With [`advanced.trustedProxyHeaders`](#behind-a-proxy-that-ends-tls), the origin is the forwarded one, for this check and for `serveMcpOAuthDiscovery()`, as for `requireCaller()`. To accept it on the app API too, call [`requireCaller(event)`](/docs/auth/server-api#tell-a-person-from-an-agent) there: it accepts a session or a token. `resource` takes one resource or a list. Errors are `AUTH_MCP_TOKEN_MISSING` and `AUTH_MCP_TOKEN_INVALID`. See [Limits and errors](/docs/auth/limits-and-errors#auth_mcp_token_missing).

### Delete abandoned registrations

A client that registered but never finished sign-in stays in `oauthClient`. `deleteUnusedMcpClients()` deletes clients older than one day with no consent, access token, or refresh token, and returns `[error, { deleted }]`. Run it from a [Schedule](/docs/schedule):

```ts [server/schedules/oauth-cleanup.ts]
import { defineSchedule } from 'vite-hub/schedule'
import { deleteUnusedMcpClients } from 'vite-hub/auth/mcp'

export default defineSchedule({
  cron: '0 3 * * *',
  async run() {
    const [error, result] = await deleteUnusedMcpClients()
    if (error) throw error
    console.log(`Deleted ${result.deleted} unused MCP clients`)
  },
})
```

`olderThan` sets the age in milliseconds. `limit` sets the maximum number of unused clients one call deletes, 500 by default.

Cleanup reads 450 clients per page. To limit work on a host with a query cap, set `maxPages`. If the result includes a `cursor`, save it and pass it as `cursor` on the next run. Clear the saved cursor when the result has none.

## Storage adapters

`database` and `secondaryStorage` take Better Auth adapters only.

- In a static Definition, `database` takes only [`authDatabase()`](#keep-users-in-the-app-database) or `"memory"`. `authDatabase('auth')` uses the Named Database `auth`.
- `"memory"` keeps users and sessions in the memory of one server process. A restart removes them, and a second instance does not see them.
- Without `database` or `preset`, Auth uses memory only on a development server. A production build fails with `AUTH_C0063`. When the Auth Vite plugin did not build the server code, Auth reads `NODE_ENV`: only `development` and `test` count as a development server, and the first Auth request of any other server fails with `AUTH_C0063`.
- Return another Better Auth `database` adapter, or a `secondaryStorage` adapter, from the Definition callback.

`true`, `{ name }`, and `{ store }` do not create storage. Auth rejects them at build time (`AUTH_C0014`, `AUTH_C0017`), when the Definition loads (`AUTH_C0021`, `AUTH_C0024`), and when a callback returns them (`AUTH_C0061`, `AUTH_C0062`).

## Vite Integration options

`server/auth.ts` turns Auth on. `auth` in the ViteHub options takes only a boolean: `false` turns the Auth integration off.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: { auth: false },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [vitehub({ auth: false })],
})
```
:::
::
