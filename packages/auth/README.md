# @vite-hub/auth

<p>
  <a href="https://vitehub.dev"><img alt="ViteHub" src="https://img.shields.io/static/v1?label=ViteHub&amp;message=vitehub.dev&amp;color=blue"></a>
  <img alt="TypeScript" src="https://img.shields.io/static/v1?label=TypeScript&amp;message=ready&amp;color=blue">
  <img alt="Better Auth" src="https://img.shields.io/static/v1?label=Better+Auth&amp;message=powered&amp;color=blue">
  <img alt="Vite" src="https://img.shields.io/static/v1?label=Vite&amp;message=discovery&amp;color=blue">
</p>

`@vite-hub/auth` defines one server-owned Auth Definition and turns it into a Better Auth server for ViteHub apps.

Apps turn Auth on with `vitehub({ auth: true })`. Better Auth still owns providers, client plugins, adapters, and sign-in UI. `@vite-hub/auth/vite` exports `hubAuth()`, the plugin that `vitehub({ auth })` adds. It is for `vitehub()` and library authors. An app that adds it to `plugins` gets Doctor rule [VHUB0040](https://vitehub.dev/docs/reference/doctor-rules#vhub0040).

## Install

```sh
pnpm add vite-hub @vite-hub/auth better-auth @better-auth/drizzle-adapter drizzle-orm@1.0.0-rc.6 nitro
pnpm add -D vite
```

`authDatabase()` uses the Relations v2 adapter from the app's `@better-auth/drizzle-adapter` peer. Install it at the same version as `better-auth` and upgrade them together. This does not guarantee that the app's adapter and Better Auth's internal dependency resolve to the same instance.

## First local session

```ts
// server/auth.ts
import { defineAuth } from "@vite-hub/auth";

export default defineAuth({
  appName: "My app",
  emailAndPassword: { enabled: true },
});
```

```ts
// vite.config.ts
import { vitehub } from "vite-hub";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [vitehub({ auth: true })],
});
```

Start the Vite Development Server, then create a local session through the mounted Better Auth route:

```sh
pnpm vite
```

```sh
curl -i http://localhost:5173/api/auth/sign-up/email \
  -H 'content-type: application/json' \
  --data '{"name":"Local User","email":"local@example.com","password":"passwordpassword"}'
```

Successful output has status `200`, a `better-auth.session_token` cookie, and the new user's email. Auth discovers `server/auth.ts` and generates the Nitro route handler for `/api/auth/**`. Nitro serves it in development and in production builds.

This default proves discovery and the session route locally. Without `database`, a development server keeps users and sessions in the memory of its process, so a user who signs up can sign in until the process restarts. A production build without `database` or `preset` fails with `AUTH_C0063`. Use `authDatabase()` to keep users across restarts and replicas, or the `stateless()` preset for social sign-in without a database. Set `database: "memory"` only when one server process may lose its users when it restarts.

## Keep users in the app Database

```ts
// server/auth.ts
import { admin } from "better-auth/plugins";
import { defineAuth } from "@vite-hub/auth";
import { authDatabase } from "@vite-hub/auth/database";

export default defineAuth({
  database: authDatabase(),
  emailAndPassword: { enabled: true },
  plugins: [admin()],
});
```

```bash
pnpm add @vite-hub/database
pnpm add -D drizzle-kit@1.0.0-rc.6
pnpm vitehub database generate
pnpm vitehub database migrate
```

`authDatabase()` turns the Database on in `vitehub()`, as Connections does, so the app does not set `database`. `database: false` with `authDatabase()` fails the build with `AUTH_DATABASE_DISABLED`. `@vite-hub/database` stores the tables, and Drizzle Kit writes their migration. On Cloudflare, give the Database a D1 id with a Definition such as `server/databases/default.ts` = `defineDatabase({ cloudflare: { databaseId, databaseName }, schema: {} })`, or run `vitehub provision run --host cloudflare`.

`authDatabase(name = "default")` is a Better Auth adapter for a `@vite-hub/database` Database. It uses the Drizzle client of each request and picks the SQLite or Postgres provider from it. The Auth Vite plugin reads the call from the Definition, so write it inline, in the object or in the object that the callback returns. The plugin then contributes the Better Auth tables to that Database through `vitehub.databases`: the core tables, the `admin()` fields when the Definition calls `admin()`, the `jwks` and `oauth*` tables that `mcpOAuth()` needs, the `organization`, `member`, and `invitation` tables and `session.activeOrganizationId` for `organization()`, the `passkey` table for `passkey()` from `@better-auth/passkey`, and the `rate_limit` table where Better Auth's limiter keeps its counters, in the dialect of the target Database (`@vite-hub/auth/schema` exports `authSqliteSchema` and `authPostgresSchema`). It also contributes their Drizzle relations, `authSqliteRelations` and `authPostgresRelations`, so `db.query` and Better Auth `advanced.database.joins` work on the tables. Each table has a relation to each table that it references and the reverse relation, with the names that Better Auth reads, such as `session.user` and `user.sessions`. With `advanced.database.joins`, the adapter fails with `AUTH_C0056` when the Database lacks one of these relations, for example because an additional field has its name. On SQLite, the JSON and array columns also read the values that the classic Better Auth Drizzle adapter wrote as JSON text. `vitehub database generate` writes their migration, and `vitehub inspect definitions --kind database` lists them. Without the tables, the adapter fails with `AUTH_R0019`.

For `organization()`, `teams.enabled` adds `team`, `teamMember`, `session.activeTeamId`, and `invitation.teamId`. The `dynamicAccessControl.enabled` option adds `organizationRole`. Auth includes the schema for a runtime flag and skips it for a literal `false`.

The plugin also adds columns for `additionalFields` on `user`, `session`, `account`, and `verification`, plus tables and columns for `admin()`, `twoFactor()`, `username()`, `anonymous()`, `phoneNumber()`, `lastLoginMethod({ storeInDatabase: true })`, `apiKey()` (`@better-auth/api-key`), and `stripe()` (`@better-auth/stripe`) when imported and called in the Definition module or a relative / `#layers/<name>/` import. Project plugins add their static `schema` fields to any table that Auth generates, including `organization` and the tables of enabled plugins. Declare other tables in the Database Definition. During generation, Auth checks their Drizzle keys for `id` and each field the plugin declares. Missing keys fail with `AUTH_PLUGIN_FIELD_NOT_IN_SCHEMA`. Unreadable project plugins fail with `AUTH_PLUGIN_SCHEMA_UNREADABLE`, and overriding a Nuxt layer Definition without keeping its tables and columns fails with `AUTH_LAYER_DEFINITION_REPLACED`. Generated schemas write to `.vitehub/auth/schema.ts` via `createAuthSqliteSchema()` or `createAuthPostgresSchema()`. Write `additionalFields` inline with a literal `type` or fail with `AUTH_C0055`. For existing SQLite tables, the plugin reads the latest migration snapshot so `createAuthSqliteSchema(options, existing)` preserves defaults, unique keys, indexes, and foreign keys without rebuilding tables. Before opening the Database, the adapter verifies every required table and column and fails with `AUTH_C0056` on missing items or remapped models/fields.

The tables have text IDs by default. With `advanced.database.generateId: "uuid"` written inline in the Definition, the plugin passes `generateId: "uuid"` to `createAuthPostgresSchema()`: on Postgres each `id` is `uuid` with a `gen_random_uuid()` default, each column that references an `id` is `uuid`, and the database makes the ID. SQLite has no uuid type, so its columns stay text and Better Auth makes the UUID. `serial` and `false` fail with `AUTH_C0053`, and so does a Postgres Database whose ID columns do not match the `generateId` of the running options. For a foreign key to a `uuid` ID, use a `uuid` column that references the generated `authPostgresSchema` table.

Use `useDatabase().schema` to query the generated plugin tables and your `additionalFields`. The generated SQLite column types also reflect the migration snapshot's nullability and defaults. `authSqliteSchema` and `authPostgresSchema` give you the table objects that Auth contributes. Use them for foreign keys and for Drizzle relations to tables such as `user` and `organization`: `defineRelationsPart({ user: authSqliteSchema.user, order }, r => ({ order: { user: r.one.user({ from: r.order.userId, to: r.user.id }) } }))`.

## Delete an account

```ts
// server/auth.ts
import { defineAuth } from "@vite-hub/auth";
import { authDatabase } from "@vite-hub/auth/database";

export default defineAuth({
  database: authDatabase(),
  emailAndPassword: { enabled: true },
  deleteAccount: true,
});
```

`deleteAccount` turns on Better Auth `deleteUser`. Use stored Auth without `stateless()` or `session.cookieCache.enabled` so existing sessions can be revoked. Before Better Auth deletes the user, Auth deletes the user's Comments messages and Forms submissions in that app, then rows in Better Auth tables that reference the user, such as passkeys and MCP tokens, even without foreign keys. To delete database-backed API keys, list only the configurations that reference users in `deleteAccount.userApiKeyConfigIds`. Use `"default"` for an unnamed user-owned configuration. Unlisted configurations are left alone.

Pass `deleteAccount: { beforeDelete }` to delete the app's own rows first, or throw an `APIError` there to keep the account. When a primitive fails, Auth keeps the account and fails with `AUTH_DELETE_ACCOUNT_FAILED`. Better Auth `user.deleteUser` fails with `AUTH_DELETE_USER_UNSUPPORTED`.

## First admin

`defineAuth({ firstUserAdmin: true })` gives the admin role of Better Auth's `admin()` plugin to the first user of an empty Auth database, once. It is off by default, and it does nothing when `VITEHUB_ADMINS`, `VITEHUB_ADMIN_CLAIM`, or `admin({ adminUserIds })` names the admins. Auth refuses to remove the admin role from the last admin, or to delete that user, with `AUTH_LAST_ADMIN_PROTECTED`.

`VITEHUB_ADMINS` is a comma-separated list of social accounts, each `<provider>:<account id>`, such as `github:22072217`, and emails, such as `ada@example.com`. When a listed account signs in or is linked, or a user with a listed email signs in or verifies it, the user gets the first `adminRoles` entry of Better Auth's `admin()` plugin (`admin` by default), in place of the default role. Removing an entry does not remove the role. Without `admin()`, Auth fails with `AUTH_C0051`. The Auth Console lists the rule in its access notes. An email entry matches only a verified email (`user.emailVerified`), so a password sign-up with the admin's email gets no role until the person opens the verification link. A prefixed email, such as `email:ada@example.com`, fails with `AUTH_C0058`.

For an app without social sign-in or email verification, `vitehub auth claim` prints a one-time code and the `VITEHUB_ADMIN_CLAIM` value (its SHA-256) to set on the host. The first signed-in user who sends it to `POST <auth base>/vitehub/admin-claim` gets the admin role. A row in the `verification` table marks the code as used. A malformed value fails with `AUTH_C0059`.

Set `adminClaim: false` on another Auth Definition to make it ignore the host's claim value.

With a claim code set, Auth sets `verification.storeInDatabase: true`, including when sessions use `secondaryStorage`. Claim markers use only the database, so a secondary-storage outage cannot block reservation recovery. A failed role grant releases the reservation so the code can be tried again.

## Sign-up mode

Set `signUpMode: "open"` in `defineAuth()` to keep sign-ups open in every environment. Auth hides the Console setting and still checks `VITEHUB_MEMBERS`.

Omit the option or set `signUpMode: "console"` to let admins control sign-ups. An admin chooses who may sign up in the Auth Console, under Users. **Invitation only** is the default: a new person needs a pending team invitation (Better Auth `organization()`) for the email that the provider verified. **Anyone** lets in every person that `VITEHUB_MEMBERS` allows. Auth stores the mode in its database. It checks only new users, and the first user of an empty database, anonymous users, and `VITEHUB_ADMINS` always get in. An app without `organization()` has no invitations, so it needs Anyone. Auth gates sign-ups only with a database and `admin()`, because only an admin can change the mode. In Console mode, an admin must pick Anyone to open sign-ups.

## Members

`VITEHUB_MEMBERS` lets only some people sign up and sign in, in both sign-up modes. It is a comma-separated list of entries: `<provider>:<account id>` (such as `github:22072217`), an email, `@<domain>`, or `github-org:<organization>`. Email and domain entries match only an email that the provider verified. An organization entry adds the `read:org` scope to the GitHub provider and checks the membership with `checkGitHubOrgMember()`. The accounts and verified emails in `VITEHUB_ADMINS` and users with the admin role always get in.

Auth refuses to create a user that no entry lets in, and refuses each new session. A refusal answers `403` with `AUTH_NOT_MEMBER`, or an OAuth redirect with `?error=AUTH_NOT_MEMBER`. The list runs in the same plugin as `access.policy`, so a removed person loses a running session within five minutes and their MCP access tokens stop working. It needs stored sessions (`AUTH_MEMBERS_SESSION_STORE_REQUIRED`). An invalid entry fails with `AUTH_MEMBERS_ENTRY_INVALID`. The Auth Console lists the entries in its access notes, with the number of emails in place of the emails.

`checkAuthMember(userId, event?)` from `@vite-hub/auth/server` runs the same rules for code that has a user id but no session, such as an upload ticket. It returns `[undefined, undefined]` for a member or when the variable is not set, `AUTH_NOT_MEMBER` for a refused or unknown user, and `AUTH_GITHUB_UNAVAILABLE` when GitHub cannot answer. A confirmed organization membership is reused for five minutes.

`hasAuthMembers(context)` from the same entry tells whether an Auth context applies `VITEHUB_MEMBERS`. In a route, pass `await useAuth(request).$context`. In a Better Auth hook, pass `ctx.context`.

## Sessions without a database

`stateless()` keeps each session in an encrypted cookie. Sessions survive restarts and work across replicas and Workers when every instance uses the same secret.

```ts
// server/auth.ts
import { defineAuth } from "@vite-hub/auth";
import { stateless } from "@vite-hub/auth/presets";

export default defineAuth(({ env, requestOrigin }) => ({
  baseURL: requestOrigin,
  preset: stateless({ maxAge: "7d" }),
  socialProviders: {
    github: {
      clientId: env.auth.github.clientId,
      clientSecret: env.auth.github.clientSecret.unseal(),
    },
  },
}));
```

The preset sets `session.expiresIn`, `session.cookieCache` (`strategy: "jwe"`, `refreshCache: true`), `account.storeStateStrategy: "cookie"`, and `account.storeAccountCookie: true`. `maxAge` is seconds or a duration such as `"12h"` or `"7d"`, and defaults to 7 days. The session ends `maxAge` after sign-in. `user.id` is the first 32 hex digits of SHA-256 over the provider ID and the provider account ID, so the same provider account keeps its ID across sign-ins, instances, and restarts, and `github` account 1 differs from `discord` account 1. The preset sets it through `user.validateUserInfo` and `databaseHooks.user.create.before`, after your own hooks run. You cannot revoke one session; change `session.cookieCache.version` or rotate the secret to sign out every user.

`preset` is a ViteHub option, so Auth checks the other options against it. `database` (`AUTH_C0044`), `secondaryStorage` (`AUTH_C0045`), `emailAndPassword.enabled` (`AUTH_C0046`), plugins that store data such as `jwt()` or `magicLink()` (`AUTH_C0047`), and options that the preset sets (`AUTH_C0048`) fail when the Definition is defined or resolved.

For host routes that need runtime secrets, provider credentials, request-derived origins, or route guarding, keep that policy in the Auth Definition.

```ts
// vite.config.ts
import { env } from "@vite-hub/env/vite";
import { vitehub } from "vite-hub";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [vitehub({
    auth: true,
    env: {
      server: {
        auth: {
          github: {
            clientId: env({ source: env.source("GITHUB_CLIENT_ID") }),
            clientSecret: env({ secret: true, source: env.source("GITHUB_CLIENT_SECRET") }),
          },
          secret: env({ secret: true, source: env.source("BETTER_AUTH_SECRET") }),
        },
      },
    },
  })],
});
```

```ts
// server/auth.ts
import { defineAuth } from "@vite-hub/auth";

export default defineAuth(({ env, requestOrigin }) => ({
  appName: "My app",
  baseURL: requestOrigin,
  secret: env.auth.secret.unseal(),
  access: {
    routes: ["/app", "/app/**"],
    signIn: {
      provider: "github",
      errorCallbackURL: "/app?auth_error=github",
    },
    afterSignIn: "/app",
  },
  socialProviders: {
    github: {
      clientId: env.auth.github.clientId,
      clientSecret: env.auth.github.clientSecret.unseal(),
    },
  },
}));
```

When `@vite-hub/env` is installed, the Auth Definition callback receives the typed server env. It also receives `requestOrigin`, so same-origin apps do not need a separate auth URL environment variable.

Behind a proxy that ends TLS, set Better Auth's `advanced.trustedProxyHeaders: true`. `requestOrigin`, the default `baseURL`, and the `Origin` check then use the first `X-Forwarded-Proto` and `X-Forwarded-Host` values. Set it only when a proxy you run sets these headers. It does not change the client IP of the rate limiter and `session.ipAddress`: on the Node host behind your own proxy, set `vitehub({ trustProxy: true })` for that. Proxy trust uses the options of the Definition, or the object that its callback returns.

By default, each Auth request or route guard runs its Definition callback once, then once more with the forwarded origin if the effective options trust proxy headers and that origin differs. If the second run disables trust, Auth keeps the request URL's origin and disables proxy trust. The guard uses the same resolved options for session lookup, route authorization, and automatic provider sign-in. A later request resolves fresh options. Requests with equal resolved options share one Better Auth instance. Plain values compare by value. Functions, adapters, and bindings compare by identity, so an instance never keeps an object that another request created. `authDatabase()` adapters compare by Database name. A change to a variable that the instance uses, such as `VITEHUB_SECRET`, `BETTER_AUTH_SECRET`, `VITEHUB_ADMINS`, or `VITEHUB_MEMBERS`, gives a new instance on the next request. A callback that creates plugins or other adapters on each call builds a new instance on each request, so create them outside the callback when they do not depend on the request. All guards of one request share one session lookup: access routes, `authMiddleware()`, `requireAuth()`, `requireAuthorization()`, `withAuth()`, `withAuthorization()`, and `withAnonymousAuthorization()`.

Use `defineAuth(({ env, requestOrigin }) => ({ baseURL: requestOrigin, secret: env.SECRET }), { cacheByInput: true })` only when the callback and all returned hooks depend solely on those inputs and stable configuration. Auth omits `request` from the context and runs the callback once for requests with equal inputs. The Auth route, the guards, and `useAuth()` share its options. Each request starts its own Better Auth instance until one is ready. Later requests reuse the ready instance. Changes to the environment, bindings, origin, or Auth secrets invalidate reuse. Leave this option off for request-specific hooks or mutable configuration outside the callback inputs.

Auth keeps the `Origin` check on in dev, in tests, and in production. A `POST` that carries the session cookie, and every sign-in or sign-up `POST` that sends an `Origin`, answers `403` with `INVALID_ORIGIN` when the `Origin` is not `baseURL` or in `trustedOrigins`. Better Auth turns this check off when `TEST` or `NODE_ENV=test` is set, but Auth does not, so a server that a Vitest run starts checks the `Origin` as production does. To turn the check off, set `advanced.disableOriginCheck: true`.

With a provider in `access.signIn`, the Auth route also answers `GET /api/auth/sign-in?redirect=/docs` and `GET /api/auth/sign-out?redirect=/`, below the Auth Base Path. The sign-in path starts `access.signIn` and comes back to `redirect` (default: `access.afterSignIn`, or `/`). A signed-in visitor goes to `redirect` at once. The sign-out path ends the session and goes to `redirect` (default `/`). It refuses a request from another site (`Sec-Fetch-Site` `cross-site` or `same-site`) and a prefetch or prerender (`Sec-Purpose`) with `403`. `redirect` must be a path of the app, below `app.baseURL` like the page guard's `?redirect=`, or the answer is `400`. Without a provider in `access.signIn`, Better Auth answers these paths with `404`.

The generated Nitro middleware starts the provider of `access.signIn` when one of the configured `access.routes` needs a browser redirect. A sign-in page, such as `signIn: "/login"`, is for the Nuxt page guard: server guards answer `401`. Route objects can add a `role` or an `authorize` callback when a valid session is not sufficient. `role` is a role name or a list of role names. A signed-in user without one of them gets `403`, and `authorize` runs only after the role check passes. Auth reads `user.role`, where Better Auth's `admin()` plugin stores the roles of a user separated by commas. `hasRole(user, roles)` from `@vite-hub/auth` checks the same rule in app code:

```ts
import { defineAuth } from "@vite-hub/auth"

export default defineAuth({
  access: {
    routes: [
      {
        route: "/_vitehub/**",
        authorize: ({ user }) => user.isAdmin === true,
      },
      { route: "/api/dashboard/**", role: ["team", "admin"] },
    ],
  },
});
```

Generated route middleware uses `createAuthAccessHandler(routes, definition?, publicRoutes?)` from the private `@vite-hub/auth/internal/server` entry. The handler owns path and method matching, overlapping rules, and required authorization callbacks. Its route metadata follows the Definition's `access.routes` order; a route with `authorize: true` and no runtime callback returns `403`. Unmatched requests do not resolve Auth.

The Nitro build fails with `AUTH_B0002` when a route rule caches or prerenders a path that `access.routes` guards for `GET` or `HEAD`: `swr`, `cache`, `isr`, `prerender`, or `static`. A cached response is made for one visitor and served to others. Set `cache: false` or `prerender: false` on the guarded pattern to turn off a wider rule. In development, a route rule update that caches a guarded path logs `AUTH_B0002` as a warning.

`access.public` lists paths that no access route guards, in the same form as `access.routes`. With `routes: ["/**"]`, every other path needs a session, so the app is private by default. The Auth route, `<basePath>/**` (`/api/auth/**` by default), is always public, so people can sign in. A route rule that caches only public paths passes `AUTH_B0002`. Write the list inline: the Vite plugin reads it at build time, and other values fail with `AUTH_C0064`.

```ts
import { defineAuth } from "@vite-hub/auth";

export default defineAuth({
  access: { routes: ["/**"], public: ["/", "/login"] },
});
```

`access.policy: { allow, recheck }` decides who can sign in and stay signed in. Auth calls `allow({ user, accessToken })` when it creates a session; only `true` lets the person in. It calls `allow` again for a session once the `recheck` duration (default `"5m"`) has passed, on the next Better Auth request with the session cookie, which includes every `getSession()` call and guard. A refusal deletes the session and its cookies, and the request continues signed out. A throw fails the request and keeps the session. `accessToken(providerId)` returns the user's provider access token, decrypted, so `allow` can call `checkGitHubOrgMember()` or another provider. Throw its `AUTH_GITHUB_UNAVAILABLE` error, so a GitHub outage keeps the sessions. `verifyMcpRequest()` asks the same policy for the user of an MCP access token. The answers are in memory per process. The policy needs a `database` or `secondaryStorage` adapter (`AUTH_C0066`).

ViteHub runs `authorize` only after authentication. Return `true` to allow the request, `false` for a `403`, or a `Response` for a custom result. The callback receives the authenticated `user`, `session`, and request; role semantics remain owned by the host. Only `true` grants access. ViteHub sends a `Response` unchanged when it is a Response of this runtime: the native `Response.prototype.status` getter accepts it. Create it with the global `Response`. Every other value gets `403`, including a Response from another Fetch implementation such as the `undici` package, a proxy, and an object shaped like a Response.

Guard your own server handlers with `withAuth(handler, definition?)` or `withAuthorization(authorize, handler, definition?)` from `@vite-hub/auth/server`. The guard returns a new handler. That handler checks the request first and calls your handler only when the check passes. Your handler receives the input and a frozen `authorization` with the checked `request`, `session`, and `user`. Otherwise the guard returns the rejection `Response`, so a missed `if` cannot run the protected action.

```ts fragment
import { withAuth, withAuthorization } from "@vite-hub/auth/server";
import type { H3Event } from "h3";

export const me = withAuth((event: H3Event, { user }) => ({ id: user.id }));

export const photo = withAuthorization(
  ({ request, user }) => new URL(request.url).pathname.startsWith(`/photos/${user.id}/`),
  (event: H3Event) => readPhoto(event),
);
```

Annotate the input type when the host does not infer it, for example inside `defineEventHandler()`.

`withAuth()` returns JSON `401` without a session and starts the `access.signIn` redirect for HTML requests. Every JSON refusal of the guards has one body in H3's error format: `{ status, statusText, message, data: { code } }`. The code is `SIGNED_OUT` for `401` and `FORBIDDEN` for `403`. Read the code, not the message. `withAuthorization()` applies one `authorize` rule: `true` for any session or a callback. It returns JSON `401` without a session, `403` when the callback returns `false`, or the callback's `Response`. It never redirects to sign-in. The callback gets `{ event, request, session, user }`: `event` is the input of the guarded handler, such as the H3 event. Blob serve routes and Source Collections use it for their `authorize` option.
`withAnonymousAuthorization(authorize, handler, definition?)` also runs the callback for a signed-out caller, with `session` and `user` set to `null`. `false` returns `401` for that caller and `403` for a signed-in one. Blob serve routes use it with `serve.anonymous: true`.

To check inside a handler, call `requireAuth(event)` or `requireAuthorization(event, authorize)`. Each returns the frozen `authorization` or throws an H3 `HTTPError`. The default Definition's generated registry types plugin and custom fields. Additional session fields are optional because API-key sessions can omit them. Passing an explicit Definition gives you Better Auth's core fields instead of the registry's fields. The errors match the guards above: `requireAuth()` throws `401` or the `access.signIn` redirect, and `requireAuthorization()` throws `401`, `403`, or an HTTP error from the callback's `Response`. The error has the same code in `data.code`, also for the text `403` of an HTML request.

The inline guards use H3's JSON error format. They keep the response status and headers, except `content-length`, which changes with the body. JSON object fields stay at the top level, and other JSON values become `data`. JSON media types, such as `application/problem+json`, stay unchanged. Text becomes `message` with a JSON content type. Use `withAuthorization()` when the response body must stay unchanged.

```ts fragment
import { requireAuth, requireAuthorization } from "@vite-hub/auth/server";
import { defineHandler } from "nitro/h3";

export const me = defineHandler(async (event) => {
  const { user } = await requireAuth(event);
  return { id: user.id };
});

export const removePost = defineHandler(async (event) => {
  await requireAuthorization(event, ({ user }) => user.role === "admin");
  return deletePost(event);
});
```

H3 applies `validate.query` and `validate.headers` before the handler runs, so a guest who sends a bad query can get `400` before a guard in the handler runs. Put `authMiddleware(authorize?)` in the route's `middleware` to check access first. It returns nothing when the check passes, and rejects like `requireAuth()`, or like `requireAuthorization()` when you pass `authorize`. Do not put `requireAuth` itself in `middleware`: H3 sends what a middleware returns, which is the session. A `requireAuth(event)` in the handler reuses the session that the middleware read.

```ts fragment
import { authMiddleware, requireAuth } from "@vite-hub/auth/server";
import { defineValidatedHandler } from "nitro/h3";
import * as v from "valibot";

export const inbox = defineValidatedHandler({
  middleware: [authMiddleware()],
  validate: { query: v.object({ view: v.picklist(["open", "archived"]) }) },
  handler: async (event) => {
    const { user } = await requireAuth(event);
    return { user: user.id, view: event.url.searchParams.get("view") };
  },
});
```

For path parameters, call H3's `getValidatedRouterParams(event, schema)` in the handler after checking access.

### Better Auth instance

`useAuth(event)` returns the Better Auth instance of your Auth Definition for a request event or a Web `Request`. The Vite plugin writes the type of `server/auth.ts` to `.vitehub/types/auth.d.ts`, so the instance has the endpoints of your plugins without a cast:

```ts fragment
import { requireAuthorization, useAuth } from "@vite-hub/auth/server";
import { defineHandler } from "nitro/h3";

// server/auth.ts uses `admin()` from `better-auth/plugins`.
export default defineHandler(async (event) => {
  await requireAuthorization(event, ({ user }) => user.role === "admin");
  return useAuth(event).api.listUsers({ query: { limit: 20 }, headers: event.req.headers });
});
```

In development, `useAuth(event)` uses the request origin if no Auth URL is configured. Pass the event so that direct API calls can make absolute links, such as password reset links.

## Session refresh

Better Auth extends a stored session when the session passes `session.updateAge`. Use `session.onRefresh` to check the user again at that time, for example against a ban list.

```ts fragment
export default defineAuth({
  session: {
    updateAge: 60 * 60,
    async onRefresh({ session, user, refresh, clear }) {
      const account = await findAccount(user.id)
      if (account.banned) return clear()
      refresh()
    },
  },
});
```

| Call | Result |
| --- | --- |
| `refresh()` | Better Auth extends the session by `session.expiresIn`. |
| `refresh(fields)` | Better Auth extends the session and writes `fields` to it, for example session `additionalFields`. The response and the cookie cache contain them. |
| Neither | The session keeps its current expiry. The next request that reaches the refresh runs the hook again. |
| `clear()` | Better Auth deletes the session, removes its cookies, and answers `401`. `withAuth()` and route guards treat it as no session. `clear()` wins over `refresh()`. |

The hook receives the `session` and `user` as stored before the refresh. To change user fields, update them in your own store: the current response still contains the user that Better Auth read before the refresh.

`onRefresh` needs a Better Auth `database` or `secondaryStorage` adapter. Without one, Auth fails with `AUTH_C0042`, because Better Auth refreshes a stateless cookie cache (`session.cookieCache.refreshCache`) without a hook. With a cookie cache in front of a database, the hook runs only when Better Auth reads the database. It does not run when `session.disableSessionRefresh` is set or for a session created without "remember me". With `session.deferSessionRefresh`, it runs on the `POST` that writes the refresh.

When a guard reads the session, Better Auth can set cookies: the renewed session cookie after `session.updateAge`, a refreshed cookie cache, or the deletion of an ended session. The guards send these cookies with the response, so a person who calls only guarded routes keeps the browser session. In a ViteHub app, H3 adds them to the value, `Response`, refusal, or error of the route, also when an `authorize` callback throws. On a plain Fetch host, `withAuth()`, `withAuthorization()`, and `withAnonymousAuthorization()` put them on the `Response` that they return, also the cookies of an inline guard in their handler. Access middleware, `requireAuth()`, `requireAuthorization()`, `requireAbility()`, and `can()` alone cannot see the response there, so they leave the cookies in `res.headers` of the Standard Context of the Request. Copy those headers to your `Response`. The Agent chat route sends the cookies of `authenticated()` on both hosts. When the `Response` of the route sets a cookie with the same name, the guard sends only the cookie of the route.

A response with these cookies must stay out of shared caches, so that a cache cannot give one person's session to another person. When the guard sees what the route returns, it adds `private` to the `Cache-Control` of the route, unless it already has `private` or `no-store`. It removes `public` and `s-maxage` and keeps the other directives, such as `max-age`. Access middleware and inline guards cannot see the `Cache-Control` of the route, so they ask for `no-store`, which no directive of the route is stricter than.

## Vite Integration

Use `server/auth.ts` for the canonical Auth Definition, or `server.auth.ts` when a flat server file fits the project better. Vite discovers one Auth Definition, exposes it through an internal virtual module, and registers `/api/auth/**` with Nitro by default. Nitro serves the route in development too, so `/api/auth`, the Console, and server routes use one Auth instance and share its users and sessions.

Set `route: false` only when a host integration mounts Auth itself.

```ts
import { defineAuth } from "@vite-hub/auth"

export default defineAuth({
  route: false,
});
```

Manual hosts can mount the default export of `#vitehub/auth/server` directly. It is a Fetchable route, `{ fetch(request) }`. It reads the client address and the Cloudflare bindings from the Standard Context of the Request, which Nitro sets in a ViteHub app.

```ts [server/routes/api/auth/[...].ts]
export { default } from '#vitehub/auth/server'
```

For a manual adapter that creates plain Web `Request` objects, use `createAuthHandler(definition)` from `@vite-hub/auth/server` and call the returned handler as `handler(request, { clientAddress })`. Read `clientAddress` from the host's peer address, such as Node's `incomingMessage.socket.remoteAddress`, never from a client-sent header. Auth uses it for per-client rate limiting and `session.ipAddress`; without it, plain Web requests share an addressless rate-limit bucket. srvx requests already carry their host address as `ip`.

By default, Auth counts only requests that match a static endpoint. To limit a route with a path parameter, such as `/callback/:id`, set a wildcard in `rateLimit.customRules`, such as `/callback/*`. Each concrete path then gets its own counter.

App Auth loads Better Auth on demand. Nitro imports the Auth route on its first request. The generated access middleware imports `#vitehub/auth/server` only for a request that an access route matches. Generated app Auth startup code imports `@vite-hub/auth/runtime/server`, which has no Better Auth import. Your own code loads Better Auth when it imports `@vite-hub/auth/server`, so import it in routes, not in plugins or global middleware, to keep it out of the startup.

Better Auth options stay top-level. ViteHub-owned wiring reserves `access`, `database`, `secondaryStorage`, `basePath`, `preset`, `route`, and `session.onRefresh`. The Better Auth fields `baseURL`, `secret`, and `secrets` are runtime-only: return them from the Definition callback. The callback returns all the options in one object, and Auth does not merge it with other options. `access.routes` must be static route strings or `{ authorize, method, role, route }` objects, and `access.public` static route strings, so the Vite Integration can register Nitro middleware.


Each access route is a literal path, or a literal path that ends with `/**` to match the path and every path below it. Other pattern syntax (`*`, `:name`, `(`, `{`, `?`), also when percent-encoded such as `%3A`, and `.` or `..` segments fail with `AUTH_C0068`. A route with `method: "GET"` also guards `HEAD`, because H3 runs the GET handler for `HEAD`. The access middleware compares paths after the same normalization as the Nitro router: it decodes needless percent escapes and ignores one trailing slash in requests. Configured routes drop all trailing slashes, as router registration does. `access.routes` must use a dense array. Empty slots, including commented-out entries that leave commas, fail configuration.

`database` and `secondaryStorage` take Better Auth adapters only. In a static Definition, `database` takes only `authDatabase()`. `authDatabase("auth")` uses the Named Database `auth`:

```ts
import { defineAuth } from "@vite-hub/auth"
import { authDatabase } from "@vite-hub/auth/database"

export default defineAuth({
  basePath: "/auth",
  database: authDatabase("auth"),
});
```

Return another Better Auth `database` adapter, or a `secondaryStorage` adapter, from the Definition callback. Auth rejects `true`, `{ name }`, and `{ store }`, because they do not create storage.

## Nuxt

Enable Auth in a Nuxt app through `vite-hub/nuxt`:

```ts
// nuxt.config.ts
export default defineNuxtConfig({
  modules: ["vite-hub/nuxt"],
  vitehub: { auth: true },
})
```

`@vite-hub/auth/nuxt` is internal. `vite-hub/nuxt` loads it, and it can change in any release. Do not add it to Nuxt `modules`.

## Client-side Auth

Vue apps can use ViteHub's Better Auth client and normalized session composable directly. `useUserSession()` exposes the current `user` and `session`, sign-in and sign-out actions, `loggedIn`, `pending`, and `ready` computed refs, and the Better Auth `client`.

```ts
// lib/auth-client.ts
import { useUserSession } from "@vite-hub/auth/vue";

export const session = useUserSession();
```

`session.signOut()` calls Better Auth's `signOut()` and sets `user` and `session` to `null` at once, in every component that reads the session. It does not wait for Better Auth to read the session again. `signOut({ redirectTo: "/" })` then opens that page: a plain Vue app loads it with `location.assign()`, and Nuxt opens it with `navigateTo()`. Better Auth gets the other options, such as `fetchOptions`, and `signOut()` returns Better Auth's result. When the sign-out fails, the session and the page stay. When the server answers with the provider's sign-out page, such as with OpenID Connect logout, `signOut()` opens that page in place of `redirectTo`, after the `onSignOut()` listeners, and only when it is an `http:` or `https:` page. With `disableRedirect: true`, it returns that page in `data.url` and opens `redirectTo`.

On the server, `signOut(event, { redirectTo })` from `@vite-hub/auth/server` ends the session of a request event or a Web `Request` and returns the response that clears the session cookies: a `303` redirect to `redirectTo`, or `204` without it. If Better Auth returns a provider logout URL, the response redirects there first and passes `redirectTo` as the return URL. Return it from a route such as `server/routes/logout.get.ts`. With `access.signIn`, a link to `/api/auth/sign-out` does the same without a route of your own. `redirectTo` must be a path of the app, or it throws `AUTH_SIGN_OUT_REDIRECT_INVALID`.

That default talks to `/api/auth` on the same origin. In a Nuxt app below `app.baseURL`, such as `/app/`, it talks to `/app/api/auth`, and the server serves Auth routes and OAuth callbacks below the same path.

In Nuxt, the default client also uses the Auth Definition's `basePath`. With `basePath: "/auth"` below `app.baseURL` `/app/`, `useUserSession()` and the page guard both call `/app/auth`. They share one Better Auth client. In the browser, the client uses the `app.baseURL` of the page, so a `NUXT_APP_BASE_URL` that a deployment sets at runtime also applies. On the server, Nuxt reads the session from the Nitro route, below the base path of the build.

```ts
// server/auth.ts
import { defineAuth } from "@vite-hub/auth";

export default defineAuth({
  appName: "My app",
  basePath: "/auth",
});
```

Outside Nuxt, pass the same path to the Better Auth client, below the app base path:

```ts
// lib/auth-client.ts
import { createAuthClient, useUserSession } from "@vite-hub/auth/vue";

export const authClient = createAuthClient({
  basePath: "/auth",
});
export const userSession = useUserSession(authClient);
```

To add Better Auth client plugins to the default client, export its options from `auth.client.ts` in the Vite root, which is `app/auth.client.ts` in a Nuxt app. Auth finds the file. The default client loads it together with `better-auth/vue` on first use, and `useUserSession()`, `useAuthClient()`, and the Nuxt page guard share that one client. The generated `.vitehub/types/auth.d.ts` registers the type of the file, so `client.admin` is typed. Restart the dev server after you add or remove the file.

```ts
// app/auth.client.ts
import { adminClient } from "better-auth/client/plugins";
import { defineAuthClient } from "@vite-hub/auth/vue";

export default defineAuthClient({
  plugins: [adminClient()],
});
```

```ts fragment
import { useUserSession } from "@vite-hub/auth/vue";

const { client } = useUserSession();
const { data } = await client.admin.listUsers({ query: { limit: 10 } });
```

### Add to Auth from a Nuxt layer

A Nuxt layer that does not own the Auth Definition adds Better Auth server plugins and `user` fields with `extendAuth()` in `server/auth.extend.ts`, and client plugins with `extendAuthClient()` in `app/auth.client.extend.ts`. The app imports no layer file. The app can have both files too, and a Vite app has them in `server/` and beside `auth.client.ts`.

```ts
// layers/payments/server/auth.extend.ts
import { extendAuth } from "@vite-hub/auth";

export default extendAuth({
  plugins: [
    {
      id: "polar",
      schema: { user: { fields: { polarCustomerId: { type: "string", required: false } } } },
    },
  ],
});
```

```ts
// layers/payments/app/auth.client.extend.ts
import { extendAuthClient } from "@vite-hub/auth/vue";

export default extendAuthClient({
  plugins: [{ id: "polar" }],
});
```

- A part takes `plugins`, and `extendAuth()` also takes `user.additionalFields`. Each other option stays in `defineAuth()` or `defineAuthClient()`, or the build fails with `AUTH_EXTENSION_OPTION_INVALID`.
- Merge order: the Definition, the file of the app, then the files of the layers in Nuxt priority order. Each plugin list keeps its order.
- `server/auth.extend.ts` without an Auth Definition fails with `AUTH_EXTENSION_WITHOUT_DEFINITION`. Two sources with one plugin id fail with `AUTH_DUPLICATE_PLUGIN`. Two declarations of one `user` field with different attributes fail with `AUTH_FIELD_CONFLICT`.
- The runtime, the generated schema of `authDatabase()`, `.vitehub/types/auth.d.ts`, and `vitehub inspect definitions` read the same list of files.

The exported `createAuthClient` keeps Better Auth's option and plugin inference for a second client with its own base path or plugins. Without `basePath`, it uses the same path as the default client. The zero-config composables use ViteHub's shared default client. Its type is `RegisteredAuthClient`: Auth writes the type of the Auth Definition to `.vitehub/types/auth.d.ts`, so `user` and `session` have the fields that `additionalFields`, server plugins such as `admin()`, and `customSession()` add. The client imports only this type, not server code. A client from `createAuthClient()` needs Better Auth's client plugins, such as `customSessionClient<RegisteredAuth>()`, and `inferAdditionalFields<RegisteredAuth>()` for the same fields. React, Svelte, Solid, and other framework clients remain available from Better Auth's framework entrypoints.

The client loads `better-auth/vue` the first time you use it, not when you create it. An app can create its client in a plugin, and only the pages that sign in or read the session download Better Auth. Calls such as `signIn.social()` wait for the load. `useUserSession()` returns its refs at once: they are pending until the client loads in the browser. In Nuxt, a call in a component starts with the session that the server read for the request, so it is settled during server rendering and hydration. The browser then does not load Better Auth or read the session again until the session can change: a call such as `signOut()`, `refresh()`, the tab shows again, the network comes back, another tab signs out or updates the user, Better Auth's `refetchInterval` passes, or the session expires. Like Better Auth, it waits while the browser is offline. Better Auth then starts with the server's session, so a read that fails does not sign the page out. So without a page guard, a page that only shows the user reads the session once, on the server. When the server's session is unknown, such as on a prerendered page, the browser loads Better Auth at once. For a member that is not a call or a hook, such as `$store`, get Better Auth's own client with `loadAuthClient()`:

```ts fragment
import { loadAuthClient } from "@vite-hub/auth/vue";
import { authClient } from "./auth-client";

const client = await loadAuthClient(authClient);
client.$store.listen("$sessionSignal", () => {});
```

All calls of `useUserSession()` for one client share one session state: one for each page in the browser, and one for each request on the server. A list of 100 components that call `useUserSession()` makes one Better Auth subscription, not 100. `refresh()` reads the session again, updates every component, and returns the session, or `null` without one. Calls at the same time share one read. On the server, `refresh()` returns the session that the server read for the request, and does not load Better Auth. `ready` is `true` after the first read. It stays `true` while a later read runs, and after a read that failed.

```ts fragment
import { useUserSession } from "@vite-hub/auth/vue";

const { refresh } = useUserSession();
const session = await refresh();
if (!session) console.log("Signed out");
```

Read [Better Auth's client docs](https://www.better-auth.com/docs/getting-started/concepts/client) for framework entrypoints and session helpers.

## Abilities

Write named permission rules once in `shared/abilities.ts`, next to the `server/` folder. The server and the app run the same rules. The design comes from [Capsa](https://github.com/OrlS15/nuxt-capsa) by Orlando Sica.

```ts
// shared/abilities.ts
import { defineAbilities, deny, guest } from "@vite-hub/auth/abilities";

export interface Post { authorId: string; published: boolean }

export default defineAbilities({
  "posts.read": guest((user, post: Post) => post.published || user?.id === post.authorId),
  "posts.edit": (user, post: Post) => user.id === post.authorId || "not-author",
  "posts.publish": (user, post: Post) => user.id === post.authorId || deny("not-found", { status: 404 }),
});
```

A rule gets the signed-in user, then its arguments, and returns at once. `true` allows. `false` and a code refuse with `403`, and `deny(code, { status, details })` with another 4xx status. A signed-out visitor gets `401` with the code `signed-out` before the rule runs, except in a `guest()` rule, where `user` is `null`. The Vite plugin serves the file as `#vitehub/auth/abilities` and registers its type in `.vitehub/types/auth.d.ts`, so ability names and arguments type-check.

- Server: `requireAbility(event, name, ...args)` from `@vite-hub/auth/server` returns the checked `{ request, session, user }`, or throws `AbilityError`. H3 2 sends it with the rule's status and `{ code, details }` in `data`. `can(event, name, ...args)` returns a boolean.
- Vue: `useAbility().can(name, ...args)`, `useAbility().cannot(name, ...args)`, and `<AuthPermission check="posts.edit" :args="[post]">` from `@vite-hub/auth/vue`. The component renders `#allowed` or `#denied` with `{ code, details }`. Default content is shorthand for `#allowed`; a named `#allowed` takes precedence. Neither slot renders until the session is known or while `pending` is true. All rules use an `args` tuple, checked against the rule signature. Nuxt registers the component only when the app or a layer has `shared/abilities.ts`, and an app component with the same name wins. Set `components: { prefix: "Custom" }` in `defineAuth()` to register `<CustomAuthPermission>`. Prefixes follow Nuxt's component prefix rules, which drop the prefix words that the name starts with: `MyAuth` registers `<MyAuthPermission>`.
- Vue pages: `await useAbility().authorize(name, ...args)` throws when the rule refuses, with the status and `{ code, details }` data of `requireAbility()`. In Nuxt, the error is fatal and shows the error page. Without Nuxt, it is an `AbilityError`. In the browser, except while Nuxt hydrates, it sends one `/get-session` request for the current session. On the server, a session that the server could not read counts as signed out.

Nuxt uses the Auth Definition's base path for the shared browser client. In other Vue apps, call `provideAuthClient(client)` from `@vite-hub/auth/vue` in a parent component's setup to share a custom client with descendant Auth composables and `<AuthPermission>`. You can also pass a client directly to `useAbility(client)`.

`requireAuthorization(event, authorize)` checks inside the handler, and `withAuthorization()` wraps it. Use them for checks that need only the user. A rule that needs data the handler loads belongs in `shared/abilities.ts`.

## Nuxt: server session and page guard

In Nuxt, the server reads the session only for a page that needs it: a page with an `auth` guard, or a page whose components call `useUserSession()` or `useAbility()`, or render `<AuthPermission>`. It reads the session once for each page request, waits for it before it renders those components, settles their refs as soon as it has the session, so an async `setup()` can wait for `ready`, and sends it to the browser in the page payload, without the session token. `useUserSession()` starts from it, so a signed-in page renders signed in on the server and does not flash signed out while Better Auth loads. A call outside a component, such as in a plugin or a route middleware, cannot make the server wait, so on the server it starts pending unless the page guard already read the session. To protect a page, use the `auth` page guard. A request without a session cookie skips the lookup, so pages for signed-out visitors do not load Better Auth. A prerendered or cached page was rendered without the visitor's cookie, so its session counts as unknown.

The browser downloads Better Auth's client only when the page uses it. The Auth composables come the same way: with a page that calls them or renders `<AuthPermission>`, or when the browser opens a page with an `auth` guard. The Auth plugin in the app entry is about 2 KB gzipped. Nuxt prefetches neither on other pages.

The server session lookup, the page guard, and the auto-imported composables use the Auth Definition's `basePath`, below Nuxt's `app.baseURL`.

During server rendering, a client call such as `listSessions()` or a plugin endpoint such as `organization.list()` calls the app in-process with the visitor's cookie. Call it in `<script setup>` or in `useAsyncData()`, and the page renders its data on the server. When Better Auth refreshes the session cookie, the page response sets it. A client with its own `baseURL` or `fetchOptions.customFetchImpl` keeps them, so its server calls do not carry the visitor's cookie. Better Auth's origin check refuses a `POST` call during server rendering with `403`, so make calls that change data in the browser. A prerendered or cached page renders without the visitor's cookie, so its calls answer as signed out.

```vue
<!-- app/pages/sessions.vue -->
<script setup lang="ts">
import { useAuthClient } from "vite-hub/auth/vue";

const { data: sessions } = await useAsyncData("sessions", async () => {
  const { data } = await useAuthClient().listSessions();
  return data ?? [];
});
</script>
```

`definePageMeta({ auth })` guards a page on the server and on client navigation:

| `auth` | Who may open the page | Others go to |
| --- | --- | --- |
| `'user'` or `true` | Visitors with a session | `access.signIn` (default `/login`), with `?redirect=<the page>`. A provider opens `<basePath>/sign-in`. |
| `'guest'` | Visitors without a session, such as on the login page | `access.afterSignIn` (default `/`) |
| `{ only, redirectTo }` | `only` is `'user'` or `'guest'` | `redirectTo` |
| `{ role }` | Signed-in users with one of the roles | `access.signIn` for visitors without a session. A user without the role gets a 403 error page. |
| `false` | Everyone | |
| Not set | The mode of the most specific `access.pages` pattern, or everyone if no pattern matches | |

```ts
// server/auth.ts
import { defineAuth } from "@vite-hub/auth"

export default defineAuth({
  access: { signIn: "/sign-in", afterSignIn: "/app" },
})
```

To guard pages from the Auth Definition, map route patterns to `'user'`, `'guest'`, `false`, or `{ role }` in `access.pages`. `{ role: ['team', 'admin'] }` works like `'user'` and shows a 403 error page to a signed-in user without one of the roles. The module attaches one `vitehub-auth-role-<i>` middleware for each distinct role. The Nuxt module reads it at build time and adds the guard to the `appMiddleware` route rule of each pattern, so the server render and navigation in the browser send the visitor to the same page. The most specific pattern wins, `false` removes the guard of a wider pattern, and `definePageMeta({ auth })` of a page wins over all patterns. A key has static segments, `:name`, and a last `/**`. Optional, repeated, and regex params stop the build with `AUTH_PAGE_ROUTES_INVALID`, because Nuxt then orders patterns by position and not by how specific they are. So do two keys that match the same pages, such as keys that differ only in param names, letter case, or percent-encoding.

An invalid `role`, on a page or a route, fails with `AUTH_ACCESS_ROLE_INVALID`. The build also stops with `AUTH_PAGE_ROUTES_INVALID` when `access.pages` applies a `'user'` or `{ role }` guard to `access.signIn` or to a `redirectTo` for signed-out visitors. A guest-only page can still redirect signed-in users to a `'user'` page.

```ts
// server/auth.ts
import { defineAuth } from "@vite-hub/auth"

export default defineAuth({
  access: { pages: { "/dashboard/**": "user", "/dashboard/pricing": false, "/login": "guest" } },
})
```

On client navigation, the guard reads the session, so Better Auth can extend an active session and the guard sees each sign-in and sign-out. On the first navigation during hydration, the guard can reuse a signed-in session from the server for the same guarded page, but not for a prerendered or cached page. A signed-out server response still needs a browser read: cookies scoped to the Auth endpoint may not reach the page request. Only the latest navigation decides: when a newer navigation starts before the session read answers, the guard ignores the answer. The guard never redirects a page to itself.

On client navigation, the guard reads the session into the same state as `useUserSession()`. When the guard finds that the session ended, such as after a sign-out in another tab, every component shows the visitor as signed out before the redirect.

The guard runs when the route changes. On a `'user'` page, `signOut()` of `useUserSession()` sends the visitor to its sign-in page, with `?redirect=<the page>`. `redirectTo` takes priority. With provider sign-in and no `redirectTo`, Nuxt shows a signed-out page instead of starting OAuth again: even `/` might be protected. Pass `signOut({ redirectTo: '/goodbye' })` to send the visitor to a public page of your choice. Other pages stay open by default.

The page guard decides where the browser goes. Protect data in server routes with `withAuth()`, `requireAuth()`, or `access.routes`. Read [Protect pages in Nuxt](https://vitehub.dev/docs/auth/protect-pages) for the full task.

The Nitro build fails with `AUTH_GUARDED_PAGE_CACHED` when a route rule caches or prerenders a page that `definePageMeta({ auth })` guards: `swr`, `cache`, `isr`, `prerender`, or `static`. The page guard runs when the server renders the page, so a cached page serves the render of one visitor to all visitors. Set `cache: false` or `prerender: false` on the guarded pattern to turn off a wider rule. The check reads `<page>/_payload.json` as a separate path, so use a pattern such as `'/dashboard/**'` that matches the page and its payload. A public page with a static path, such as `/users/public`, may be cached when the route rule key is that exact path or its `/_payload.json`. A guest page, such as the login page, may be prerendered, and a path with `ssr: false` is not checked. With `access.pages`, a path whose most specific key is `false` may be cached, and a path whose most specific key is `'guest'` may be prerendered. The check reads `auth` when `definePageMeta()` sets it to a literal value. The module adds `auth` to Nuxt's `experimental.extraPageMetaExtractionKeys` for this.

## GitHub organization membership

`checkGitHubOrgMember(accessToken, org, { cacheMs, timeoutMs })` from `@vite-hub/auth` returns `[undefined, undefined]` only for an active membership. The token needs `read:org`. A pending invitation, a non-2xx response, a network error, or a timeout (default 5 seconds) returns `[error, undefined]`, so the app can say why access failed. There is no cache by default. With `cacheMs`, a successful check is kept in memory for that time per token and organization, under a SHA-256 key.

`error.code` is `AUTH_GITHUB_TOKEN_INVALID` (401 or no token), `AUTH_GITHUB_ORG_ACCESS_DENIED` (403, a missing `read:org` scope, or SAML single sign-on that the token is not authorized for), `AUTH_GITHUB_UNAVAILABLE` (network error, timeout, 429, 5xx, or rate limit), or `AUTH_GITHUB_NOT_ORG_MEMBER` (404 or a pending invitation). An empty `org` throws `AUTH_GITHUB_ORG_REQUIRED`.

```ts fragment
import { checkGitHubOrgMember } from "@vite-hub/auth";

const [error] = await checkGitHubOrgMember(account.accessToken, "acme", { cacheMs: 300_000 });
if (error?.code === "AUTH_GITHUB_TOKEN_INVALID") return redirectToSignIn();
```

## MCP OAuth

`@vite-hub/auth/forward` signs people in through a trusted reverse proxy, such as oauth2-proxy, Cloudflare Access, or Tailscale Serve. `forwardAuth({ header, verify })` is a Better Auth plugin. On each Better Auth request with the header, which includes every `getSession()` call and guard, it calls `verify({ value, headers, request })`. Auth never trusts the header by itself: `verify` must prove it, for example by calling the provider with the token, checking a JWT signature, or comparing a secret that only the proxy sends, and return `{ providerId, accountId, email, name, emailVerified, image?, accessToken? }` or `null`. An identity signs in as the Better Auth account `providerId:accountId`, with Better Auth's account linking rules, and the request sees the session at once. The session of the cookie, or a session that the process made for the same identity, is reused. `null` ignores the header. `forwardAuth()` without `header` or `verify` fails with `AUTH_C0067`, and a `verify` result that is not an identity fails the request with `AUTH_R0022`.

```ts
import { defineAuth } from "@vite-hub/auth";
import { forwardAuth } from "@vite-hub/auth/forward";

export default defineAuth({
  plugins: [
    forwardAuth({
      header: "x-forwarded-user",
      verify: ({ value, headers }) =>
        headers.get("x-proxy-secret") === process.env.PROXY_SECRET
          ? { providerId: "proxy", accountId: value, email: value, name: value, emailVerified: true }
          : null,
    }),
  ],
});
```

`@vite-hub/auth/mcp` makes Better Auth the OAuth 2.1 authorization server of an MCP server that the app owns, such as `/mcp`. `mcpOAuth({ resource, loginPage })` returns `jwt()`, `oauthProvider()` with open dynamic registration for native MCP clients, and a guard that bounds the registration body and its fields. `serveMcpOAuthDiscovery(request)` answers the protected resource, authorization server, and OpenID documents at the origin root, with CORS for any origin and `204` for an `OPTIONS` preflight, and returns `undefined` for other paths. `verifyMcpRequest(request)` returns `[error, caller]` with the user, scopes, and client name of a valid access token. `checkCaller(event)` from `@vite-hub/auth/server` returns `[error, caller]` for a session (`kind: "browser"`) or an access token on any route of the app (`kind: "agent"`, with `client` and `scopes`), so a route can refuse an Agent. `requireCaller(event)` returns the caller or throws a `401` `HTTPError`. `requireAuth()` stays session-only. `deleteUnusedMcpClients()` deletes registrations that never finished sign-in. Install `@better-auth/oauth-provider` with the version of `better-auth` that this package uses.

```ts
// server/auth.ts
import { defineAuth } from "@vite-hub/auth"
import { mcpOAuth } from "@vite-hub/auth/mcp"

export default defineAuth(({ requestOrigin }) => ({
  baseURL: requestOrigin,
  plugins: [...mcpOAuth({ resource: `${requestOrigin}/mcp`, loginPage: "/oauth" })],
}))
```

Read [Sign MCP clients in](https://vitehub.dev/docs/auth/configure#sign-mcp-clients-in).

## Authenticated Agents

Use `authenticated()` when an Agent should derive its Agent Invoker from the current Auth Session.

```ts
// server/support.agent.ts
import { defineAgent } from "@vite-hub/agent";
import { authenticated } from "@vite-hub/auth/agent";

export default defineAgent({
  invoker: authenticated(),
  driver: {
    run: ({ invoker }) => ({ invoker }),
  },
});
```

By default, the Auth Package reads the same-app Better Auth session from the request and maps the Auth User to an Agent Invoker with `kind: "authUser"`. Customize `id`, `kind`, `label`, or `meta` for normal identity shaping, and use `source` or `map` when the Agent consumes JWTs, bearer tokens, OAuth/OIDC provider output, or product-specific identity.

A run without a request, such as a Schedule or Queue run, has no session. Server code names the Auth user in the input: `runAgent(agent, { prompt, context: { invoker: { id: user.id, kind: "authUser" } } }, { schedule })`. `authenticated()` accepts that Invoker only when the run has no request, and sets `meta.authUserId` from its `id`. It refuses a run without a request that names no Auth user, or another kind of Invoker. `agentAuth.user()` reads `meta.authUserId`, else the `id` of an `authUser` Invoker.

When authentication is required but unavailable, `authenticated()` throws `ViteHubError` with code `AUTHENTICATION_REQUIRED`. HTTP adapters map that code to `401`; the transport status is not part of the error object.

```ts
import { ViteHubError } from "@vite-hub/runtime";

const error = new ViteHubError("AUTHENTICATION_REQUIRED", "Sign in to use this Agent.");
```

`error.toJSON()` includes `name`, `code`, and `message`, while omitting `cause` and stack data. If a default Better Auth request or session operation fails, `authenticated()`, `withAuth()`, and `withAuthorization()` throw the same shared error with code `AUTH_PROVIDER_OPERATION_FAILED` and safe operation details; raw provider diagnostics remain available only through `cause`. A Better Auth `4xx` refusal of the session read, such as an invalid key of the API Key plugin, is answered with its status, `data.code`, and headers instead: the wrappers return it, and the `require*` guards throw it as an H3 `HTTPError`. Existing ViteHub errors and structural `AbortError` objects keep their identity. Missing APIs, malformed responses, invalid Auth configuration, and invalid custom callback results use package-owned `AUTH_C####`, `AUTH_B####`, or `AUTH_R####` Nostics codes.

## Test a signed-in route

`signIn()` from `@vite-hub/auth/test` writes a user and a session to the Auth database and returns headers with the session cookie. Pass them to a `Request`, and `requireAuth()` accepts it. Auth creates the user when no user has this email, and other fields, such as `role`, go to the new user. It sends no email and calls no provider.

```ts
import { requireAuth } from "@vite-hub/auth/server";
import { signIn } from "@vite-hub/auth/test";

const { headers } = await signIn({ email: "ada@example.com", role: "admin" });
const { user } = await requireAuth(new Request("http://localhost/api/me", { headers }));
```

Apps that install `vite-hub` call `hub.signIn()` from `setupViteHubTest()`. In a test, the default memory database of a Definition without `database` is emptied by `reset()`. A Definition with the `stateless()` preset has no database, so `signIn()` fails with `AUTH_TEST_SIGN_IN_STATELESS`.

## Production checks

- Supply a strong Better Auth secret from Server Env at request time; never put it in Public Env, client code, Agent input, logs, or traces. Without `secret`, `secrets`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_SECRETS`, or `AUTH_SECRET`, Auth uses `deriveSecret("vitehub:auth")` from `VITEHUB_SECRET`.
- Set request-aware `baseURL` or use `requestOrigin` so callback and cookie origins match the deployed host.
- Use `authDatabase()` and apply its migration, configure another Better Auth database adapter, or use `stateless()` for social sign-in without a database.
- Protect application routes and the Console endpoint explicitly. Authentication proves a session; application-owned `authorize` callbacks define roles and permissions.
- Keep automatic `/api/auth/**` exposure enabled unless the host mounts the stable handler itself, and verify the chosen `basePath` on both server and client.

## Auth outcomes in request logs

With the evlog Nitro module registered, each request's wide event gets an `auth` field: `{ outcome, path?, provider?, status?, code?, userId? }`. `outcome` is `success` for a completed sign-in or sign-up, `failure` for a Better Auth error, such as a failed OAuth callback that the browser only sees as a redirect with `?error=`, and `refused` for a refusal of an Auth guard. `code` is Better Auth's error code, the OAuth `error`, or `SIGNED_OUT` / `FORBIDDEN`. When a guard finds a signed-in user, the event also gets `user: { id, role? }` and `session: { impersonatedBy? }` from the session it already read. These guards set them: `requireAuth()`, `withAuth()`, `requireAuthorization()`, `withAuthorization()`, `withAnonymousAuthorization()`, `requireAbility()`, `can()`, `checkCaller()`, `requireCaller()` (also for an Agent with an MCP access token), and the `access.routes` checks. These fields identify people: redact them with Evlog's `redact: { paths: ['user.id', 'session.impersonatedBy'] }`. For Evlog's PostHog drain, set `createPostHogDrain({ distinctIdField: 'user.id' })`, because the drain reads `userId` by default. Better Auth's warnings and errors also go on the event; the app's own `logger` option still gets every message. The event never holds an email address, a token, or a URL query. Without evlog, nothing is set. See [Server API](https://vitehub.dev/docs/auth/server-api#see-auth-outcomes-on-each-request).

## Passwords in a WebContainer

In a StackBlitz WebContainer, every `node:crypto` `scrypt` call fails. There, Auth sets `emailAndPassword.password` to the scrypt of `@noble/hashes`, with Better Auth's default parameters and `salt:key` format. A hash made on another host verifies in the WebContainer, and the other way around. Auth logs one `[vitehub] Auth hashes passwords with the scrypt of @noble/hashes` line when it first builds its options. Hashing is slower (about 3 seconds per sign-up or sign-in). A `hash` or `verify` function in the Auth Definition always wins. Other hosts keep Better Auth's default.

Read the complete [Auth guide](https://vitehub.dev/docs/auth), [Auth Users and Agent Invokers](https://vitehub.dev/docs/agents/invokers), the [host support matrix](https://vitehub.dev/docs/hosts/support-matrix), and the project's [pre-1.0 security policy](https://github.com/vite-hub/vitehub/blob/main/SECURITY.md).

## Auth event log

Opt in with `events: { store: createDatabaseAuthEventStore({ db }) }` in `defineAuth()`. The store takes a SQLite or Postgres Drizzle database. Node SQLite, libSQL, Cloudflare D1, and Postgres use the same table and queries. No event database is needed when the option is absent or `false`.

The default retention is 90 days and 100,000 records. Reads enforce both limits immediately, and appends physically prune expired and excess rows in bounded 500-row batches (age cleanup runs at most once per minute; count cleanup runs on every append up to 100 records and is sampled above that). Override `retention.maxAgeMs` or `retention.maxRecords`, or use `retention: false`. IP addresses are discarded. User agents become a coarse device class. Admin updates store field names, not secret values.

Use `listAuthEvents(filters)` and `aggregateAuthEvents({ from, to })` from `@vite-hub/auth/server`, or use the store directly. The readers return `[error, data]`: `AUTH_EVENT_QUERY_INVALID` for invalid filters and `AUTH_EVENT_READ_FAILED` for a store failure. Lists use cursor pagination and one SQL query after initialization. Aggregates use one statement for a consistent snapshot and count distinct users over the whole window. `@vite-hub/auth/runtime/console` exports these readers for the Console. No Console UI is added.

For `vitehub auth events`, configure `events.authorize`. The read endpoint requires a session and an explicit `true` result. Give the CLI the Auth base URL with `--url`, and the session cookie through `VITEHUB_AUTH_COOKIE`.

When a listener takes `auth.event`, the built-in store on a ViteHub Database saves the delivery and the audit row in the same batch or transaction. If that fails, Auth tries to save the audit row alone with the same ID. If the retry inserts a new row, Auth emits the event after the write, as it does for custom stores. It retries a failed event save once with the same key. If the process stops between those two steps, the audit row can exist without a delivery. Calling `store.append()` directly only writes to the log.

Event writes are separate from auth mutations. Storage failures warn with `AUTH_EVENT_WRITE_FAILED` and do not reject a completed auth action. `impersonation.started` is the exception: without its record, the impersonation does not start. Read [Auth event log](https://vitehub.dev/docs/auth/events) for the event list, metric definitions, privacy rules, retention, and coverage limits.

## Auth Console

The primary Auth Definition adds an Auth section to the ViteHub Console. It lists users, active sessions, organizations, and approved OAuth clients. Better Auth additional fields become columns. Set `console.fields.<name>.editable` to allow edits, `console.columns` for batch computed values, and `console.roles` or `console.actions` for read-only policy with a reason. `console.roles.read` gives the Console roles that the app computes, for labels and the Admins filter, without writing them. `console.access` holds short descriptions of the app's sign-in rules.

`getAuthConsoleForRequest(request)` from `@vite-hub/auth/server` exposes the same inspection API to trusted server code. Changes use Better Auth's plugin APIs. Impersonation is off unless the host passes `{ impersonation: true }` as the third argument, as `console.impersonation` does, and it needs `events.store`.

With Better Auth's admin plugin, Auth bounds every impersonation session. It never refreshes past `impersonationSessionDuration`, and it cannot create OAuth, MCP, or device grants, API keys, passkeys, passwords, email or phone number changes, username changes, linked accounts, two-factor settings, one-time tokens, or another impersonation. It also cannot unlink an account, or read or refresh a linked account's provider tokens (`403`, `IMPERSONATION_FORBIDDEN`). Server code reads `session.impersonatedBy`; `useUserSession()` gives `impersonatedBy` and `stopImpersonating()`. Read [Auth Console](https://vitehub.dev/docs/auth/console) for the full contract and the OAuth grant revocation limit.

Overview shows database totals and, with `events.store`, active users, a 30-day chart, sign-in methods, and recent events. Activity filters event groups and subject users before cursor pagination. User panels include recent events. Both pages show the `events.store` setup when recording is disabled. Server callers use `inspect.overview()` and `inspect.activity({ group, userId, cursor, limit })`. Manual hosts pass their event store as the third argument to `createAuthConsole(auth, consoleOptions, eventStore)`.
