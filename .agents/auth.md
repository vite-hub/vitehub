# Auth (`packages/auth`)

Read [README.md](README.md) for the purpose of this doc and its rules. Paths are relative to `packages/auth/`.

## Invariants

**A production request needs a real secret.** Outside a development server, a missing secret or Better Auth's public default secret fails with `AUTH_SECRET_MISSING` (`src/secret.ts:40`, `src/runtime-options.ts:254`, #5661, `test/runtime-options.test.ts:299`). Do not add a fallback secret.

**The Origin and CSRF checks stay on in test mode.** Only an explicit `advanced.disableOriginCheck` turns them off (`src/runtime-options.ts:117`). Better Auth turns them off when `TEST` or `NODE_ENV=test` is set, and a test-mode server that serves real requests accepted a cross-origin sign-up (#5891, `test/origin-check.test.ts:32`).

**Users stay in memory only on a development server or with `database: "memory"`.** Other Definitions without a Database fail with `AUTH_C0063`, except a `stateless()` preset, which keeps no users, at runtime and in the Nitro build (`src/runtime-options.ts:179`, `src/vite.ts:348`, `src/database-options.ts:32`, #4246, `test/runtime-options.test.ts:179`). All instances of one Definition share one memory store, because Auth makes an instance for each request (`src/runtime-options.ts:62`, `:180`, #3221, `test/server.test.ts:234`).

**`database` and `secondaryStorage` take only a Better Auth adapter, or `"memory"` for `database`.** `true`, `{ name, dedicated }`, and `{ store }` fail with `AUTH_C0061` and `AUTH_C0062` (`src/runtime-options.ts:159`, `:162`, #4213, `test/runtime-options.test.ts:157`). These shapes created no storage, so a Definition that looked persistent kept its users in memory.

**`authDatabase()` turns the app Database on.** `usesAuthDatabase` finds it in the Definition (`src/config.ts:721`). A build with `database: false` fails with `AUTH_DATABASE_DISABLED` (`src/vite.ts:492-493`, #5795, `test/vite.test.ts:784`).

**By default, Auth reads the client address only from the host header `x-vitehub-client-address`.** It removes a value that the client sent (`src/client-address.ts:47-48`) and does not read `X-Forwarded-For`, also with `trustedProxyHeaders` (`src/runtime-options.ts:119`, #3555, #4690, `test/rate-limit.test.ts:128`). A Definition that sets `advanced.ipAddress.ipAddressHeaders` replaces this default with its own list (`src/runtime-options.ts:118`), so check that list when you audit a Definition. `X-Forwarded-For` is set by the client, so a client could choose its rate-limit bucket and `session.ipAddress`. `vitehub({ trustProxy })` sets the header from the proxy's value.

**The rate limiter is on outside a development server**, also without `NODE_ENV=production` (`src/runtime-options.ts:103`, #3555, `test/rate-limit.test.ts:72`). Better Auth turns it on only for `NODE_ENV=production`, so a Worker had no limit.

**The limiter counts only endpoints that the instance serves.** `endpointRateLimitRules` wraps the app rules and adds a catch-all that skips unknown paths (`src/runtime-options.ts:104`, `src/rate-limit-endpoints.ts:68`, #6047, `test/rate-limit.test.ts:179`). A wildcard rule is also stored under a `vitehub:window:<window>` key, because Better Auth reads the rule objects to expire counters (`src/rate-limit-endpoints.ts:66`, `test/rate-limit.test.ts:296`).

**Access routes match the path that the Nitro router reads.** The middleware runs `canonicalAccessPath` on the request path, and the route goes through the same function (`src/runtime/server.ts:85`, `src/application-path.ts:41`). Nitro decodes needless escapes and drops one trailing slash, so `/api/%62illing` passed the check before #4288 (`test/access-route-paths.test.ts:20`).

**An access route is a literal path with an optional final `/**`.** `accessRouteSyntaxError` refuses `*`, `:name`, dot segments, and their encoded forms with `AUTH_C0068`, in `defineAuth()` and in the build (`src/application-path.ts:55`, `src/definition.ts:59`, `src/config.ts:519`, `test/access-route-paths.test.ts:104`). The middleware does not read pattern syntax, so `/api/users/:id` guarded nothing.

**A `GET` access rule also guards `HEAD`**, because H3 runs the GET handler for HEAD. The route cache keeps the same rule (`src/runtime/server.ts:90`, `src/route-rule-cache.ts:49`, `test/access-route-paths.test.ts:90`).

**The Auth route is always public.** When `access.routes` is not empty, `accessPublicRoutes` gives the generated middleware the Auth route and `access.public` (`src/vite.ts:228`, `test/vite.test.ts:671`). Without it, a `/**` rule puts sign-in and the OAuth callback behind the session check.

**Guards send the session cookies of Better Auth.** The session read uses `returnHeaders: true` (`src/session.ts:66`), and each guard result goes through `sendSessionCookies` (`src/internal/server.ts:1005`, #4550, `test/session-cookies.test.ts:161`). Without them, a renewed session keeps a stale cookie and an ended session keeps its cookies.

**A Better Auth refusal keeps its status.** An invalid API key answers with Better Auth's 401 or 403, not a 500 (`src/internal/server.ts:871`, #4941, `test/api-key-refusal.test.ts:37`).

**The Console does not renew the actor's session.** It sends `disableRefresh: true`, because the actor's browser gets none of the cookies (`src/console-runtime.ts:465`, #4590).

**`publicUrl` decides the base URL, not the Host header.** A Host that is not an origin of `vitehub({ publicUrl })` fails with `AUTH_R0022` (`src/runtime-options.ts:314`, #4293, `test/server.test.ts:131`). A forged Host otherwise set the links of password-reset mails.

**A request that the server sends to itself uses the page origin.** SSR `useFetch` and relative server requests start at `http://localhost`. `clientRequest` gives Auth the client request (`src/runtime-options.ts:278`), and the Nitro plugin that wraps the fetch entry must stay registered (`src/vite.ts:381`, #5122, #5417, `test/client-request.test.ts:99`). Without it, Auth reads the wrong cookie name and answers 401 on https.

**A development server without an Auth URL builds Auth for each request origin** (`src/auth-instance.ts:121`, #5806, `test/request-log.test.ts:325`). A shared dev instance has no origin, so absolute links break.

## MCP tokens

- **`offline_access` grants outlive the session.** Skip the session check for a token with that scope, because the refresh grant copies the first session id into each new token (`src/mcp-token.ts:252`, #3562, `test/mcp.test.ts:210`).
- **The forwarded origin counts only with `advanced.trustedProxyHeaders`** (`src/mcp-token.ts:177`, #5995, `test/mcp.test.ts:125`).
- **An app access token names one resource of the request origin, and the path does not always restrict it.** `appResourceAt` takes the resource with the longest matching path, then the exact query, then the one without a query (`src/mcp-token.ts:193`, `:196`, #5689, `test/mcp.test.ts:507`). When the origin has only one resource, Auth uses it for every path. When no resource path matches, Auth uses the first resource of the origin (`src/mcp-token.ts:198`, `:204`). Do not rely on `requireCaller()` to refuse a token because of the route path.
- **`requireCaller()` reads a bearer as an MCP token only when it is a JWS and `mcpOAuth()` has resources** (`src/internal/server.ts:1203`, #5005, `test/mcp.test.ts:600`). Other bearers are sessions.

## Easy to break

- **The request logger in Better Auth hooks.** When `addressedRequest` replaces a request, keep its `context`. Evlog reads the logger from `ctx.request.context.log` (`src/client-address.ts:52-54`, #6946, `test/request-log.test.ts:68`).
- **Exports of `#vitehub/auth/server`.** Each name that generated code imports must be in the module source (`src/vite.ts:214`, `test/vite.test.ts:155`, #5203). Declare its type as `export const x: typeof import(...).x` (`src/vite.ts:299`, #5201). TypeScript drops an `export ... from` with a file path (TS2439), and the importers get `any`.
- **`#vitehub/auth/client` always has the generated shape.** The default client of the React and Svelte entries reads `extensions` from it, so the plugin serves `renderAuthClientModule()` also without `auth.client.ts` and without an extension file (`src/vite.ts:639`, `src/internal/default-client.ts:5`, `test/client-build.test.ts`). The unit tests alias the id to `empty-client.ts`, which hid a build error in 0.17.1.
- **Virtual module ids for the browser.** A client module id has no `#` (`src/vite.ts:44`, #4610). The browser cuts the `/@id/` URL at `#`, so the client entry did not load.

## Rejected designs

- **Read `X-Forwarded-For` when `trustedProxyHeaders` is set.** The client chose its own address (#4690).
- **Take the base URL from the Host header when `publicUrl` is set** (#4293).
- **Placement objects in `database`.** No build step read them, so users stayed in memory (#4213).
- **Patterns in access routes.** The middleware read them as literal paths and guarded nothing (#4288).
- **Read the SSR session through `useRequestFetch().native`.** The request origin changed, so guarded pages got 401 on https (#5122, #5417).

## Fast check

| Command (from the repository root) | Time |
| --- | --- |
| `corepack pnpm --dir packages/auth run typecheck && corepack pnpm --dir packages/auth exec vp test run test/definition.test.ts test/runtime-options.test.ts test/access-route-paths.test.ts test/session-cookies.test.ts test/published-types.test.ts` | About 35 s with a cached build (7 s + 28 s) |

Before you push, also run the package `test` script, as [CONTRIBUTING.md](../CONTRIBUTING.md) says.
