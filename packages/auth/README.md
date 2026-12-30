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

Without `database`, a development server keeps users and sessions in process memory. A production build without `database` or `preset` fails with `AUTH_C0063`. Read [Configure Auth](https://vitehub.dev/docs/auth/configure) for database storage, stateless sessions, account deletion, admin setup, sign-up modes, members, proxy headers, `forwardAuth()`, and `mcpOAuth()`.

## Documentation

- [Configure Auth](https://vitehub.dev/docs/auth/configure): `authDatabase()`, `deleteAccount`, `firstUserAdmin`, `VITEHUB_ADMINS`, `VITEHUB_ADMIN_CLAIM`, sign-up mode, `VITEHUB_MEMBERS`, `stateless()`, `session.onRefresh`, `forwardAuth()`, `mcpOAuth()`, and storage adapters.
- [Auth server and Vue API](https://vitehub.dev/docs/auth/server-api): `withAuth()`, `withAuthorization()`, `withAnonymousAuthorization()`, `requireAuth()`, `requireAuthorization()`, `authMiddleware()`, `useAuth()`, `signOut()`, `checkCaller()`, `requireCaller()`, `checkGitHubOrgMember()`, `checkAuthMember()`, `useUserSession()`, `defineAuthClient()`, `extendAuth()`, `extendAuthClient()`, and evlog outcomes.
- [Abilities](https://vitehub.dev/docs/auth/abilities): shared rules in `shared/abilities.ts`, `requireAbility()`, `can()`, `useAbility()`, and `<AuthPermission>`.
- [Protect pages in Nuxt](https://vitehub.dev/docs/auth/protect-pages): `definePageMeta({ auth })`, `access.pages`, and server session hydration.
- [Auth event log](https://vitehub.dev/docs/auth/events): `createDatabaseAuthEventStore()`, `listAuthEvents()`, `aggregateAuthEvents()`, retention, and CLI access.
- [Auth Console](https://vitehub.dev/docs/auth/console): Console sections, `getAuthConsoleForRequest()`, and impersonation limits.
- [Auth hosts](https://vitehub.dev/docs/auth/hosts) and [Auth limits and errors](https://vitehub.dev/docs/auth/limits-and-errors): generated output, manual mounting, production checks, refusal bodies, and error codes.
- [Auth Users and Agent Invokers](https://vitehub.dev/docs/agents/invokers): `authenticated()` and `agentAuth.user()`.
- [Testing](https://vitehub.dev/docs/development/testing): `hub.signIn()` and `signIn()` from `@vite-hub/auth/test`.

## Package notes

- **Schema generation (`@vite-hub/auth/schema`)**: `authDatabase()` contributes `authSqliteSchema` / `authPostgresSchema` (including `passkey()` from `@better-auth/passkey`) and Drizzle relations `authSqliteRelations` / `authPostgresRelations` to `.vitehub/auth/schema.ts` via `createAuthSqliteSchema(options, existing)` or `createAuthPostgresSchema()`. Each table gets a relation to each table it references and the reverse one, with the names that Better Auth reads, such as `session.user` and `user.sessions`, so `db.query` and Better Auth `advanced.database.joins` work. With `advanced.database.joins`, the adapter fails with `AUTH_C0056` when the Database lacks one of these relations, for example because an additional field has its name. On SQLite, JSON and array columns also read values written as JSON text by the classic Better Auth Drizzle adapter, and `createAuthSqliteSchema(options, existing)` reads the latest migration snapshot so defaults, unique keys, indexes, and foreign keys stay intact without rebuilding tables.
- **Reuse the Auth instance**: Requests with equal resolved options share one Better Auth instance, and a change to a variable that it uses, such as `VITEHUB_SECRET`, gives a new one. Functions, adapters, and bindings compare by identity, so create plugins and other adapters outside the callback when they do not depend on the request. `defineAuth(({ env, requestOrigin }) => ({ baseURL: requestOrigin, secret: env.SECRET }), { cacheByInput: true })` runs the callback once for requests with equal inputs, and the Auth route, the guards, and `useAuth()` share its options. Use it only when the callback and all returned hooks depend on `env`, `requestOrigin`, and stable configuration: the context has no `request`. Changes to the environment, bindings, origin, or Auth secrets invalidate reuse. Leave it off for request-specific hooks or mutable configuration.
- **Members helper**: `hasAuthMembers(context)` from `@vite-hub/auth/server` reports whether an Auth context applies `VITEHUB_MEMBERS`. In a route, pass `await useAuth(request).$context`; in a Better Auth hook, pass `ctx.context`.
- **Route access and startup**: Generated route middleware uses `createAuthAccessHandler(routes, definition?, publicRoutes?)` from the internal `@vite-hub/auth/internal/server` entry. `access.routes` must be a dense array: empty slots, including commented-out entries that leave commas, fail configuration. An invalid `role` on a page or a route fails with `AUTH_ACCESS_ROLE_INVALID`. Generated startup code imports `@vite-hub/auth/runtime/server` without Better Auth; import `@vite-hub/auth/server` in routes rather than plugins or global middleware to keep Better Auth out of startup.
- **Sign-out route check**: When `access.signIn` has a provider, `GET <basePath>/sign-out` refuses cross-site or same-site requests (`Sec-Fetch-Site`) and prefetch or prerender requests (`Sec-Purpose`) with `403`.
- **Rate-limit wildcards**: By default, Better Auth counts only static endpoints. To limit a parameterized route such as `/callback/:id`, add a wildcard such as `/callback/*` in `rateLimit.customRules`.
- **Guard cookies and caches**: On a plain Fetch host, access middleware, `requireAuth()`, `requireAuthorization()`, `requireAbility()`, and `can()` leave Better Auth cookies in `res.headers` of the Standard Context of the Request; copy those headers to your `Response`. When a guard sees the route response, it adds `private` to `Cache-Control` (removing `public` and `s-maxage` while keeping directives such as `max-age`) unless `private` or `no-store` is already present. Access middleware and inline guards request `no-store`.
- **Nuxt internals**: `@vite-hub/auth/nuxt` is internal (`vite-hub/nuxt` loads it; do not add it to Nuxt `modules`). The Auth entry plugin is about 2 KB gzipped, and the browser downloads Better Auth's client only when the page uses it. Only the latest navigation decides: when a newer one starts before the session read answers, the guard ignores the answer. `access.pages` attaches one `vitehub-auth-role-<i>` middleware per distinct role, and the module adds `auth` to Nuxt `experimental.extraPageMetaExtractionKeys` for `AUTH_GUARDED_PAGE_CACHED`.
- **Test helper**: `@vite-hub/auth/test` exports `signIn()` for standalone package tests without `vite-hub/test`.
- **Passwords in a WebContainer**: In a StackBlitz WebContainer where `node:crypto` `scrypt` fails, Auth sets `emailAndPassword.password` to the scrypt of `@noble/hashes` with Better Auth's default parameters and `salt:key` format, logging `[vitehub] Auth hashes passwords with the scrypt of @noble/hashes` once (about 3 seconds per hash). A custom `hash` or `verify` function in the Definition always wins.
- **Auth event outbox**: When a listener takes `auth.event`, the built-in store on a ViteHub Database saves the delivery and the audit row in the same batch or transaction. If that fails, Auth retries the audit row alone with the same ID and emits after a new insert, retrying a failed event save once with the same key. If the process stops between those steps, the audit row can exist without a delivery. Calling `store.append()` directly only writes to the log.
- **Client type**: Zero-config composables share ViteHub's default client typed as `RegisteredAuthClient` (generated in `.vitehub/types/auth.d.ts`, importing types only and no server code). After hydration, `useUserSession()` reads the session again when it can have changed: after a call such as `signOut()` or `refresh()`, when the tab shows again or the network comes back, when another tab changes it, when Better Auth's `refetchInterval` passes, or when it expires. It waits while the browser is offline.
- **Console options and manual host**: `console.fields.<name>.editable` enables field edits, `console.columns` adds batch computed columns, `console.roles` or `console.actions` sets read-only policy with a reason, `console.roles.read` supplies computed roles for labels and the Admins filter without writing them, and `console.access` holds short descriptions of sign-in rules. Manual hosts pass their event store as the third argument to `createAuthConsole(auth, consoleOptions, eventStore)`.

Read the complete [Auth guide](https://vitehub.dev/docs/auth), the [host support matrix](https://vitehub.dev/docs/hosts/support-matrix), and the [pre-1.0 security policy](https://github.com/vite-hub/vitehub/blob/main/SECURITY.md).
