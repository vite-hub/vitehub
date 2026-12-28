---
title: Auth server API
description: Read sessions, call Better Auth, and guard routes from server and Vue code.
navigation.title: Server API
navigation.order: 4
icon: i-lucide-code-2
---

## Public imports

| Import | Use |
| --- | --- |
| `createDatabaseAuthEventStore` from `vite-hub/auth` | Create the opt-in SQLite, D1, or Postgres [event log](/docs/auth/events). |
| `getAuthEvents`, `listAuthEvents`, `aggregateAuthEvents` from `vite-hub/auth/server` | Read events and daily counts from server code. |
| `defineAuth` from `vite-hub/auth` | Declare the Primary Auth Definition. |
| `checkGitHubOrgMember` from `vite-hub/auth` | Check that a GitHub token belongs to an active [organization member](#github-organization-membership). It returns `[error]` with the reason when it fails. |
| `stateless` from `vite-hub/auth/presets` | Keep sessions in encrypted cookies, [with no database](/docs/auth/configure#sessions-without-a-database). |
| `hubAuth` from `@vite-hub/auth/vite` | The plugin that `vitehub({ auth })` adds, for `vitehub()` and library authors. It adds Auth discovery, the route, and generated server aliases. |
| `useAuth` from `vite-hub/auth/server` | Use the Better Auth instance in server code. |
| Default export of `vite-hub/auth/server` | The Auth route as a Fetchable, `{ fetch(request) }`. Mount it when you set `route: false`. |
| `handleAuth`, `createAuthHandler` from `vite-hub/auth/server` | Mount or call the Auth handler manually. |
| `withAuth` from `vite-hub/auth/server` | Run a handler only when a session exists. |
| `withAuthorization` from `vite-hub/auth/server` | Run a handler only after `true` or an `authorize` callback accepts the request. Never redirects to sign-in. |
| `requireAuth`, `requireAuthorization` from `vite-hub/auth/server` | Check the session inside a handler. They return the checked session or throw an HTTP error. |
| `authMiddleware` from `vite-hub/auth/server` | Check the session in route `middleware`, before H3 validates the request. See [Check access before validation](#check-access-before-validation). |
| `checkCaller` and `requireCaller` from `vite-hub/auth/server` | Return who calls: a person with a session or an Agent with an [MCP access token](/docs/auth/configure#sign-mcp-clients-in). See [Tell a person from an Agent](#tell-a-person-from-an-agent). |
| `requireServiceToken`, `checkServiceToken` from `vite-hub/env` | Check the bearer token of a route that a script or a runner calls. No session and no Auth setup. See [Service tokens](/docs/env/service-tokens). |
| `defineAbilities`, `deny`, `guest` from `vite-hub/auth/abilities` | Write the rules of `shared/abilities.ts`. See [Abilities](/docs/auth/abilities). |
| `requireAbility`, `can`, `AbilityError` from `vite-hub/auth/server` | Check a rule of `shared/abilities.ts` in server code. |
| `useAbility`, `AuthPermission` from `vite-hub/auth/vue` | Check a rule of `shared/abilities.ts` in Vue. `useAbility()` returns `can()`, `cannot()`, `authorize()`, and `ready`. |
| `useUserSession`, `createAuthClient`, `loadAuthClient` from `vite-hub/auth/vue` | Read session state and call Better Auth from Vue. Better Auth loads on first use. |
| `defineAuthClient` from `vite-hub/auth/vue` | Set the [client plugins](#client-plugins) of the default client in `auth.client.ts`. |
| `AuthProvider`, `useUserSession`, `useAbility`, `AuthPermission` from `vite-hub/auth/react` | The same session state and ability checks in React. See [React and Svelte](#react-and-svelte). |
| `provideAuthClient`, `useUserSession`, `useAbility`, `AuthPermission` from `vite-hub/auth/svelte` | The same session state and ability checks in Svelte 5. |
| `browserSession` from `vite-hub/auth/server` | Remove the session token from a session before a loader sends it to the page. |
| `authenticated` from `vite-hub/auth/agent` | Turn a Better Auth session into an Agent Invoker (who calls the Agent). |
| `agentAuth` from `vite-hub/auth/agent` | The `auth` primitive that generated Agent routes pass to Capabilities. `agentAuth.user(actor)` reads the Auth user from `actor.meta.authUserId`, else from the `id` of an `authUser` Actor, or returns `null`. `authenticated()` sets `authUserId` for a request with a session, and for a run without a request that names `{ id, kind: "authUser" }` in `context.invoker`, such as a Schedule run. Channel and anonymous Actors have none, unless your `invoker.resolve` adds it. |
| `getViteHubErrorShape` from `vite-hub/runtime` | Handle missing sessions and provider failures by Auth error code. |

## Use it at runtime

ViteHub mounts the Auth route at `/api/auth/**`, so same-origin apps need no route file.

In Vue, `useUserSession()` gives you `user`, `session`, sign-in and sign-out actions, the `loggedIn`, `pending`, and `ready` refs, and the Better Auth `client`. All components share one session state, so a list of 100 rows that call `useUserSession()` makes one Better Auth subscription. `await refresh()` reads the session again, updates every component, and returns the session, or `null` without one. Calls at the same time share one read. On the server, `refresh()` returns the session that the server read for the request. `ready` is `true` after the first read, and stays `true` while a later read runs. In Nuxt, the composables start with the session that the server read, and the browser reads it again only when it can change, such as when the tab shows again or another tab signs out.

In Nuxt, `useUserSession()` uses the Definition's `basePath` below `app.baseURL`, such as `/app/auth` for `basePath: '/auth'` below `/app/`. In the browser, they follow a `NUXT_APP_BASE_URL` that you set at runtime.

In Nuxt, a client call during server rendering, such as `listSessions()` in `<script setup>` or `useAsyncData()`, calls the app in-process with the visitor's cookie. The page renders the data on the server, and a session cookie that Better Auth refreshes reaches the browser with the page. A client with its own `baseURL` or `fetchOptions.customFetchImpl` keeps them, so its server calls do not carry the visitor's cookie. Better Auth's origin check refuses a `POST` call during server rendering with `403`, so make calls that change data in the browser. A prerendered or cached page renders without the visitor's cookie, so its calls answer as signed out.

`signOut()` signs out with Better Auth and sets `user` and `session` to `null` at once, in every component. Pass `redirectTo` to open a page after the sign-out:

```vue [src/components/UserMenu.vue]
<script setup lang="ts">
import { useUserSession } from 'vite-hub/auth/vue'

const { loggedIn, user, signOut } = useUserSession()
</script>

<template>
  <button v-if="loggedIn" @click="signOut({ redirectTo: '/' })">
    Sign out {{ user?.name }}
  </button>
</template>
```

- Nuxt opens `redirectTo` with `navigateTo()`. A plain Vue app loads it with `location.assign()`.
- Without `redirectTo`, in Nuxt, a page with `definePageMeta({ auth: 'user' })` sends the visitor to its login page, as the page guard does. Other pages stay open.
- Better Auth gets the other options, such as `fetchOptions`, and `signOut()` returns its result. When the sign-out fails, the session and the page stay.
- When the server answers with the provider's sign-out page, such as with OpenID Connect logout, `signOut()` opens that page in place of `redirectTo`, but only an `http:` or `https:` page. Better Auth's `callbackURL` option sets the page after that. With `disableRedirect: true`, `signOut()` returns that page in `data.url` and opens `redirectTo`.

To forget data of the person after a sign-out, register a listener with `onSignOut()`. `signOut()` calls it in the browser after the server ended the session, waits for it, and then opens the next page or the provider's sign-out page. It returns a function that stops the listener. With [Device](/docs/device/browser-api#nuxt) in Nuxt, ViteHub adds `onSignOut(() => setDeviceAccount(null))` for you. With [Sync](/docs/sync/vue#accounts-and-sign-out) in Nuxt, it also adds `onSignOut(() => clearSync({ keepWrites: true }))`.

```ts [src/main.ts] fragment
import { onSignOut } from 'vite-hub/auth/vue'

onSignOut(() => localStorage.removeItem('drafts'))
```

### React and Svelte

`vite-hub/auth/react` and `vite-hub/auth/svelte` export the same names as `vite-hub/auth/vue`: `createAuthClient`, `loadAuthClient`, `authClient`, `defineAuthClient`, `extendAuthClient`, `useAuthClient`, `useUserSession`, `onSignOut`, `useAbility`, and `AuthPermission`. React needs `react` 18 or 19, and Svelte needs `svelte` 5.31 or later. Better Auth loads on first use.

In React, `useUserSession()` returns plain values that follow the session. In Svelte, it returns one object, so read `session.user` from it: a destructured value does not update.

To render the session on the server, read it in the loader of the page and give it to the provider. `browserSession()` removes the session token, which the browser must not see. With a session, or `null` for a signed-out visitor, the page renders settled on the server and the browser sends no first request. Without the `session` option, the session is pending on the server and the browser reads it once.

In Svelte, the lazy client's `useSession()` and plugin hooks return readable stores with `get()`, `value`, `subscribe()` and `listen()`. Listeners receive the current and previous values. Only `subscribe()` calls the listener immediately.

The session initializes the browser store once per client. If a server action changes the session, call `refresh()` on the object from `useUserSession()` in React or Svelte after the action completes. A later loader result alone does not replace the live session.

::tabs
:::tabs-item{label="React"}
```tsx [app/root.tsx] fragment
import { AuthProvider } from 'vite-hub/auth/react'
import { browserSession, useAuth } from 'vite-hub/auth/server'
import { Outlet, useLoaderData } from 'react-router'

export async function loader({ request }: { request: Request }) {
  const session = await useAuth(request).api.getSession({ headers: request.headers })
  return { session: browserSession(session) }
}

export default function App() {
  const { session } = useLoaderData<typeof loader>()
  return <AuthProvider session={session}><Outlet /></AuthProvider>
}
```

```tsx [app/components/UserMenu.tsx] fragment
import { useUserSession } from 'vite-hub/auth/react'

export function UserMenu() {
  const { loggedIn, user, signOut } = useUserSession()
  if (!loggedIn) return null
  return <button onClick={() => signOut({ redirectTo: '/' })}>Sign out {user?.name}</button>
}
```
:::

:::tabs-item{label="Svelte"}
```ts [src/routes/+layout.server.ts] fragment
import { browserSession, useAuth } from 'vite-hub/auth/server'

export async function load({ request }: { request: Request }) {
  const session = await useAuth(request).api.getSession({ headers: request.headers })
  return { session: browserSession(session) }
}
```

```svelte [src/routes/+layout.svelte]
<script lang="ts">
  import { provideAuthClient, useUserSession } from 'vite-hub/auth/svelte'

  let { data, children } = $props()
  provideAuthClient({ session: data.session })
  const session = useUserSession()
</script>

{#if session.loggedIn}
  <button onclick={() => session.signOut({ redirectTo: '/' })}>Sign out {session.user?.name}</button>
{/if}
{@render children()}
```
:::
::

The provider keeps the session of one request apart from every other request. On the server, a hook outside a provider has no session.

### Sign in and out with a link

When `access.signIn` is a provider, the Auth route also answers two `GET` paths below the Auth Base Path. Link to them from any page:

```html
<a href="/api/auth/sign-in?redirect=/docs">Sign in with GitHub</a>
<a href="/api/auth/sign-out?redirect=/">Sign out</a>
```

- `/api/auth/sign-in` starts the `access.signIn` sign-in and comes back to `redirect`. Without `redirect`, it comes back to `access.afterSignIn`, or `/`. A visitor who is signed in goes to `redirect` at once.
- `/api/auth/sign-out` ends the session and goes to `redirect`, or `/`. It refuses a request from another site with `403`, so a link on another site cannot sign out your visitors. The browser's `Sec-Fetch-Site` header tells where the request comes from. A prefetch or prerender of the link also gets `403`, so the session ends only on a click.
- `redirect` must be a path of the app, such as `/docs?tab=api`. A full URL, `//host`, or `/\host` gets `400`. Below Nuxt's `app.baseURL`, such as `/app/`, `redirect=/docs` opens `/app/docs`, the same path that the page guard sends.
- The paths are below the Auth Base Path and Nuxt's `app.baseURL`, so they never collide with a page of the app. The Nuxt page guard sends a visitor to `/api/auth/sign-in?redirect=<the page>` itself.
- Without a provider in `access.signIn`, Better Auth answers these paths with `404`.

For a sign-out route of your own, call `signOut(event)` from `vite-hub/auth/server`. It ends the session and returns the response that clears the session cookies:

```ts [server/routes/logout.get.ts]
import { signOut } from 'vite-hub/auth/server'
import { defineHandler } from 'vite-hub/server'

export default defineHandler(event => signOut(event, { redirectTo: '/login' }))
```

- With `redirectTo`, the response is a `303` redirect to that page. Without it, the response is `204`. Return it from the route, so the browser gets the cookies.
- If Better Auth returns a provider logout URL, the response redirects there first and passes `redirectTo` as the return URL.
- `redirectTo` must be a path of the app, such as `/login`. Another site fails with `AUTH_SIGN_OUT_REDIRECT_INVALID`.
- A request without a session gets the same response.

### Client plugins

To use Better Auth client plugins, such as `adminClient()`, export their options from `app/auth.client.ts` in a Nuxt app, or from `auth.client.ts` in the Vite root. The default client, `useUserSession()`, `useAuthClient()`, and the Nuxt page guard then use one client with these plugins. Auth loads one file. When the Nuxt app has none, one layer can supply `app/auth.client.ts`. A layer file that Auth would not load fails the build with `AUTH_LAYER_CLIENT_IGNORED`.

```ts [app/auth.client.ts]
import { adminClient } from 'better-auth/client/plugins'
import { defineAuthClient } from 'vite-hub/auth/vue'

export default defineAuthClient({
  plugins: [adminClient()],
})
```

```vue [app/pages/admin.vue]
<script setup lang="ts">
definePageMeta({ auth: 'user' })

const { client } = useUserSession()
const { data } = await client.admin.listUsers({ query: { limit: 10 } })
</script>
```

A Nuxt layer that does not own `app/auth.client.ts` adds its client plugins with `extendAuthClient()` in `app/auth.client.extend.ts`. The app can have the file too, and in a Vite app it is beside `auth.client.ts`. Auth adds the plugins after the ones of `auth.client.ts`: first the file of the app, then the files of the layers in Nuxt priority order.

```ts [layers/payments/app/auth.client.extend.ts]
import { adminClient } from 'better-auth/client/plugins'
import { extendAuthClient } from 'vite-hub/auth/vue'

export default extendAuthClient({
  plugins: [adminClient()],
})
```

- `extendAuthClient()` takes `plugins` only. Another option fails the build with `AUTH_EXTENSION_OPTION_INVALID`.
- Two files with a client plugin of the same id fail with `AUTH_DUPLICATE_PLUGIN` when the client loads.
- `defineAuthClient()` takes the options of Better Auth's `createAuthClient()`. ViteHub sets `basePath`. In Nuxt, it is the `basePath` of the Auth Definition, below `app.baseURL`.
- The client imports the file together with Better Auth, on first use, not when the app starts.
- ViteHub writes the type of the file to `.vitehub/types/auth.d.ts`, so `client.admin` and the other plugin endpoints are typed. Restart the dev server after you add or remove the file.

For a second client, or a custom `basePath` outside Nuxt, import `createAuthClient` from the same entry. It loads Better Auth on the first call, so it adds nothing to a page that does not sign in. `loadAuthClient(client)` returns Better Auth's own client for members such as `$store`. Without `basePath`, it uses the same path as the default client. A `basePath` that you set is used as it is, so include the app base path, such as `/app/auth`.

The default client has the user and session fields of your Auth Definition. See [Typed user fields](#typed-user-fields).

Better Auth loads on the first Auth request, or the first request an access route matches. Importing `vite-hub/auth/server` also loads it, so import it in routes, not in a Nitro plugin or global middleware. A cold start then does not compile it.

Server code reads the Better Auth instance of a request with `useAuth(event)` (for example `useAuth(event).api.getSession({ headers: event.req.headers })`). In development, if no Auth URL is configured, direct API calls use the request origin to make absolute links, such as password reset links.

The instance has the endpoints of your Auth Definition's plugins, without a cast. With `admin()` in `server/auth.ts`, this type-checks:

```ts [server/api/users.get.ts] fragment
import { requireAuthorization, useAuth } from 'vite-hub/auth/server'
import { defineHandler } from 'vite-hub/server'

export default defineHandler(async (event) => {
  await requireAuthorization(event, ({ user }) => user.role === 'admin')
  return useAuth(event).api.listUsers({ query: { limit: 20 }, headers: event.req.headers })
})
```

To protect a route, wrap its handler. The guard checks the request, and your handler runs only if the check passes, with the checked `authorization`. You write no `if`, so a forgotten one cannot run the protected action.

```ts [server/api/profile.get.ts]
import { defineEventHandler } from 'vite-hub/server'
import { withAuth } from 'vite-hub/auth/server'

export default defineEventHandler(withAuth((event, { user }) => ({ id: user.id })))
```

To check inside the handler, call `requireAuth(event)`. It returns the checked `authorization`, or throws an H3 `HTTPError` that rejects like `withAuth()`: `401`, or the `access.signIn` redirect for an HTML request. `requireAuthorization(event, authorize)` rejects like `withAuthorization()`: `401` without a session, `403` when `authorize` returns `false`, or an HTTP error from the callback's `Response`. The rest of the handler runs only after the check passes.

See [Read a refusal](/docs/auth/limits-and-errors#read-a-refusal) for the shared H3 refusal format (`SIGNED_OUT` and `FORBIDDEN`). For a `Response` from `authorize`, the inline guards also use H3's JSON error format. They keep the response status and headers, except `content-length`, which changes with the body. JSON object fields stay at the top level, and other JSON values become `data`. JSON media types, such as `application/problem+json`, stay unchanged. Text becomes `message` with a JSON content type. Use `withAuthorization()` when the response body must stay unchanged.

```ts [server/api/me.get.ts]
import { requireAuth } from 'vite-hub/auth/server'
import { defineHandler } from 'vite-hub/server'

export default defineHandler(async (event) => {
  const { user } = await requireAuth(event)
  return { id: user.id, email: user.email, name: user.name }
})
```

### Check access before validation

H3 applies `validate.query` and `validate.headers` before your handler runs. A guard inside the handler, such as `requireAuth(event)` or `withAuth()`, comes too late: a guest who sends a bad query gets `400`, and the error shows the values that your schema allows. Put `authMiddleware()` in `middleware`. H3 runs route middleware first, so the guest gets `401`:

```ts [server/api/inbox.get.ts]
import { defineValidatedHandler } from 'vite-hub/server'
import * as v from 'valibot'
import { authMiddleware, requireAuth } from 'vite-hub/auth/server'

export default defineValidatedHandler({
  middleware: [authMiddleware()],
  validate: { query: v.object({ view: v.picklist(['open', 'archived']) }) },
  handler: async (event) => {
    const { user } = await requireAuth(event)
    return { user: user.id, view: event.url.searchParams.get('view') }
  },
})
```

- `authMiddleware()` rejects like `requireAuth()`: `401`, or the `access.signIn` redirect for an HTML request. `authMiddleware(authorize)` rejects like `requireAuthorization()`: `401` without a session, and `403` when `authorize` returns `false`.
- It returns nothing when the check passes, so the route answers with its handler. Do not put `requireAuth` itself in `middleware`: H3 sends what a middleware returns, so a signed-in user gets the session object as the answer.
- `requireAuth(event)` in the handler gives you the user. It uses the session that the middleware read, so the request reads the session once.
- For path parameters, call H3's `getValidatedRouterParams(event, schema)` in the handler after checking access.
- `validate.body` and `readValidatedBody()` read the body only when your handler asks for it, so a guard on the first line of the handler runs before them. Call the guard before you read the body.
- `access.routes` also runs before validation, for every route that it matches.

### Tell a person from an Agent

`requireAuth()` accepts only a session. When your app also signs MCP clients in with [`mcpOAuth()`](/docs/auth/configure#sign-mcp-clients-in), call `requireCaller(event)`. It returns the caller, or throws a `401` `HTTPError` with the error code in `data.code`. `caller.kind` is `'browser'` for a person with a session, and `'agent'` for an MCP client with the person's access token:

```ts [server/api/notes/[id].delete.ts]
import { defineHandler, HTTPError } from 'vite-hub/server'
import { requireCaller } from 'vite-hub/auth/server'

export default defineHandler(async (event) => {
  const caller = await requireCaller(event)
  if (caller.kind === 'agent') {
    throw new HTTPError({ status: 403, message: `${caller.client.name ?? 'An Agent'} cannot delete notes. Do it in the browser.` })
  }
  return { deletedBy: caller.user.id }
})
```

| `caller.kind` | Fields |
| --- | --- |
| `'browser'` | `user`, the Better Auth user with the fields of your plugins, and `session`. |
| `'agent'` | `user`, the person who approved the client. `client: { id, name }`, such as `Claude Code`. `scopes`, the scopes the person approved. |

- When the Auth has MCP OAuth, `jwt()` and `oauthProvider()` with `resources` from `mcpOAuth()` or added by hand, an `Authorization: Bearer` JWT is checked as an MCP access token, with the checks of [`verifyMcpRequest()`](/docs/auth/configure#check-the-token-of-an-mcp-request). A cookie next to the token does not count. If the request origin has one resource, its token works on every route of that origin. With several resources, the longest resource path that matches the request on a whole path segment wins. At that path, an exact query match wins over a resource without a query. If neither matches, no token is accepted. A route outside every resource path accepts only tokens for the first resource of the origin.
- Another bearer token, such as a session token of `bearer()`, is read as a session. Without MCP OAuth, also with `disableJwtPlugin`, `requireCaller()` reads only the session.
- Both caller kinds omit user fields marked `returned: false`. With `advanced.trustedProxyHeaders` enabled, Auth uses the forwarded origin to match MCP resources.
- Errors are `AUTH_SIGNED_OUT` without a session or a token, and `AUTH_MCP_TOKEN_INVALID` for a token that fails a check.
- To branch on the error, call `checkCaller(event)`. It returns `[error, caller]` and does not throw.
- All calls for one request share one read, so middleware and the handler can both call it.

## Server helpers

| Helper | Description |
| --- | --- |
| `useAuth(event?)` | Returns the Better Auth instance of the app's Auth Definition for a request event or a Web `Request`. Leave out `event` only where no request exists, such as in a Schedule or a Queue job. |
| `handleAuth(input)` | Handles an Auth HTTP request. `input` is a Web `Request` or a request event with [Standard Context](/docs/reference/context#standard-context) properties, such as an H3 2 event in a ViteHub app. Auth reads the client address and the Cloudflare bindings from the Standard Context of the Request. A Request that Nitro did not create gets one that reads srvx `ip` and `runtime.cloudflare`. |
| `signOut(event, { redirectTo }?)` | Ends the session of the request. Returns a `303` redirect to `redirectTo`, or `204`, with the cookies that clear the session. |
| `createAuthHandler(definition)` | Creates a handler called as `handler(request, { clientAddress }?)`. Manual hosts pass the peer address for rate limiting and session IPs. |
| `withAuth(handler, definition?)` | Returns a handler that calls `handler(input, authorization)` when a session exists. Else it returns JSON `401` with the code `SIGNED_OUT`, or the sign-in redirect for an HTML request. |
| `withAuthorization(authorize, handler, definition?)` | Returns a handler that calls `handler(input, authorization)` when allowed. Else it returns JSON `401` (`SIGNED_OUT`) without a session, or refuses the request with `403` (`FORBIDDEN`) or a custom `Response`. |
| `withAnonymousAuthorization(authorize, handler, definition?)` | Like `withAuthorization()`, but a signed-out caller also reaches `authorize`, with `session` and `user` set to `null`. `false` returns JSON `401` (`SIGNED_OUT`) for a signed-out caller and `403` (`FORBIDDEN`) for a signed-in one. |
| `requireAuth(event, definition?)` | Returns the checked `authorization` when a session exists. Otherwise it throws an `HTTPError` with the status and headers of the `withAuth()` response. |
| `requireAuthorization(event, authorize, definition?)` | Returns the checked `authorization` when allowed. Otherwise it throws an `HTTPError` with the status and headers of the `withAuthorization()` response. |
| `authMiddleware(authorize?)` | Returns route middleware that returns nothing when the check passes. Otherwise it throws the error of `requireAuth()`, or of `requireAuthorization()` when you pass `authorize`. |
| `checkCaller(event, definition?)` | Returns `[error, caller]`: a person with a session (`kind: 'browser'`) or an Agent with an MCP access token (`kind: 'agent'`). See [Tell a person from an Agent](#tell-a-person-from-an-agent). |
| `requireCaller(event, definition?)` | Returns the caller of `checkCaller()`. Otherwise it throws an `HTTPError` with status `401` and the error code in `data.code`. |
| `requireAbility(event, name, ...args)` | Returns `authorization` when the [ability](/docs/auth/abilities) allows the caller. Else throws `AbilityError`, which H3 sends with status `401`, `403`, or the status of `deny()`, and `{ code, details }` in `data`. |
| `can(event, name, ...args)` | Returns `true` when the ability allows the caller, else `false`. |
| `checkAuthMember(userId, event?)` | Checks [`VITEHUB_MEMBERS`](/docs/auth/configure#choose-who-can-sign-in) for a user without a session. See [Check a member without a session](#check-a-member-without-a-session). |

`useAuth()` returns the instance typed from `server/auth.ts` in `.vitehub/types/auth.d.ts`. `AuthFor<typeof definition>` from `vite-hub/auth` names the instance type of another definition.

The `authorization` argument and the `requireAuth()` result are a frozen `{ request, session, user }` object. With the default Auth Definition, the generated registry types plugin and custom fields such as `user.role` from `admin()`. Additional session fields are optional because API-key sessions can omit them. Passing an explicit Definition gives you Better Auth's core fields rather than the default Definition's custom fields. Only the guards create this object.

For `access.routes` and `withAuthorization()`, only `true` lets a signed-in request reach the protected handler. To send a custom refusal, create it with the server runtime's global `Response`. A response from a separate Fetch implementation, such as the `undici` package, gets the default `403` instead.

### GitHub organization membership

`checkGitHubOrgMember(accessToken, org, options?)` returns `[undefined, undefined]` only when GitHub says the token's user is an active member of `org`. The token needs the `read:org` scope. A pending invitation, a non-2xx response, a network error, or a timeout returns `[error, undefined]`, so a failed check never lets a user in. An empty `org` throws `AUTH_GITHUB_ORG_REQUIRED`. It uses only `fetch` and Web Crypto, so it runs on Node, Workers, and other hosts.

| Option | Default | Use |
| --- | --- | --- |
| `cacheMs` | No cache | Keep a successful check this many milliseconds per token and organization. Failed checks are never kept. Cache keys are SHA-256 digests, not tokens, and expired keys are removed. |
| `timeoutMs` | `5000` | Stop the GitHub request after this many milliseconds. |

The cache is in memory, so each Worker isolate or server process has its own. The `error.code` tells the user why they cannot get in.

| `error.code` | When | What to do |
| --- | --- | --- |
| `AUTH_GITHUB_TOKEN_INVALID` | GitHub answers `401`, or there is no token. | Ask the user to sign in with GitHub again. |
| `AUTH_GITHUB_ORG_ACCESS_DENIED` | GitHub answers `403`, or `404` to a classic OAuth token without `read:org`. The organization uses SAML single sign-on that the token is not authorized for, or it restricts OAuth apps. | Ask the user to sign in again with `read:org` and to authorize single sign-on. |
| `AUTH_GITHUB_UNAVAILABLE` | A network error, a timeout, a `429` or `5xx`, a rate limit, or a body that is not a membership. | Answer `503` and ask the user to try again. |
| `AUTH_GITHUB_NOT_ORG_MEMBER` | GitHub answers `404`, or the invitation is pending. | Answer `403`. |

```ts [server/utils/require-team-member.ts]
import { HTTPError } from 'vite-hub/server'
import { checkGitHubOrgMember } from 'vite-hub/auth'

const statuses = {
  AUTH_GITHUB_TOKEN_INVALID: 401,
  AUTH_GITHUB_ORG_ACCESS_DENIED: 403,
  AUTH_GITHUB_NOT_ORG_MEMBER: 403,
  AUTH_GITHUB_UNAVAILABLE: 503,
}

export async function requireTeamMember(token: string | null | undefined) {
  const [error] = await checkGitHubOrgMember(token, 'acme', { cacheMs: 300_000 })
  if (error) throw new HTTPError({ status: statuses[error.code], message: error.why, data: { code: error.code } })
}
```

### Check a member without a session

Sign-in and every session already check [`VITEHUB_MEMBERS`](/docs/auth/configure#choose-who-can-sign-in). Some requests carry a user id but no session, such as an upload link or a signed review token. Check them with `checkAuthMember()`:

```ts [server/api/uploads/[ticket].put.ts]
import { checkAuthMember } from 'vite-hub/auth/server'
import { kv } from 'vite-hub/kv'
import { defineHandler, getRouterParam, HTTPError } from 'vite-hub/server'

export default defineHandler(async (event) => {
  // The upload page stored the uploader's user id under the ticket.
  const [, userId] = await kv.get(`upload-tickets:${getRouterParam(event, 'ticket')}`)
  if (typeof userId !== 'string') throw new HTTPError({ status: 404 })
  const [error] = await checkAuthMember(userId, event)
  // During a GitHub outage, ask the uploader to try again.
  if (error?.code === 'AUTH_GITHUB_UNAVAILABLE') throw new HTTPError({ status: 503 })
  if (error) throw new HTTPError({ status: 403 })
  return { ok: true }
})
```

- It uses the rules of sign-in: a verified email or domain, a listed account, the accounts and verified emails in `VITEHUB_ADMINS`, the admin role, or an active GitHub organization membership.
- It returns `[undefined, undefined]` when the list lets the user in, or when `VITEHUB_MEMBERS` is not set.
- It returns `AUTH_NOT_MEMBER` for a refused or unknown user, and `AUTH_GITHUB_UNAVAILABLE` when GitHub cannot confirm a membership.
- It reuses a confirmed organization membership for five minutes, from the token that the user's GitHub account stores.
- Pass the request event when you have one. On Cloudflare, Auth reads `VITEHUB_MEMBERS` from its bindings.

### Authorize access routes

Add `role` when only users with a role may call the route. A user passes with any of the roles, and gets `403` without them. ViteHub reads `user.role`, where Better Auth's `admin()` plugin stores the roles of a user separated by commas. `hasRole(user, roles)` from `vite-hub/auth` checks the same rule in your own code.

Add `authorize` for other rules. ViteHub calls it only after authentication, and after the `role` check when the route has both.

| `authorize` returns | Result |
| --- | --- |
| `true` | The request continues. |
| `false` | `403`. |
| A `Response` | That response, as-is. |

```ts [server/auth.ts]
import { admin } from 'better-auth/plugins'
import { defineAuth } from 'vite-hub/auth'
import { authDatabase } from 'vite-hub/auth/database'

export default defineAuth({
  database: authDatabase(),
  plugins: [admin()],
  access: {
    routes: [
      { route: '/api/admin/**', role: 'admin' },
      { route: '/api/reports/**', authorize: ({ user }) => user.role === 'admin' },
    ],
  },
})
```

The callback receives the signed-in `user`, `session`, `request`, and `event`: the input of the guard. For access routes and in a Nitro route it is the H3 event, so `event.context` and functions that take the event, such as `useAuth(event)`, work in the callback. `withAuthorization()` types `event` as the input of the handler it returns, and a direct Fetchable call passes the Request. ViteHub defines no roles. The example reads the `role` that Better Auth's `admin()` plugin stores. Check your own roles or permissions here.

The same callback protects [Blob serve routes](/docs/blob/configure#protect-served-objects) and [Collections](/docs/source/server-api#protect-a-collection). Their generated routes wrap the read with `withAuthorization(authorize, handler)`. Unlike `withAuth()`, it never redirects to sign-in, so image and fetch requests get a status code.

The generated access middleware checks each request that an access route matches. A route ending in `/**` matches its base path and descendants. Exact routes match only that path. A route has no other pattern syntax: `*`, `:name`, `(`, `{`, and `?`, also when percent-encoded, and `.` or `..` segments fail with `AUTH_C0068`. A `GET` route also guards `HEAD`. The middleware reads the path as the Nitro router does, so `/api/billing/` and `/api/%62illing` match `/api/billing`. All matching rules apply. Unmatched requests do not load the Auth Definition or session.

The [Console](/docs/console/access#who-can-call-the-endpoint) endpoint does not use these access routes. It takes only signed requests and signed Site access tokens.

Other generated ViteHub routes check access on every request, even without an app rule. These are Realtime and Comments, Blob signed links, Connections, MCP with `auth: true` and its `publicRoute`, the Content GitHub webhook, and the page tools session. Each runs a required `authorize` policy, an explicit `access` rule, a required access token, or a signature check. The access routes still apply to them, so an app rule such as an admin check stays in force. Routes that can run without a check stay unmarked: `/_vitehub/browser-errors`, Forms, Sync, Blob serve routes, and Agent webhooks. Middleware of your own that guards the whole app can skip the marked routes and the Console with `checksOwnAccess(event)`:

```ts [server/middleware/members-only.ts]
import { checksOwnAccess } from 'vite-hub/auth'
import { defineHandler } from 'vite-hub/server'

export default defineHandler((event) => {
  if (checksOwnAccess(event)) return
  // Check the session of every other request here.
})
```

The check reads the route that Nitro matched, so an app route file on the same path gets `false`.

### Make every route private

With `routes: ['/**']`, the access middleware guards every path. List the paths that a signed-out visitor can open in `access.public`. A request to a public path skips all access routes and their `authorize` callbacks.

```ts [server/auth.ts]
import { defineAuth } from 'vite-hub/auth'

export default defineAuth({
  access: {
    routes: ['/**'],
    public: ['/', '/login', '/api/health'],
    signIn: { provider: 'github' },
  },
})
```

- Write public routes like access routes: an exact path, or a path that ends in `/**`. Write the list inline, so the Vite plugin can read it at build time.
- The Auth route, `<basePath>/**` (`/api/auth/**` by default), is always public. Sign-in and the OAuth callback are below it.
- Make public the files that the browser loads before sign-in, such as `/_nuxt/**` and `/favicon.ico` in a Nuxt app.
- A route rule that caches or prerenders only public paths does not stop the build ([`AUTH_B0002`](/docs/auth/limits-and-errors#auth_b0002)).

### Decide who can stay signed in

`access.policy` decides in code who can use the app. For a list of accounts, emails, domains, or GitHub organizations, set [`VITEHUB_MEMBERS`](/docs/auth/configure#choose-who-can-sign-in) instead. Auth calls `allow` when it creates a session, so a refused person cannot sign in. It calls `allow` again when the `recheck` time has passed for a session, on the next Better Auth request with that session cookie. A session that the API Key plugin builds from `enableSessionForAPIKeys` is checked the same way. A refused key stays in the database and gives no session. Every guard and every `getSession()` call is such a request.

```ts [server/auth.ts]
import { checkGitHubOrgMember, defineAuth } from 'vite-hub/auth'

const members = ['ada@example.com', 'grace@example.com']

export default defineAuth({
  access: {
    policy: {
      allow: async ({ user, accessToken }) => {
        if (user.emailVerified && members.includes(user.email)) return true
        const [error] = await checkGitHubOrgMember(await accessToken('github'), 'acme', { cacheMs: 300_000 })
        // During a GitHub outage, fail the request and keep the session.
        if (error?.code === 'AUTH_GITHUB_UNAVAILABLE') throw error
        return !error
      },
      recheck: '5m',
    },
  },
})
```

| `allow` | Result |
| --- | --- |
| Returns `true` | The person signs in, or the session continues. Auth keeps the answer for the `recheck` time. |
| Returns another value | Auth refuses the sign-in, or deletes the session and its cookies. The request continues signed out, so a guard answers `401`. |
| Throws | The request fails. The session stays, and Auth asks again on the next request. |

- `allow` gets the `user` and `accessToken(providerId)`, which returns the access token of the user's account with that provider, or `null`.
- Use [`checkGitHubOrgMember()`](#github-organization-membership), and throw when it returns `AUTH_GITHUB_UNAVAILABLE`. Then the session stays while GitHub is down. A `false` ends every session.
- `recheck` is a duration such as `'30s'` or `'5m'`. The default is `'5m'`. With `'0s'`, Auth asks on each request. A number fails with `RUNTIME_DURATION_INVALID`. The answers are in memory, so each server process or Worker isolate keeps its own.
- [`verifyMcpRequest()`](/docs/auth/configure#check-the-token-of-an-mcp-request) also asks `allow`, so an MCP client loses access with its person.
- The policy needs stored sessions: a Better Auth `database` or `secondaryStorage` adapter. With `stateless()`, Auth fails with `AUTH_C0066`.
- Define `allow` outside the Definition callback. A new function on each call builds a new Better Auth instance on each request.

## See auth outcomes on each request

With the evlog Nitro module, added through `vitehub({ observability })` or by hand, Auth puts the outcome of a request on the request's wide event, in an `auth` field. A failed OAuth sign-in shows its reason here, also when the browser only gets a redirect:

```json
{ "path": "/api/auth/callback/github", "status": 302, "auth": { "path": "/callback/:id", "provider": "github", "outcome": "failure", "status": 302, "code": "state_mismatch" } }
```

| Field | Meaning |
| --- | --- |
| `outcome` | `success` for a completed sign-in or sign-up, `failure` for a Better Auth error, `refused` for a refusal of an Auth guard, such as `requireAuth()`. |
| `path` | The Better Auth endpoint, such as `/sign-in/email`. It is not set when Better Auth refused the request before an endpoint ran, such as for its rate limit, or for a guard. |
| `provider` | The OAuth provider of a callback or a social sign-in. |
| `status` | The HTTP status of a failure or a refusal. |
| `code` | Better Auth's error code, such as `INVALID_EMAIL_OR_PASSWORD`, the `error` of an OAuth error response such as `invalid_grant` or of an OAuth callback redirect, or the code of a guard refusal: `SIGNED_OUT` or `FORBIDDEN`. |
| `userId` | The user of a completed sign-in or sign-up. |

When a guard finds a signed-in user, the event also names that user: `user.id`, `user.role` when the user has one, and `session.impersonatedBy` during an impersonation. These guards set the fields: `requireAuth()`, `withAuth()`, `requireAuthorization()`, `withAuthorization()`, `withAnonymousAuthorization()`, `requireAbility()`, `can()`, `checkCaller()`, `requireCaller()`, also for an Agent with an MCP access token, and the `access.routes` checks. Auth uses the credentials the guards already checked, with no extra lookup. If an `access.routes` role check uses the session, that session takes precedence over other guard identities, including an Agent token. If the role check reads the stored session and finds it has ended, Auth removes the earlier identity fields. Without a session role check, a verified Agent token takes precedence over an ordinary session read.

These fields identify people. To keep them out of your logs, add their paths to Evlog's `redact` option, for example `observability: { evlog: { redact: { paths: ['user.id', 'session.impersonatedBy'] } } }`. To show the events on the person's profile with Evlog's PostHog drain, set `createPostHogDrain({ distinctIdField: 'user.id' })`. The drain reads `userId` by default.

Better Auth's warnings and errors also go on the event, with `[Better Auth]` before the message. Auth keeps your `logger` option: your `logger.log`, or Better Auth's console output, still gets every message.

The event never holds an email address, a password, a token, or the query of a URL. Only the message of a Better Auth log line goes on the event, not its other values, because they can hold a provider response. Auth event log failures (`AUTH_EVENT_WRITE_FAILED`, `AUTH_EVENT_CALLBACK_FAILED`) also go on the event, or to the server console without evlog. Without evlog, Auth sets nothing.

## Typed user fields

The default client and server guards get their types from the discovered Auth Definition. When the Definition adds user or session fields with `additionalFields` or a plugin such as `admin()`, `useUserSession()`, `requireAuth()`, and `withAuth()` have these fields too.

```ts [server/auth.ts]
import { admin } from 'better-auth/plugins'
import { defineAuth } from 'vite-hub/auth'

export default defineAuth({
  plugins: [admin()],
  user: {
    additionalFields: {
      plan: { type: ['free', 'pro'], required: true, input: false },
    },
  },
})
```

```ts [lib/plan.ts]
import { useUserSession } from 'vite-hub/auth/vue'

const { user } = useUserSession()

export const isPro = () => user.value?.plan === 'pro'
export const isAdmin = () => user.value?.role === 'admin'
```

```ts [server/api/reports.get.ts]
import { defineHandler } from 'vite-hub/server'
import { requireAuth } from 'vite-hub/auth/server'

export default defineHandler(async (event) => {
  const { user } = await requireAuth(event)
  return { plan: user.plan, admin: user.role === 'admin' }
})
```

- ViteHub writes the types of the Definition and its session result to `.vitehub/types/auth.d.ts`. The client imports only types, so no server code goes to the browser.
- The Blob and Source `authorize` callbacks get the same `user` and `session` types.
- A guard with an explicit Definition does not use the app's generated types. The `access.routes` and `events` callbacks in the Definition use broad records, so the Definition does not depend on its own generated types. Check a field's type before using it there.
- With `customSession()`, the server guards and default client see the fields the callback returns. For a callback that passes `user` and `session` through, give `customSession()` the schema and plugin options as its second argument. Without those options, Better Auth types the callback inputs with only the base fields.
- In Nuxt, the auto-imported `useUserSession()` has the same types.
- A client from `createAuthClient()` does not get these fields. Add the Better Auth client plugins, such as `adminClient()` and `customSessionClient<RegisteredAuth>()`, and `inferAdditionalFields<RegisteredAuth>()` from `better-auth/client/plugins`. `RegisteredAuth` is a type from `vite-hub/auth`.
