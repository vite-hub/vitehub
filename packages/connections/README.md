# @vite-hub/connections

[![npm version](https://img.shields.io/npm/v/@vite-hub/connections)](https://npmx.dev/package/@vite-hub/connections)
[![npm downloads](https://img.shields.io/npm/dm/@vite-hub/connections)](https://npmx.dev/package/@vite-hub/connections)
[![license](https://img.shields.io/static/v1?label=license&message=Apache-2.0&color=blue)](https://github.com/vite-hub/vitehub/blob/main/LICENSE)
[![docs](https://img.shields.io/static/v1?label=docs&message=vitehub.dev&color=blue)](https://vitehub.dev/docs)

`@vite-hub/connections` stores one OAuth grant or API key per Connection and lets server code call the provider API with typed methods. Each call applies the Connection access rules, can wait for approval, and is recorded as Env Bridge activity. Application code never reads the token.

Install this owner package alongside `vite-hub`, turn it on with `vitehub({ connections })`, and use `@vite-hub/connections` imports.

## Install the owner package

```sh
pnpm add vite-hub @vite-hub/connections drizzle-orm@1.0.0-rc.6
```

The package requires Node.js 24.15 or newer. Vite is an optional peer and is needed only for Connection Definition discovery. The default store needs `drizzle-orm` and a SQLite or Postgres Drizzle database.

## Define a Connection

```ts
// server/connections/google.ts
import { defineConnection } from "@vite-hub/connections";
import { google } from "@vite-hub/connections/google";

export default defineConnection({
  provider: google(),
  scopes: ["https://www.googleapis.com/auth/gmail.modify"],
  api: { gmail: ["users.labels.*", "users.messages.list", "users.messages.modify"] },
  access: {
    "schedule:gmail": { read: true, write: ["gmail.users.messages.modify"] },
    "agent:labeller": { read: true, write: "approve" },
  },
});
```

`google()` reads `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. ViteHub declares both keys in Server Env, with the secret marked, so `vitehub env list` and the Console show them. When a key has no value, connecting throws `CONNECTIONS_INVALID_DEFINITION` with the variable name. Pass `clientId` or `clientSecret` to use other values.

Connection names may include punctuation, spaces, Unicode, and nested paths. They must not exceed 501 characters, including path separators, so the default Env key fits its 512-character limit.

A provider can also be an object with `id`, `authorizationEndpoint`, `tokenEndpoint`, `clientId`, and optional `clientSecret`, `revocationEndpoint`, `identityScopes`, `authorizationParams`, `apis`, and `account`. `apis` defaults to no catalogs, so the token goes nowhere. Without `account`, a provider whose `identityScopes` include `openid` reads the account from the ID token of the token response: `sub` is the id and a string `email` labels it. The signature is not checked because the token comes directly from the token endpoint over TLS, as OpenID Connect allows for the authorization code flow. `google()` uses this default.

Automatic discovery requires a public HTTPS MCP endpoint. The resource must cover the MCP path on the same origin. Discovery defaults to that origin. To keep automatic client registration with a separate sign-in server, set the exact provider `issuer`, for example `issuer: "https://login.example.org/api/auth"`. Discovered endpoints must share the issuer’s origin. Connections keeps those endpoints in the encrypted store across restarts. For a local development server, configure `authorizationEndpoint`, `tokenEndpoint` and `clientId` explicitly. MCP calls have a 30 second deadline and an 8 MiB response limit. The default transport checks resolved addresses on Node.js. On edge hosts and with a custom `fetch`, enforce public address resolution at the network boundary.

A provider with an `mcp` endpoint can leave out the endpoints and `clientId`. ViteHub finds the authorization server as MCP clients do: the protected resource metadata of `mcp` (RFC 9728), then the server metadata (RFC 8414 or OpenID Connect discovery). On the first Connect it registers a public client (RFC 7591) for the callback URL, seals it in the Connections store, and reuses it for every grant at that server. It registers again when the server rejects the client with `invalid_client`. `clientName` sets the name that the provider shows on its consent page; the default is the app host.

A sign-in or key belongs to the address that the Definition had when you connected. If its `mcp`, `tokenEndpoint` or API origin changes, or the `issuer` of a provider with automatic discovery, or if ChatGPT is replaced by another provider, calls to the new address return `CONNECTIONS_NEEDS_RECONNECT` and send nothing until you connect again. A new API origin also needs a new connection. Another path on the same API origin, or the same URL written another way, does not. A credential stored by an earlier release has no address: a sign-in takes the current one when its token is refreshed, and an API key follows the Definition until you set it again. Update every worker, because an older one drops the address when it refreshes a token.

## Call the API

```ts
import { useConnection } from "@vite-hub/connections";

const gmail = useConnection("google", { actor: "schedule:gmail" }).gmail;
const [error, result] = await gmail.users.labels.list({ userId: "me" });
if (error) throw error;
const { labels = [] } = result;
```

Server code cannot pass an `agent:` actor. That call fails with `CONNECTIONS_INVALID_ACTOR`. An Agent actor comes only from the Env access context that the ViteHub Agent runtime creates for the Agent Definition that runs. Agents call Connections through their Connection capabilities, for example `gmail()`, `mcp()`, and `openapi()`. A discovered Agent without its own `agent:` rule uses the rule of the nearest Agent it extends with `defineAgent({ extends })`. A rule that names the Agent always wins. Inline Agents and non-Agent actors do not inherit rules.

The client exposes only the methods selected in `api`. GET, HEAD, and OPTIONS methods are reads and other methods are writes. Calls return `[error, data]`; `error.code` is a `ConnectionsErrorCode`. Dry-run clients keep read responses non-optional; only skipped writes add `undefined` to the result. Custom typed catalogs can include a `method` field in each method signature to preserve this distinction. Writes that need approval return `CONNECTIONS_APPROVAL_REQUIRED` and create an approval.

Typed catalog methods and `useConnection().fetch()` can send the Connection token only to provider catalog origins, declared API key origins, or the origin of the provider's `mcp` endpoint. `mcp` is an HTTPS or loopback URL without credentials, query, or fragment, and `inspect()` reports it. A catalog path or reserved path parameter that resolves to another origin fails with `CONNECTIONS_ORIGIN_NOT_ALLOWED` before a provider call or approval is created. `ConnectionFetchInit` accepts `method`, `headers`, `redirect`, `signal`, and a string `body` for approval replay. `useConnection(name, { rejectApprovals: true })` rejects approval-gated calls with `CONNECTIONS_DENIED` without storing a replay request. Use it for protocols that need the response in the active session, such as MCP. It does not bypass access policy. Encode form parameters with `URLSearchParams.toString()` and set the form content type.

For a server client that can replay a call later, use `access: { server: { mcpTools: { list: "allow", save: { approve: saveFingerprint } } } }`. Supply the current schema fingerprint from the host's tool catalog each time the runtime loads the definition. A pending call keeps its original arguments and expires after 15 minutes. A different fingerprint requires a new approval. The Agent MCP capability requires a live session. It can use `"allow"` for selected tools and denies tools that require approval. Generic fetch approvals without a catalog bind only the exact request and cannot detect changes on the remote server.

For approved MCP tool calls, `approve()` returns the tool response in `result` once. If the call was written in an MCP session, ViteHub starts a new session for it, because the first one can end during the wait. For a tool error or JSON-RPC error, it rejects with `CONNECTIONS_PROVIDER_FAILED`. Read the tool response from the exception’s `result` or the JSON-RPC error from `result.error`. If the reply cannot be verified, check the outcome before retrying. The store saves the decision without the response. Other approved fetches still return the HTTP status.

The tool list takes precedence over general fetch permissions at the MCP endpoint. It also permits initialization, ping and listing tools. Other messages are denied.

An actor that only uses the provider's MCP endpoint can have the `"mcp"` preset instead of a rule object: `access: { "agent:support": "mcp" }`. It allows every method on the provider's `mcp` endpoint without approval, because MCP sends every protocol message as a POST and cannot wait for an approval. It denies every other request, including typed API methods. A Definition with the preset and no provider `mcp` is invalid.

`inspect()` returns `connectedAt`, `refreshedAt` and `expiresAt` as `Date` values, and an approval has `createdAt` and `decidedAt` as `Date` values. Over JSON they are ISO strings.

`useConnection(name).status()` returns `[error, status]`, for example `[undefined, "connected"]`. An unknown name, or a store without `VITEHUB_CONNECTIONS_KEY` or the ViteHub Database, is `"disconnected"`. Other failures, such as a database that cannot open, reject. Use it to skip work that needs a Connection.

## Use an API key

Use `apiKey()` when the provider gives a static key instead of OAuth. An admin sets the key at runtime, so it never appears in code:

```ts
// server/connections/executor.ts
import { apiKey, defineConnection } from "@vite-hub/connections";

export default defineConnection({
  provider: apiKey({ id: "executor", origins: ["https://executor.sh"] }),
  access: { "agent:support": { read: true, write: ["fetch"] } },
});
```

| Option | Default | Meaning |
| --- | --- | --- |
| `origins` | required | Origins that `fetch` may send the key to. Use `https`, or `http` for a loopback host. API catalog root URLs in `apis` also receive the key. |
| `header` | `authorization` | Request header that carries the key. |
| `scheme` | `Bearer` for `authorization`, none for other headers | Text before the key. Set `""` to send the bare key. |
| `apis` | `{}` | Typed API catalogs, as for OAuth providers. |
| `requests` | none | Pacing, retries, and a timeout for provider requests. See [Pace and retry requests](#pace-and-retry-requests). |
| `verify` | none | Check a new key before it is stored. It receives the runtime `fetch` and a 30-second abort signal. Return `false` to reject the key, or `{ account }` to label the Connection. |
| `fallback` | none | Return the key to use until an admin sets one, for example `() => useServerEnv().github.token`. A sealed Server Env secret is unsealed. |
| `id` | `"api-key"` | Provider id in inspection and the Console. |

Set the key in the Console with **Set key**, or pipe it to the CLI. The CLI reads the key only from stdin and sends it only over HTTPS or to a loopback host:

```sh
printf %s "$EXECUTOR_API_KEY" | vitehub connections set-key executor
```

ViteHub seals the key like an OAuth token, and access rules, approvals, dry run, and activity work the same way. An API key has no scopes and no refresh: a `401` response does not change the Connection status. When a redirect leaves the first origin, ViteHub removes the key header. Revoking an API key Connection deletes the stored key. Revoke the key at the provider too.

## Define one Connection per instance

A keyed definition defines one Connection per instance, for example one per tenant. Each instance is a Connection named `<name>:<instance>`:

```ts fragment
// server/connections/portal.ts
export default defineConnection({
  instances: ["acme", "globex"],
  definition: tenant => ({
    provider: { id: "portal", mcp: `https://${tenant}.example.com/mcp` },
    scopes: ["openid", "offline_access"],
  }),
});
```

This file defines `portal:acme` and `portal:globex`. Use them like any other Connection, for example `useConnection("portal:acme")` or `mcp({ servers: { portal_acme: { connection: "portal:acme" } } })`. `list()`, the CLI, and the Console show each instance. The bare name `portal` fails with an error that lists the instances. An instance key has 1 to 128 letters, digits, `.`, `_`, or `-`, and keys must be unique. `definition(instance)` runs once per process, when the instance is first used.

## Write setup docs

Put the steps a person needs before connecting, such as which account to choose, in a Markdown file next to the definition: `server/connections/crm.md` for `crm.ts`. The Console shows it on the Connection before the **Connect** button, `vitehub connections inspect` prints it, and `inspect()` returns it as `docs`. A definition's `docs` option replaces the file, for example to give each instance its own steps.

## Pace and retry requests

Set `requests` on an OAuth provider or in `apiKey()` to pace, retry, and time out provider requests. It applies to `fetch` and API method calls, but not to the provider's `mcp` endpoint, whose sessions are long-lived streams. Without it, each request is sent once.

```ts
import { apiKey } from "@vite-hub/connections"

apiKey({
  origins: ["https://api.airtable.com"],
  requests: {
    bucket: "airtable-base", // Connections with the same bucket share one schedule and one 429 pause. Default: the Connection name.
    rate: { limit: 5, per: "1s" }, // or { interval: "200ms" }: request starts are spaced evenly.
    retry: { attempts: 4, methods: ["GET"], delay: "250ms", on429: { minDelay: "30s" } },
    timeout: "15s", // Aborts each attempt.
  },
});
```

`retry.attempts` defaults to `3`. Network errors and `5xx` responses are retried with exponential backoff from `delay` (default `"250ms"`), only for `methods` (default `GET`, `HEAD`, `OPTIONS`). Approved writes do not retry network errors or `5xx` responses. A `429` is retried for every method after `Retry-After`, at least `on429.minDelay`, and pauses the whole bucket. The last attempt returns its response as is. A caller abort stops at once and is not retried. The schedule is in memory, per server process or isolate. Each time is a Duration string. A number fails with `RUNTIME_DURATION_INVALID`.
The `fallback` key applies only when no key was ever set for the Connection, or when the store cannot open, for example without `VITEHUB_CONNECTIONS_KEY`. A key set in the Console or with `set-key` always wins, and so does a revoke: a revoked Connection does not fall back. The fallback key must pass the stored key format check. Requests with it use the same access rules and approvals and are recorded as activity while the store is open. An approval requested with the fallback key does not run after an admin sets a key. `inspect()` reports `keySource: "fallback"` or `"stored"` for a connected API key Connection. When the fallback throws, `inspect()` reports `keySource: "fallback"`, the error code in `keyError`, and `"disconnected"`.

## Use a custom store

`useConnection()` uses the ViteHub Database and `VITEHUB_CONNECTIONS_KEY` by default. Call `setConnectionsRuntimeConfig()` to use another database or key:

```ts fragment
import { createDatabaseConnectionStore, setConnectionsRuntimeConfig } from "@vite-hub/connections/server";

setConnectionsRuntimeConfig({
  definitions: { google: () => import("./server/connections/google.ts") },
  store: createDatabaseConnectionStore({ db, encryptionKeys: [currentKey, previousKey] }),
});
```

`encryptionKeys` is a keyring: the first key seals new tokens, approval inputs and sign-in verifiers. Older keys remain available for reads. The store reads only sealed values. Releases before 0.19 did not seal inputs and verifiers, so after the upgrade a sign-in that is still open must start again, and a request that still waits shows without its input: deny it and request the action again. Rotation leaves those rows as they are.

### Share a database between owners

Create a runtime for the signed-in user and pass their stable ID to the store. Read the ID from the authenticated session on the server, including when you complete an OAuth callback. Keep this runtime local to that owner. The actor records who made a call and can differ from the owner.

```ts fragment
import { createConnectionsRuntime, createDatabaseConnectionStore } from "@vite-hub/connections/server";

const store = createDatabaseConnectionStore({ db, encryptionKeys: [currentKey], owner: session.user.id });
const connections = createConnectionsRuntime({ definitions, store });
const accounts = await connections.list();
```

Each owner has separate credentials, sign-ins, approvals and activity. Run `connections.rotateKey()` for each owner when you change keys. Omitting `owner` keeps the original single-owner data separate. Passing a blank or undefined ID throws.

Call `const { confirmed } = await connections.forget({ actor, name })` to remove one owner's saved Connection. The database store clears the credential, sign-ins, approvals and OAuth records that no other Connection uses. Activity stays. A Connection with a fallback API key keeps its revoked status so that the fallback stays off.

Only a provider confirmation during this call sets `confirmed` to `true`. After an unconfirmed revoke, `forget()` removes the local record and releases that revocation's lease without sending another request. The earlier request may still affect a new grant. Check with the provider before connecting again. An unresolved refresh or code exchange still blocks a new connection.

When a person deletes their account, first stop new requests for that owner. Wait for in-flight requests, imports and activity writes to finish. Otherwise a request can still save a pending sign-in, OAuth discovery or registration data, or activity after cleanup. Then call `await connections.forgetAll({ actor })`. It forgets every Connection that the store holds for that owner, also one that your app no longer defines. Then it deletes the rest: activity, grants, discovery records and the ChatGPT host identity. It returns `{ name, confirmed }` for each Connection. When `confirmed` is `false`, the person can still remove the access at the provider.

The call rejects when something of the owner is left. If one Connection cannot be removed, it removes the others and keeps the activity; call it again later. The call accepts one thing that stays: while an earlier request can still answer, the store keeps its lease and an empty record with the name of that Connection, so that a late answer cannot store a credential. They hold no account data and no credential. A Connection with a fallback API key loses its revoked status here, so a new request for that owner uses the fallback key.

## Rotate the encryption key

Each stored token records the id of the key that sealed it. `VITEHUB_CONNECTIONS_KEYS` takes a comma list of keys, the current key first. `VITEHUB_CONNECTIONS_KEY` still works, and when you set both, it joins the list after the keys of `VITEHUB_CONNECTIONS_KEYS`.

1. Create a new key with `openssl rand -base64 32`.
2. Set `VITEHUB_CONNECTIONS_KEYS=<new key>,<old key>` and deploy. New tokens use the new key. Old tokens still read with the old key.
3. Run `vitehub connections rotate-key --url <app>`. It re-encrypts stored tokens, approval inputs and sign-in verifiers with the new key and prints how many it changed. The token revisions stay the same. A token that a refresh replaces during the rotation keeps the refresh. In code, call `getConnectionsRuntime().rotateKey()`.
4. Set `VITEHUB_CONNECTIONS_KEYS=<new key>`, remove `VITEHUB_CONNECTIONS_KEY`, and deploy.

If you remove the old key before step 3 is done, the tokens that it sealed fail with `SEAL_INVALID`. Add the key back to the list to read them again.

Rejected or superseded OAuth callbacks do not revoke their issued token at the provider. A provider can revoke the whole application grant, which would also invalidate the winning token. The rejected token is not stored. A successful exchange that cannot be accepted locally quarantines the current Connection and retains its mutation lease, including a different or unidentified replacement account. Confirm the provider outcome and repair that lease before revoking or connecting again.

The default store serializes authorization-code exchange and persistence, token refresh, and provider revocation through one durable per-Connection mutation lease shared by all runtimes. Callback exchange waits until grant-wide revocation has finished. Waiting refresh callers read the replacement token instead of sending the same rotating grant again. Provider requests have a 30-second abort signal and a 60-second lease.

An expired unresolved lease blocks every token revision. A replacement token cannot prove that an earlier provider request has stopped. Confirm the provider outcome before repairing the lease in the application's store, then connect again. The default store exposes lease metadata in `vitehub_connection_refresh_leases`, with `name`, `owner`, `revision`, and `expires_at` columns. Inspect those columns without reading secrets. After confirming that the former operation can no longer affect the provider grant, remove only the matching `name` and `owner` row. Do not delete a lease solely because it expired. A request that settles normally releases its own lease.

`forget()` still works while such a lease exists. It removes the credential, state, started sign-ins and approvals, and returns `{ confirmed: false }` because the provider can hold a grant from the earlier request. Two things stay: the lease, and an empty record with the name of the Connection in place of its credential. A late answer finds that record changed and cannot store a credential. If the earlier request is still running, its lease goes when it ends, and then you can connect again under the same name. If it had already ended without a clear answer, or its worker stopped, connecting again needs the repair above. An import that ViteHub is still checking when `forget()` runs has no lease yet, so it can still be stored afterwards. Update every worker before you rely on this, because a worker on an earlier version does not know the empty record. A custom store needs `removal.forgetUnresolved()`; without it `forget()` refuses while the lease is unresolved. For sign-ins, the store must also check the second argument to `authorizations.put()` in the same transaction as the write. A string requires that credential revision, `null` requires no credential, and `undefined` skips the check.

Custom stores must implement atomic `refreshLeases.claim()` and owner-fenced `refreshLeases.release()`. The lease covers all token mutations. `claim()` returns `acquired`, `busy`, or `expired`; it must never replace an expired unresolved lease, even when the token revision changed. A lost refresh response or failed token write requires reconnecting rather than reusing the old grant. Google is the exception, because its refresh tokens stay valid after use: the call that lost the response or failed to store the token still fails, and the next call refreshes again. The owner of that lease starts with `repeatable:`. Once it expires, `claim()` in the default store gives the token a new revision, so a late answer cannot store a token, then releases the lease and returns `busy`. A custom store can do the same, or return `expired`. An unconfirmed callback exchange or revoke keeps its lease until the provider outcome is confirmed and the store is repaired. A successful callback exchange stays fenced through account extraction and token/state persistence. Failures during those steps quarantine the current token revision as `reauth_required`.

The default store prunes the `connections` namespace of `vitehub_env_activity` only after completed events. It skips `started` events. Each prune deletes at most 500 events. Each store checks `maxAge` on the first completion and then at most once per minute (or once per `maxAge` when shorter).

About 1 in `min(ceil(maxRecords / 100), 125)` completions checks the count independently of the age check. The count can exceed `maxRecords` between checks or while a backlog clears. A `maxRecords` of 100 or fewer applies on every completion. A failed prune logs a warning and does not fail the request. Pass `activityRetention` to `createDatabaseConnectionStore()` to change the limits, or `false` to keep all activity.

The same limits apply separately to finished approvals per owner, measured from creation. Creating a request, listing approvals or counting pending requests clears old decisions and expired MCP tool requests. With `activityRetention: false` the store keeps finished decisions but still clears expired tool requests. Pending decisions without a deadline and active executions stay in the store.

A custom Connections store must supply the token revision as the second `bridge.use()` callback argument. Revocation uses that revision to replace the token with a revoked marker even when the provider cannot confirm revocation. A missing provider endpoint still reports an error after local disconnection. The default Env Bridge supplies it. Connections has no standing administrator access to its bridge. For each call, Env gives it a context for one Connection token and one permission.

## Vite integration

`vitehub({ connections })` discovers `server/connections/*.ts` and `*.connection.ts`, generates the registry and types, mounts the management API in development, and adds the `vitehub connections` CLI. `@vite-hub/connections/vite` exports `hubConnections()`, the plugin that it adds. It is for `vitehub()` and library authors. An app that adds it to `plugins` gets Doctor rule [VHUB0040](https://vitehub.dev/docs/reference/doctor-rules#vhub0040).

These are the options of `connections`:

| Option | Default | Meaning |
| --- | --- | --- |
| `activityRetention` | `{ maxAge: "14d", maxRecords: 10000 }` | How long the database keeps activity, one event per provider request: 14 days and 10,000 events. `maxAge` is a Duration and `maxRecords` is a positive integer. `false` keeps all activity. |
| `actor` | none | Module whose default export is the access policy of the management API, in development and production. |
| `database` | `false` | Module that exports the SQLite or Postgres Drizzle database as `db`. |
| `management` | `false` | Mount the management API in production. Without an actor module, from `actor` or `management: { actor }`, it accepts requests that a Console key signed. |
| `projectRoot` | Vite root | Project root for discovery. |

The actor module default-exports one of these policies:

- A function `(request) => string | Response | undefined`. It authenticates the `Request` and returns `user:<id>` for an authorized manager, `undefined` to reject the request (`403`), or a `Response` to reject it with that response. In a ViteHub app, the `Request` carries the Standard Context of the event, so `getStandardContext(request)` and the Auth helpers accept it. Relative module paths resolve from the project root.
- The string `"console-key"`. It accepts a request that a Console key signed, as operations do: the app has `VITEHUB_CONSOLE_KEY_<NAME>`, and the CLI signs with `VITEHUB_CONSOLE_PRIVATE_KEY_<NAME>`. The manager is `user:<id>` of the Console user, or `user:cli:<NAME>`. `management: true` uses it in production.
- The string `"development"`. It allows a request from this machine as `user:local`, but only when `NODE_ENV` is `development`. A request from another machine, such as a LAN address of `vite --host` or a tunnel, returns `403` with `CONNECTIONS_FORBIDDEN`. Any other runtime returns `500` with `CONNECTIONS_AUTH_REQUIRED`.

Without an actor module, the development server uses `"development"` and a production build with `management: true` uses `"console-key"`.

The management API belongs to the app, not to the Console. Set `connections: { management: true }` in `vitehub()` to mount it in production behind a Console key, or `management: { actor: "./server/connections-auth.ts" }` for your own check.

Without `management`, a production build mounts only `GET /_vitehub/connections/callback`. It finishes the sign-ins that the ViteHub Console starts with the `connections.connect` operation, from `@vite-hub/connections/operations`: the signed Console call names the manager, and the callback needs no app session. The Console's Connections section lists, connects, reconnects, and revokes Connections with `connections.list`, `connections.connect`, and `connections.revoke`.

### Management routes

`createConnectionsHandler({ actor, basePath, runtime })` from `@vite-hub/connections` serves these routes. It returns a Fetchable, `{ fetch(request) }`. `actor` is required and gets the `Request`.

```ts
import { createConnectionsHandler } from "@vite-hub/connections";

const handler = createConnectionsHandler({ actor: "development" });
const response = await handler.fetch(new Request("http://localhost/_vitehub/connections/connect/google"));
```

| Route | Use |
| --- | --- |
| `POST /_vitehub/connections` | Run one JSON action, for example `list`, `revoke`, `set-key`, or `approve`. Same-origin JSON only. |
| `GET /_vitehub/connections/connect/:name` | Start the OAuth flow, set the `state` cookie, and redirect to the provider. Cross-site requests get `403`. |
| `GET /_vitehub/connections/callback` | Complete the OAuth flow. |

Every route runs the access policy itself, before the route body. Middleware is an extra layer and not the only check. A route body gets the Connections runtime only from the access that the policy creates for the current request.

The OAuth callback is reached by a browser redirect from the provider. It completes the flow only when all of these are true:

- The `state` query value is equal to the `state` cookie that the start request set in this browser.
- The `state` is known and not expired. The store deletes it when the callback reads it, so a `state` works one time only.
- The access policy accepts the callback request, and returns the same manager that started the flow. A `state` that another manager started returns `403` and is consumed.

`runtime.complete({ actor, code, state })` applies the same manager check. `actor` must be the manager that called `runtime.authorize()`.

## Generate API catalogs

`pnpm --dir packages/connections run generate` reads the Google Discovery document and writes `src/google/gmail.ts`. It types the Gmail messages, attachments, drafts, labels, threads, history, profile, and filters methods. `useConnection().fetch()` reaches every other Gmail endpoint, such as `users.watch` or the other settings.

See the [Connections documentation](https://vitehub.dev/docs/connections).

Connection stores must implement `state.putForToken(state, revision)` as an atomic write that succeeds only while the encrypted token has that revision. A `null` revision requires the token to be absent. OAuth, refresh, and revocation use this check so older work cannot replace newer Connection metadata.

After a 401, Connections refreshes for the next call. Only reads repeat automatically with the new token, including known MCP reads and setup messages. Raw `fetch` returns the provider’s response even on a server error. A redirect that would repeat a write returns to the caller. If a write has an unknown outcome, check the provider before trying again.

An approved write that was sent to the provider can have an uncertain outcome after a lost response, a provider server error, or a local persistence failure. The runtime reports `CONNECTIONS_EXECUTION_UNKNOWN` and never replays that approval. Check the provider before requesting another approval. The management HTTP handler returns status 409 for this error.

A `400 invalid_token` from Google's revocation endpoint counts as confirmed revocation. Any other `4xx` except `408` throws `CONNECTIONS_PROVIDER_FAILED`, removes the local credential and marks the Connection revoked, and releases the mutation lease so you can revoke or connect again. A `408`, a `5xx`, or a timeout leaves the outcome uncertain, so the lease stays.

After confirmed provider revocation, local recovery reads the current token revision. A persisted revoked marker restores `revoked` state. If the original token remains, recovery marks it `reauth_required` and retains its mutation fence. A newer replacement token is not changed.

## AWS, Azure, and Google Cloud without a stored key

`aws()` from `@vite-hub/connections/aws` and `googleCloud()` from `@vite-hub/connections/google-cloud` call provider APIs as an identity of the host. ViteHub stores no credential for them.

```ts
import { defineConnection } from "@vite-hub/connections"
import { aws } from "@vite-hub/connections/aws"

export default defineConnection({
  provider: aws({ binding: "ORDERS_AWS", origins: ["https://dynamodb.eu-west-1.amazonaws.com"] }),
  access: { server: { read: true, write: ["fetch"] } },
})
```

On Cloudflare, `binding` names a `federated_credentials` binding that you add to the Wrangler config. On Vercel, pass `region` and `roleArn` to `aws()`, or `workloadIdentityProvider` and an optional `serviceAccount` to `googleCloud()`, and ViteHub exchanges the OIDC token of the Function. Inspection shows the Connection as connected. `connect`, `set-key`, and `revoke` fail with `CONNECTIONS_INVALID_REQUEST`, and the message names where to remove the access. Read [AWS and Google Cloud](https://vitehub.dev/docs/connections/aws-google-cloud).

`azure({ origins, tenantId, clientId, scope })` from `@vite-hub/connections/azure` calls an Azure API as a Microsoft Entra app registration in the same way. On Cloudflare, add `binding`, the name of an `oidc_tokens` binding. Read [Azure](https://vitehub.dev/docs/connections/azure).

## Bluesky app passwords

`bluesky({ handle, service? })` from `@vite-hub/connections/bluesky` signs in to an AT Protocol PDS with a handle and an app password. `service` is the PDS origin and defaults to `https://bsky.social`. `handle` is a string or a function, for example `() => useServerEnv().bluesky.handle`.

```ts
import { defineConnection } from "@vite-hub/connections"
import { bluesky } from "@vite-hub/connections/bluesky"

export default defineConnection({
  provider: bluesky({ handle: "alice.bsky.social" }),
  access: { "schedule:mentions": { read: true, write: ["atproto.repo.createRecord", "atproto.repo.uploadBlob"] } },
})
```

Set the app password like an API key. Create it in the Bluesky settings, never use the account password:

```sh
printf %s "$BLUESKY_APP_PASSWORD" | vitehub connections set-key bluesky
```

`set-key` calls `com.atproto.server.createSession` on `service`. The session must belong to `handle`. Another handle fails with `CONNECTIONS_KEY_REJECTED`, which names both handles, and ViteHub stores nothing. A wrong password also fails with `CONNECTIONS_KEY_REJECTED`.

ViteHub seals the app password, the access JWT, and the refresh JWT. Before the access token expires, or when the PDS answers `400 ExpiredToken`, it calls `com.atproto.server.refreshSession` under the durable mutation lease, so concurrent callers cause one refresh. When the refresh token is rejected, it signs in again with the stored app password. A rejected app password or a different DID sets the Connection to `reauth_required`.

The app password and the JWTs go only to `service`. Calls to another origin fail with `CONNECTIONS_ORIGIN_NOT_ALLOWED`. A redirect that leaves `service` drops the `authorization` header, and a redirect from `createSession` or `refreshSession` fails.

The typed catalog has the XRPC methods that a social Agent needs:

| Action id | XRPC method |
| --- | --- |
| `atproto.repo.createRecord`, `atproto.repo.deleteRecord` | `com.atproto.repo.*`. Post and reply with `collection: "app.bsky.feed.post"`. |
| `atproto.repo.uploadBlob` | `com.atproto.repo.uploadBlob`. The body is a `Blob`, `ArrayBuffer`, or `Uint8Array`. A `Blob` sends its own content type. |
| `atproto.identity.resolveHandle` | `com.atproto.identity.resolveHandle` |
| `bsky.feed.getPosts` | `app.bsky.feed.getPosts` |
| `bsky.notification.listNotifications`, `bsky.notification.updateSeen` | `app.bsky.notification.*` |

```ts fragment
const { atproto, bsky } = useConnection("bluesky", { actor: "schedule:mentions" })
const [error, page] = await bsky.notification.listNotifications({ reasons: ["mention"] })
if (error) throw error
for (const mention of page.notifications) {
  const post = { cid: mention.cid, uri: mention.uri }
  await atproto.repo.createRecord({
    requestBody: {
      collection: "app.bsky.feed.post",
      record: { $type: "app.bsky.feed.post", createdAt: new Date().toISOString(), reply: { parent: post, root: post }, text: "Thanks!" },
      repo: "did:plc:example",
    },
  })
}
```

`repo` is the DID that `inspect()` shows. The example treats each mention as the thread root. For a mention inside a thread, take `root` from the `reply.root` of the mention record.

`uploadBlob` cannot wait for an approval, because an approval stores the call as JSON. An actor that needs approval for it gets `CONNECTIONS_DENIED`. `inspect()` shows the DID, the handle, and `credential: "app-password"`. It never shows the password or the tokens. `revoke` calls `com.atproto.server.deleteSession` and deletes the stored credential. Revoke the app password in the Bluesky settings too.

## ChatGPT plan grants

`chatgpt({ appName, appVersion? })` from `@vite-hub/connections/chatgpt` owns a Sign in with ChatGPT plan grant. It needs no client secret. Declare the Agents that may use it:

```ts
import { defineConnection } from "@vite-hub/connections"
import { chatgpt } from "@vite-hub/connections/chatgpt"

export default defineConnection({
  provider: chatgpt({ appName: "My app" }),
  access: { "agent:assistant": { read: true } },
})
```

Start the local app and run `vitehub connections connect chatgpt`. The CLI opens the browser and listens on `127.0.0.1`. Connections validates PKCE, state, nonce and the signed ID token. It stores the issued client ID and refreshes rotating tokens under its existing durable mutation lease. One durable Connections store is one host. Its host ID survives sign-out and import. Keep that store across redeploys.

`vitehub connections inspect chatgpt` shows the account, granted scopes, plan status, token expiry, registration and host ID. It never shows tokens. `vitehub connections models chatgpt` lists models whose visibility is `list`. Only the runtime-owned Codex gateway can use the grant. A public Connection client cannot fetch with it.

For a VM, sign in on the laptop first. Run `vitehub connections export chatgpt --file ./chatgpt-grant.json`, transfer that owner-only file over SSH, then run `vitehub connections import chatgpt --file ./chatgpt-grant.json` against the destination app. Import keeps the destination host ID and immediately rotates the refresh token. Export removes the source token set, so the source can no longer use or revoke the transferred grant. Delete both copies of the transfer file after import. If export is interrupted after removing the source grant, sign in again. Do not copy a running grant to two refresh owners.

Sign out with `vitehub connections revoke chatgpt`. It asks first, and needs `--yes` without a terminal. Revocation keeps the registration and host ID for the next sign-in.

OpenAI plan usage is available to open-source projects, personal apps that run locally, and selected private apps. Paid or remotely hosted apps must join OpenAI's waitlist first. ViteHub does not enforce eligibility or fall back to API billing.
