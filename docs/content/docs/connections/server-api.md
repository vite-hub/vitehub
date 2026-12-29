---
title: Connections server API
description: Call a Connection from server code, read its activity, and manage Connections from the CLI.
navigation.title: Server API
navigation.order: 4
icon: i-lucide-code-2
---

## Public imports

| Import | Use |
| --- | --- |
| `defineConnection`, `apiKey` from `vite-hub/connections` | Define a Connection or a [keyed Connection](/docs/connections/configure#keyed-connections), with an [OAuth provider object](/docs/connections/configure#oauth-provider-objects) or an API key. |
| `google` from `vite-hub/connections/google` | Google OAuth preset with typed Gmail methods for messages, attachments, drafts, labels, threads, history, the profile, and filters. `fetch()` reaches the other Gmail endpoints. |
| `useConnection` from `vite-hub/connections` | Call a Connection from server code. |
| `createConnectionsRuntime`, `getConnectionsRuntime`, `setConnectionsRuntimeConfig` from `vite-hub/connections/server` | Runtime access for hosts and tests. |
| `createConnectionsHandler` from `vite-hub/connections` | Management, connect, and callback routes. `connections.management` mounts them. It requires an `actor` access policy. |
| `hubConnections` from `@vite-hub/connections/vite` | The plugin that `vitehub({ connections })` adds, for `vitehub()` and library authors. |

Existing imports of `useConnection` from `vite-hub/connections/server` still work.

`inspect()` returns `connectedAt`, `refreshedAt` and `expiresAt` as `Date` values. An approval has `createdAt` and `decidedAt` as `Date` values. Over JSON they are ISO strings.

The runtime methods that make a decision are `approve`, `deny`, `authorize`, `complete`, `forget`, `forgetAll`, `revoke`, and `setKey`. Each one requires `actor`, such as `user:<id>`, and records it as the manager. `forgetAll` checks the actor too, but it also deletes the activity that names them. There is no default actor. Pass the signed-in user of your app:

```ts fragment
const runtime = getConnectionsRuntime()
await runtime.approve({ actor: `user:${session.user.id}`, id })
```

A missing or empty `actor` fails with `CONNECTIONS_INVALID_ACTOR`. The management routes pass the actor that your `actor` policy returns.

## Management routes

The routes are `POST /_vitehub/connections`, `GET /_vitehub/connections/connect/:name`, and `GET /_vitehub/connections/callback`, after the Vite `base` if set.

These routes are an API of your app. The development server mounts them with the `'development'` actor. A production build mounts them only with `connections: { management: true }`. They then accept requests that a Console key signed, the same check that operations use, so the app needs no auth file. Set `VITEHUB_CONSOLE_KEY_<NAME>` on the app, and set `VITEHUB_CONSOLE_PRIVATE_KEY_<NAME>` where you run `vitehub connections`. The CLI signs each request, and the manager in activity is `user:cli:<NAME>`. To use your own check instead, set `connections: { management: { actor: './server/connections-actor.ts' } }`, a module whose default export is the actor policy below. A custom actor replaces the Console key. Each route checks the policy before it reads or changes a Connection, and names the manager in activity.

On Node, signed requests also need the app's public origin configured through `vitehub({ publicUrl })` or `VITEHUB_PUBLIC_URL`.

The browser settings link below needs a session-based actor because the provider's redirect carries no Console signature. The CLI uses a loopback callback, and the Console uses its own callback flow.

This actor module lets a signed-in admin connect and manage Connections in production. It uses the role from Better Auth's `admin()` plugin in `server/auth.ts`:

```ts [server/connections-actor.ts] fragment
import { withAuthorization } from 'vite-hub/auth/server'

export default withAuthorization(
  ({ user }) => user.role === 'admin',
  (_request: Request, { user }) => `user:${user.id}`,
)
```

- `withAuthorization()` returns `401` to signed-out visitors and `403` to signed-in users who are not admins. Use the check that identifies a manager in your app.
- Register the exact deployed OAuth callback URL with the provider: `https://<app-host>/_vitehub/connections/callback`, or `https://<app-host>/portal/_vitehub/connections/callback` if your app's base path is `/portal/`.
- Link to `/_vitehub/connections/connect/google?return=/settings` from your settings page. If your app has a base path, include it in both paths, for example `/portal/_vitehub/connections/connect/google?return=/portal/settings`.

Without `management`, a production build mounts only `GET /_vitehub/connections/callback`, for the sign-ins that the [Console starts](/docs/console/sections#content-and-people). It completes no other flow.

`createConnectionsHandler()` returns a Fetchable route, `{ fetch(request) }`. Nitro mounts it as a route, and you can call `fetch()` with a Web `Request`. In a ViteHub app, the `Request` carries the [Standard Context](/docs/reference/context#standard-context) of the event, so `getStandardContext(request)` and the Auth helpers accept it.

With `createConnectionsHandler()`, pass `actor` as one of these:

- a function that returns `user:<id>` to allow a manager, `undefined` to reject with `403` and `CONNECTIONS_FORBIDDEN`, or a `Response` to reject with that response
- `'console-key'`, which accepts a request that a Console key signed. The manager is `user:<id>` of the signed Console user, or `user:cli:<NAME>` for the CLI. `management: true` sets it in production
- `'development'`, which allows `user:local` only when `NODE_ENV` is `development` and the request comes from this machine. A request from another machine returns `403` with `CONNECTIONS_FORBIDDEN`, and another runtime returns `500` with `CONNECTIONS_AUTH_REQUIRED`

The provider redirects to the OAuth callback. It finishes the flow only for the browser that started it (the `state` cookie) and the same manager. The `state` works once and expires after 10 minutes. A `state` from another manager returns `403`.

Add `?return=/path` to the connect route to pick the page to return to, such as `/_vitehub/connections/connect/google?return=/settings`. Only a same-origin path is kept. The callback shows a result page in light or dark mode:

- A success returns to that page after two seconds and shows a **Back to Connections** link. Without `return`, it asks the user to close the tab.
- A failure shows the error code, the fix, a docs link, and the same link, and stays.

The action route takes only `POST`.

### Origin checks

The `POST` route accepts only `application/json` from the app origin. It compares the browser `Origin` header with the `vitehub({ publicUrl })` origin and the request URL origin, when the request host is the public host. A request host that `publicUrl` does not configure cannot replace the configured origin. Another origin returns `403` with `CONNECTIONS_ORIGIN_REJECTED`. A request that is not JSON returns `403` with `CONNECTIONS_CONTENT_TYPE_REJECTED`.

Behind a proxy that ends TLS, the server can see `http://` while the browser sends `https://`. Set `vitehub({ publicUrl })` in the build, or the `VITEHUB_PUBLIC_URL` variable on the server, to the public origin. The connect route then builds the OAuth `redirectUri` from it and marks cookies `Secure` for `https://`. Without either, both routes use the request URL, so the server must trust `X-Forwarded-Proto` and `X-Forwarded-Host`.

## Calls

`useConnection(name, options)` returns a client for the Connection `name`:

| Member | Returns |
| --- | --- |
| `<api>.<method>(input, { signal })` | `[error, data]`. Each method that `api` lists in the definition, such as `gmail.users.labels.list({ userId: 'me' })`. `data` is the provider response body. A provider error status is an `error` with `CONNECTIONS_PROVIDER_FAILED`. |
| `fetch(url, init)` | `[error, response]`. Sends an authenticated request to the provider API. An HTTP error from that API is in `response.status`, not in `error`. Token refresh failures are handled separately. `GET`, `HEAD`, and `OPTIONS` are reads. Other methods are writes. The Operation ID is `fetch` for all methods. |
| `status()` | `[error, status]`, such as `[undefined, 'connected']`. An unknown name, or a store without `VITEHUB_CONNECTIONS_KEY` or the ViteHub Database, returns `'disconnected'`. Other failures, such as a database that cannot open, reject. |
| `name` | The Connection name. |

Methods and `fetch()` return errors in the first item of the tuple only for these codes: `CONNECTIONS_APPROVAL_REQUIRED`, `CONNECTIONS_DENIED`, `CONNECTIONS_INVALID_INPUT`, `CONNECTIONS_NEEDS_RECONNECT`, `CONNECTIONS_NOT_CONNECTED`, `CONNECTIONS_OIDC_EXCHANGE_FAILED`, `CONNECTIONS_ORIGIN_NOT_ALLOWED`, `CONNECTIONS_PROVIDER_FAILED`, or `CONNECTIONS_UNAVAILABLE`. Other failures can reject the call, such as cancellation, network errors, or configuration errors like a missing `VITEHUB_CONNECTIONS_KEY`. `isConnectionError(error, codes)` from `vite-hub/connections/server` checks the code.

This server-only helper uses the `server` actor. If you call it from an HTTP route, first check that the caller is allowed to read the connected mailbox.

```ts [server/utils/read-message.ts] fragment
import { isConnectionError, useConnection } from 'vite-hub/connections/server'

export async function readMessage(id: string) {
  const [error, response] = await useConnection('google').fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(id)}`)
  if (isConnectionError(error, ['CONNECTIONS_NOT_CONNECTED', 'CONNECTIONS_NEEDS_RECONNECT'])) return { connected: false }
  if (error) throw error
  if (response.status === 404) return { found: false }
  if (!response.ok) throw new Error(`Gmail returned ${response.status}`)
  return await response.json()
}
```

- The Connection failure, such as an account that is not connected, comes back in `error`.
- The Gmail failure, such as `404` for a deleted message, comes back in `response`. Read `response.status` before the body.
- A typed method, such as `gmail.users.messages.get()`, returns the same Gmail `404` in `error`, with `CONNECTIONS_PROVIDER_FAILED`.

Each call checks access before it sends the request. For OAuth, ViteHub refreshes the access token when it is about to expire. If the API returns `401`, ViteHub refreshes the token and retries the request once. API key Connections do not refresh or retry on `401`.

If the retry with a new access token also gets `401`, the Connection changes to `reauth_required` and the call returns `CONNECTIONS_NEEDS_RECONNECT` when the declared `mcp` endpoint responds or a direct response has `WWW-Authenticate` with `error="invalid_token"`. A response after Fetch follows a redirect does not count: the responding endpoint might not have received the token. Other `401` responses leave the Connection `connected`, because some APIs use `401` for one resource.

If the token endpoint returns `invalid_grant`, the Connection changes to `reauth_required` and the call returns `CONNECTIONS_NEEDS_RECONNECT` in the tuple. A temporary token endpoint error, such as `503`, returns `CONNECTIONS_PROVIDER_FAILED` in the tuple and leaves the Connection `connected`.

| Option | Default | Description |
| --- | --- | --- |
| `actor` | `'server'` | Actor for access rules and activity, such as `schedule:gmail`. An `agent:` actor fails with `CONNECTIONS_INVALID_ACTOR`, because only the Agent runtime gives Agent actors, through Connection capabilities. |
| `dryRun` | `false` | Writes do not call the provider. A typed write returns `[undefined, undefined]`. `fetch()` returns a `204` response. |
| `onEffect` | None | Gets each write that `dryRun` skips. |
| `rejectApprovals` | `false` | A write that needs approval returns `CONNECTIONS_DENIED` at once, and stores no request to approve later. |
| `traceId`, `invocationId` | None | Link activity to a trace and an Invocation. |

## Activity

Activity goes to the `vitehub_connection_activity` table. Each entry has the actor, action (`call`, `connect`, `refresh`, `disconnect`), Operation id, effect, outcome, provider status, duration, target host and path, and trace ids. It never holds bodies, headers, or tokens.

Agent tools record every call, reads too. MCP messages record successful, denied, and failed requests. `vitehub connections activity <name>` lists the activity of a Connection.

## CLI

The CLI calls the management route of a running dev server. `--url` defaults to `VITEHUB_CONNECTIONS_URL`, then the project's dev server, then `VITEHUB_DEV_SERVER_URL`. With none, the command fails with `INTERNAL_DEV_SERVER_NOT_FOUND`: it never guesses a port. The commands do not load the project, so the dev server does not rebuild.

For an app that you name with `--url` or `VITEHUB_CONNECTIONS_URL`, pass a session cookie that your `actor` accepts with `--cookie` or `VITEHUB_CONNECTIONS_COOKIE`. The dev server that the CLI finds by itself gets no credentials.

| Command | Description |
| --- | --- |
| `vitehub connections list` | List Connections and their status. |
| `vitehub connections inspect <name>` | Show one Connection: account, scopes, and actions. |
| `vitehub connections connect <name>` | Grant access with the provider OAuth flow. For a loopback app, it waits for the browser on `127.0.0.1`. Otherwise it prints the connect URL. |
| `vitehub connections set-key <name>` | Store the key of an API key Connection from stdin. |
| `vitehub connections activity <name>` | Show audited calls, refreshes, and denials. |
| `vitehub connections approvals [approve\|deny <id>]` | List, approve, or deny pending writes. |
| `vitehub connections models <name>` | List the models of a ChatGPT plan Connection. |
| `vitehub connections export <name> --file <path>` | Move a ChatGPT grant to a protected file for another host. |
| `vitehub connections import <name> --file <path>` | Import a ChatGPT credential file. |
| `vitehub connections revoke <name>` | Revoke the provider grant and delete the stored token. It asks first, and needs `--yes` without a terminal. |
