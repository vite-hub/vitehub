---
title: Signed Console requests
description: Make an Ed25519 key pair for the CLI or CI, sign calls to the Console endpoint of your app, and rotate or revoke one key at a time.
navigation.title: Signed requests
navigation.order: 21
navigation.group: Secure it
icon: i-lucide-key-round
---

Every call to the Console endpoint carries an Ed25519 signature, so reading the host env or a pulled `.env` file is not enough to call it. Each caller has its own key pair, such as one per Console link and one for the CLI in CI, and the app keeps only the public keys in `VITEHUB_CONSOLE_KEY_<NAME>` variables. The build contains no keys.

## Call through the Console

After `vitehub login`, operation commands such as `logs list`, `kv list`, `blob list`, `email outbox list`, `rate-limit peek`, `env list`, and `agent get` can use `--url` without a separate private key. The CLI finds the app in the Console, and the Console signs the call for you with your role in the team:

```bash [Terminal]
pnpm vitehub login
pnpm vitehub logs list --url https://app.example.com
```

The app must be linked in that Console, such as by [`vitehub deploy`](/docs/cli/project#link-the-app-in-the-console) or `vitehub apps link`, and both the Console and the deployed app must support CLI forwarding. If the Console does not support forwarding, has no matching link, or a `VITEHUB_CONSOLE_PRIVATE_KEY_<NAME>` is set, the CLI calls the app directly. The [Content transfer commands](/docs/content/cli#move-published-content) use forwarding for `export` and `load`. Other Content commands and the Workspace checkout commands `vitehub pull` and `vitehub push` still use a private key to sign direct requests.

Discovery and the operation share the `--timeout` budget. If discovery fails, the CLI warns and calls the app directly if time remains. Once a call is sent through the Console, the CLI does not retry it directly.

## Make a key for the CLI

::copy-prompt
Ask me to run `vitehub secret console-key ci` in my own terminal outside agent tools and store the private key in the CLI's secret store, then use only the public key to configure this app's deployment. Follow https://vitehub.dev/docs/console/signed-requests#make-a-key-for-the-cli
::

The [Console](/docs/console/get-started#link-a-deployed-app) gives you the line for its own key. For the CLI, make a key pair:

```bash [Terminal]
pnpm vitehub secret console-key ci
# The app: set this variable on the deployment.
VITEHUB_CONSOLE_KEY_CI=<public key>
# The CLI: keep this one secret, such as in a CI secret. Remove the app variable to revoke it.
VITEHUB_CONSOLE_PRIVATE_KEY_CI=<private key>
```

Set the public key on the server, such as with `wrangler secret put VITEHUB_CONSOLE_KEY_CI` on Cloudflare. It is 43 base64url characters, the raw 32 bytes of the Ed25519 key, and `<NAME>` holds capital letters, digits and underscores. The server reads the variables on each request.

Set the private key where the CLI runs, and every command with `--url` signs with it:

```bash [Terminal]
VITEHUB_CONSOLE_PRIVATE_KEY_CI=<private key> vitehub logs list --url https://app.example.com
```

The CLI signs with the `<NAME>` of its one `VITEHUB_CONSOLE_PRIVATE_KEY_<NAME>` variable. Two of them are an error.

::warning
The holder of a private key decides which person it signs as, so trust the person as much as the key. Keep private keys out of source code and client bundles.
::

## Give each caller its own key

```bash [Terminal]
VITEHUB_CONSOLE_KEY_CONSOLE_3F9A12BC=<console public key> \
VITEHUB_CONSOLE_KEY_CI=<ci public key> \
node .output/server/index.mjs
```

Hosts never give a secret back, so one variable per caller lets a command add or remove its own key without reading the others, and removing one variable revokes only that caller.

To rotate with no downtime, add the public key of a new pair under a new name and deploy, give the caller the new private key, then remove the old variable and deploy again. The old key stops working at once.

## Set the app origin

The signature covers the app origin, so a request signed for one app, such as a preview, fails on another app with the same key. The origin comes from `vitehub({ publicUrl })` when it is set, else from the `VITEHUB_PUBLIC_URL` variable of the server. On Node.js one of them is required, because Node.js adapters build the request URL from the caller's `Host`, and signed requests without a matching origin fail with `500 CONSOLE_SIGNATURE_ORIGIN`. Set `VITEHUB_PUBLIC_URL` when one build, such as a Docker image, runs on several URLs; a change needs a restart, not a new build. Use the string form for one deployment origin; the function form permits its configured Agent origins. Other hosts can use the request URL as the platform routed it. Forwarding headers never set the origin.

A signature is valid for 5 minutes, and within them the same request can run again on the same app. TLS keeps others from reading it.

## Sign calls to a development server

```bash [Terminal]
VITEHUB_CONSOLE_PRIVATE_KEY_CI=<private key> vitehub kv list --url http://localhost:3000
```

Without `--url`, a command calls its project's dev server unsigned. A dev server with `console: true` and no `VITEHUB_CONSOLE_KEY_<NAME>` answers it from this machine. Once a key is set, pass `--url` with the dev server's origin to sign the call, and on Node also set `publicUrl` to that origin. See [Development server](/docs/console/development).

## The signature format

| Header | Value |
| --- | --- |
| `x-vitehub-signature` | `key=<NAME>, t=<seconds>, origin=<app origin>, body=<SHA-256>, v1=<signature>`, or `v2=<signature>` for a caller with `sections` |
| `x-vitehub-caller` | Base64url JSON of the caller: `{"via":"cli"}`, or `{"via":"console","user":{...},"team":{...}}` from the Console. For forwarded CLI or MCP calls the Console adds `"surface":"cli"` or `"surface":"mcp"` and `"confirmed":true` after the person agrees to a destructive call. The MCP also adds `"readOnly":true` for `read_operation`, and the Console adds it on each call of a [read-only member](#read-only-callers). For a member with [section limits](#section-limits) the Console adds `"sections":[...]`. Older apps that do not recognize the signed surface refuse the call. |

The signature is Ed25519 over these lines, joined with a line feed:

```txt
vitehub-signature-v1
POST
/_vitehub/rpc/kv.list
https://app.example.com
1794400000
CI
<SHA-256 of the exact body bytes, base64url>
<the x-vitehub-caller header>
```

The path and query are the ones that the app receives, with any mount, such as `/portal/_vitehub/rpc/kv.list`. Operations use `POST /_vitehub/rpc/<operation>`, so a signature for one operation fails on another.

For [live editing](/docs/content/editing-together#connect-through-an-account-console), the Console server also signs a WebSocket upgrade (`GET`) and a binary save (`POST ?document=save`) for one `/_vitehub/realtime/content/<room>`. The signature covers the room, query and body. These requests require a Console member. The CLI and MCP cannot open a room. The app checks the document permissions on each connection and save.

The server checks in this order, and each refusal is `401` with a code and a fix:

| Code | Why |
| --- | --- |
| `CONSOLE_SIGNATURE_MISSING` | The request has no signature. A bearer token or a cookie does not count. |
| `CONSOLE_SIGNATURE_STALE` | The time is more than 5 minutes before or after the app clock. |
| `CONSOLE_SIGNATURE_ORIGIN` | The request was signed for another origin. |
| `CONSOLE_KEY_UNKNOWN` | The app has no `VITEHUB_CONSOLE_KEY_<NAME>` for the name in the signature. |
| `CONSOLE_SIGNATURE_INVALID` | The signature does not match: another key, another path, another person, or a malformed header. |
| `CONSOLE_SIGNATURE_BODY` | The body is not the body that was signed. |

A `401` carries `WWW-Authenticate: VitehubSignature realm="vitehub-console"`. With no key variable set, every signed request and every request to a deployment gets `500` with `CONSOLE_KEY_NOT_CONFIGURED`, and with one that is not a key, `500` with `CONSOLE_KEY_MALFORMED`, naming the variable. Each of these `500` answers, and `500 CONSOLE_SIGNATURE_ORIGIN`, also prints the diagnostic in the server log of the app, so you can find the cause on the host.

## Section limits

When a team member has [section limits](/docs/console/account/members#section-limits) on the app, the Console puts them in the caller as `"sections"`: a section id, or `"<section>:read"` to only read it. A caller with `sections` signs `vitehub-signature-v2` as the first line instead of `vitehub-signature-v1`, and sends the signature as `v2=`. A `v1` signature with `sections`, or a `v2` signature without them, is refused.

The app keeps only the sections that both its `console.authorize` and the caller give, and makes a section read-only when either side only reads it. When nothing is left, it answers `403 CONSOLE_ACCESS_DENIED`. The limits never add a section that the app does not give.

An app on a `vite-hub` version without section limits does not know `v2=` and answers `401 CONSOLE_SIGNATURE_INVALID`, so it never runs the call with more sections than the member has. Update the app to give access to members with limits.

## Read-only callers

A team member with the role `member` and no app grant only reads. See [App access](/docs/console/account/members#app-access). The Console signs each call of this member, from a page, the CLI, an API key, or MCP, with `"readOnly":true`. The app runs reads and dry runs, and answers `403 CONSOLE_ACCESS_DENIED` for each write or destructive operation. `consoleAccessWrites()` is `false` for each section, so the Console hides the write controls, the same as for `"<section>:read"`. Content rooms bind the member to read.

An app on an older `vite-hub` acts as follows:

- From `vite-hub` 0.2.0, the app refuses each write of the member with `403`. An app without this change still shows the write controls to the member, but each write fails. Update the app to hide them.
- Before 0.2.0, the app does not know `readOnly` and refuses the signed caller. The member cannot open the app. Update the app.
- The Console itself refuses live Content saves, Site access changes, Site visits, and Comments changes of the member, for each app version.

Owners, admins, and members with write access do not get `readOnly`, so older apps treat them as before.
