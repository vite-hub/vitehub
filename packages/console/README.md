# @vite-hub/console

The ViteHub Console as its own app. You deploy it once, people sign in, and each team links its apps. The Console server signs each call to an app's Operations endpoint with the key of that app's link. Apps do not serve Console pages, need no CORS, and run no OAuth server for the Console. console.vitehub.dev runs this app.

This package is private and in progress. `vitehub console deploy` comes next.

To run the Console from the published Docker image, follow [Self-host the Console](https://vitehub.dev/docs/console/self-host).

## Check an upgrade

Run the candidate image against the existing SQLite volume with a read-only mount. Set `IMAGE` to the candidate image with its SHA-256 digest and `VOLUME` to the Docker volume mounted at `/data`. The command runs without Console secrets and never starts the server.

```sh
docker run --rm --mount "type=volume,source=$VOLUME,target=/data,readonly" "$IMAGE" node upgrade-check.mjs
```

If the Console service already sets `VITEHUB_DATABASE_ALLOW_DATA_LOSS`, add `--env "VITEHUB_DATABASE_ALLOW_DATA_LOSS=$APPROVED"` before `"$IMAGE"`. Set `APPROVED` to the exact value the service uses at startup. The Compose upgrade script passes the service's setting to both checks automatically. Approved migrations still appear in `destructive` and count toward reconnections.

The command prints one JSON object. Exit code 0 means the SQLite history matches the candidate and startup permits every pending migration. Review `pending`, the migrations that remove data in `destructive`, and the counts in `reconnect.apps` and `reconnect.mcp`. Those app links and MCP connections must be set up again after the upgrade. A migration can remove data even when the check passes.

Exit code 1 means stop. `blocked` lists migrations that would remove data without the Console's approval. An `error` means the file is missing, unreadable, corrupt or has an incompatible migration history. Check the volume and the image digest. If SQLite needs to recover a journal, stop writes and check a consistent backup. Run the check again with writes stopped before you replace the container. Always back up the volume separately.

### Upgrade a Compose service

Follow [Upgrade with Compose](https://vitehub.dev/docs/console/self-host#upgrade-with-compose). Run on the Docker host with Node.js 24, Compose with `start --wait`, and this package's `compose.yaml`. Keep the original secrets. Drain traffic and stop other writers until you verify the result. The Console stops while the script backs up and replaces the service.

```sh
node scripts/upgrade.mjs "$IMAGE" "$BACKUP" --drained
```

Use a new private backup directory outside the volume. The script checks the candidate before and after the backup, verifies the image and health commit, and restores the data and previous image on a failed start. Save the printed `VITEHUB_CONSOLE_IMAGE` in `.env` before the next Compose command. To undo the upgrade while the candidate still exists, drain traffic and run `node scripts/upgrade.mjs --rollback "$BACKUP" --drained`. This replaces the volume contents and discards all writes since the backup.

## How it works

1. A person signs in with GitHub or a passkey. Open an invitation to join a team without creating one. Otherwise, choose **Just me** to create a team named Personal or **Create a team** to choose a name and optional HTTPS logo URL. Both choices create an ordinary team. For personal teams created automatically in earlier versions, if the team has no apps and the person belongs to exactly one other team, the next sign-in opens that team. Choose **Open Personal** in the account menu to return to the empty personal team. Once it has an app, it appears in the team switcher again. People can make more teams and invite others.
2. An owner or admin of a team links an app with its URL. The Console makes an Ed25519 key pair for the link. It keeps the private key encrypted and shows the public key and the variable that holds it, such as `VITEHUB_CONSOLE_KEY_CONSOLE_3F9A12BC`.
3. You set that variable on the app and deploy. The app needs `console: true`.
4. The Console page calls `/p/<project>/_vitehub/rpc/<operation>` on the Console origin. The Console server checks that the person is a member of the team that owns the project, then signs the call and sends it to the app. The signature covers the exact body bytes and the person who calls: their user id, name, email, team id, and role. The app's `console.authorize` receives them with `via: "console"`. See [Sign Console requests](https://vitehub.dev/docs/console/signed-requests).

Each link has its own variable, so two teams can link the same app, and moving one link to Trash leaves the other.

The project never sees the cookies, `Origin`, or `Authorization` header of the Console page, and the page never sees the private key or the project's cookies. Operations go to `POST /_vitehub/rpc/<operation>`. It stops at a redirect, and names Cloudflare Access when Access sent the call to its sign-in page. It refuses a body that is larger than a 9 MiB file as base64, plus 64 KiB.

The forward sends at most 600 calls a minute from one person to one project. Calls from the Console page, an API key, and the ViteHub MCP count together. The next call gets `429` with `CONSOLE_FORWARD_RATE_LIMITED` and a `Retry-After` header, and does not reach the project. The count is in Better Auth's `rate_limit` table, so every server process sees the same count.

For live Content documents, the Console also signs a WebSocket upgrade and an explicit save for one `/_vitehub/realtime/content/<room>`. Only a member on the Console origin can use this route. The app owns the room, the edit lease, and document access. The connection renews after five minutes to check access again. A Console without WebSocket support keeps one editor at a time.

Forwarded responses use a Console-owned sandbox policy, `nosniff`, and attachment disposition. JSON keeps its media type; other bodies use `application/octet-stream`. The client can read JSON and binary data, while project content cannot run as a document or script on the Console origin.

## Accounts and teams

Sign-in uses Better Auth with `authDatabase()`, `organization()`, and `passkey()` from `@better-auth/passkey`. A team is a Better Auth organization.

- **GitHub**: set `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` (or `VITEHUB_AUTH_GITHUB_CLIENT_ID` and `VITEHUB_AUTH_GITHUB_CLIENT_SECRET`). The callback URL of the GitHub OAuth app is `<console origin>/api/auth/callback/github`. Without GitHub sign-in, people can still accept invitations with a passkey if their Console account already has the invited email.
- **Passkeys**: the first passkey makes the account, with the name the person types. The account cannot accept an invitation until it has an email. A signed-in person adds passkeys and, if configured, connects GitHub from the account menu.
- **Members only**: by default, anyone can sign up. To let in only your company, set `VITEHUB_MEMBERS` (see [Let only members sign in](#let-only-members-sign-in)).
- **Teams**: a new account has no teams until the person accepts an invitation or creates a team as its owner. Owners and admins link projects, move them to Trash, restore them, and invite people. An owner moves a team to Trash after its apps are there. An app or a team in Trash keeps its data and its URL or slug, and nobody can open it until someone restores it. Only a person who is signed in to the Console deletes an item in Trash forever, on the **Trash** page. Members open the projects and only read them, until an owner or admin gives them write access. An invitation is a link to `/invite/<id>` for the recipient's email, valid for 48 hours. The Console sends no email.
- **Default team**: set `VITEHUB_CONSOLE_DEFAULT_TEAM` to a team ID from `vitehub teams list`. Members open that team when they sign in. On the Console home page, people who sign in with the invited, verified email can accept a pending invitation or choose **Not now**.
- **Automatic acceptance**: set `VITEHUB_CONSOLE_AUTO_ACCEPT_INVITES=true` to join the default team on sign-in when a pending, unexpired invitation matches the verified email. The invitation sets the role and app access. Direct invitation links still ask for confirmation.

When a passkey account has no email, it uses a placeholder on the reserved `passkey.invalid` domain. The Console omits the placeholder from signed app callers, Site access tokens and member sessions, CLI sign-in and `whoami`, and the MCP `whoami` tool. OAuth UserInfo is unchanged.

The server keeps at least one passkey or linked GitHub account when a sign-in method is removed, including concurrent requests from other tabs. Apply the database migrations on each host: they enforce this rule in the same statement as the deletion.

### Let only members sign in

Set `VITEHUB_MEMBERS` to the people who may sign up and sign in. For a company, name its GitHub organization:

```sh
VITEHUB_MEMBERS=github-org:acme
```

`@vite-hub/auth` applies the list, as in any ViteHub app. The entries are comma-separated, and the list also takes `github:<account id>`, emails, and `@<email domain>`. See [Configure Auth](https://vitehub.dev/docs/auth/configure). When the list names an organization:

- GitHub sign-in asks for the `read:org` scope. Without `VITEHUB_MEMBERS`, the Console asks for no organization scope.
- A new account is made only for an active member of the organization. A pending invitation is not enough.
- Sign-in and API key access check membership with the person's GitHub token. Auth can reuse a confirmed answer for that token for 5 minutes. Auth also rechecks running sessions every 5 minutes. After Auth detects that a person left the organization, it refuses sign-in and API key access. The person can still use a key to revoke that key.
- When GitHub cannot answer the check, the Console refuses the sign-in (`AUTH_GITHUB_UNAVAILABLE`). It does not let anyone in without an answer.
- Passkey sign-up of a new account answers `403` with `AUTH_NOT_MEMBER`, because a passkey proves no membership. `GET /api/sign-in-methods` answers `"passkeySignUp": false`. A member signs in with GitHub first, then adds passkeys in **Account settings**, and signs in with them after that. A passkey sign-in checks the membership with the GitHub token of the account, so an account without GitHub cannot sign in.
- If the organization restricts OAuth app access, an owner of the organization must approve the Console's GitHub OAuth app. Until then, GitHub answers the check as a refusal.

Set the list before people sign up. Accounts made earlier with only a passkey cannot sign in while the list is set.

## CLI sign-in and API keys

`vitehub login` signs the CLI in with the device flow of RFC 8628. Better Auth's `deviceAuthorization()` keeps the codes in the `device_code` table, and `consoleCliDeviceFlow()` in `src/device.ts` adds the Console's own steps:

1. The CLI posts `client_id=vitehub-cli` and the machine name to `POST /api/auth/device/code`. Other client ids get `invalid_client`.
2. The person opens `/device`, signs in, checks the machine name and the code, and picks a team. **Approve** calls `POST /api/auth/cli/approve`; **Deny** calls `POST /api/auth/device/deny`. Only the person who opened the code can approve it.
3. The CLI polls `POST /api/auth/cli/token`. It answers `authorization_pending`, `slow_down` when the CLI polls faster than every 5 seconds, `access_denied`, or `expired_token` after 15 minutes. After approval it answers an API key for the team, valid for 90 days, once.

Better Auth's own `/device/approve` and `/device/token` are off, so the device flow never gives the CLI a session. Better Auth's limiter counts `/device/code` (10 a minute) and `/cli/token` (30 a minute) for each address in the `rate_limit` table.

An API key starts with `vhk_`. `console_api_keys` keeps its SHA-256 hash and its first 8 characters, never the key. A key acts as the person in one team with their current role there, and stops working when it expires, when it is revoked, or when the person leaves the team. A key can name projects of the team: it then lists and opens only those, links none, and moves none to Trash. A key of a team in Trash gets `401` until someone restores the team. People make, list, and revoke keys in **Account settings** > **API keys**; the Console shows a new key once.

Requests send the key as `Authorization: Bearer vhk_...`. The `/api/projects` routes and the forward accept it in place of a session.

## Env values

Whoever runs a Console can read the values that it stores. So a Console stores no env values until its operator turns them on, and **the hosted Console at console.vitehub.dev never stores values**. Without them, keep values in `.env.<stage>` files and on the host.

To turn values on in a self-hosted Console, set `VITEHUB_CONSOLE_ENV_VALUES=1` and `VITEHUB_CONSOLE_ENV_KEY`, a 32-byte key from `openssl rand -base64 32`. Keep a copy of the key outside the database: without it, the values cannot be read. It is not `VITEHUB_CONSOLE_SECRET`. While values are off, every env route answers `404` with `CONSOLE_ENV_VALUES_OFF`, and the **Env values** page says that this Console does not store values.

The values use `createDatabaseEnvStore()` from `@vite-hub/env/database` in the Console database: AES-256-GCM, a revision for each write, and an activity log. Each app and stage is one namespace, `<project id>:<stage>`. Every app has `production` and `preview`, and a stage that holds a value appears in the list. A stage is lowercase letters, digits, `-`, and `_`.

- Members see the names and when each one changed.
- Owners and admins set, replace, delete, and reveal values. A key that names projects does this only on those projects.
- Each write, delete, and reveal goes in the env activity first, with `operation` `console.set`, `console.delete`, or `console.reveal`. The actor is the person of a session, or `api-key:<key id>` with the person in `target`. A reveal writes a `started` row before it reads a value, then `succeeded` or `failed` with the same `operationId` before it answers. The activity never holds a value.
- `vitehub env pull --from console` reveals every value of a stage and writes `.env.<stage>`.

### Rotate the env key

`VITEHUB_CONSOLE_ENV_KEYS` is a keyring: comma-separated keys, the current key first, then the previous keys. New writes use the current key, and a value that a previous key sealed still reads. Set it in place of `VITEHUB_CONSOLE_ENV_KEY`. With both set, every env route answers `500` with `CONSOLE_ENV_KEY_INVALID`.

1. Create a new key with `openssl rand -base64 32`, and keep a copy outside the database.
2. Remove `VITEHUB_CONSOLE_ENV_KEY`, set `VITEHUB_CONSOLE_ENV_KEYS=<new key>,<old key>`, and deploy.
3. Open the **Env values** page, or call any env route. The first env request of each Console process seals every stored value of every app and stage with the new key, and the host log gets one line: `[vitehub] Env values: sealed <n> values again with the current key, ...`. The values and their revisions stay the same. If it fails, the log says so, reads still work with both keys, and the next request tries again.
4. When the log line is there, set `VITEHUB_CONSOLE_ENV_KEY=<new key>`, remove `VITEHUB_CONSOLE_ENV_KEYS`, and deploy. Delete the old key.

Do not remove the old key before step 3 is done: a value that only the old key opens can no longer be read. A reveal of such a value answers `500` with `CONSOLE_ENV_KEY_MISSING`, returns no value, and logs the reveal as `failed`. Put the old key back in `VITEHUB_CONSOLE_ENV_KEYS` to read it again.

## ViteHub MCP

The Console serves the ViteHub MCP on two addresses. `/mcp` needs no sign-in and has the docs tools. `/mcp/account` needs OAuth with the Console account, or a Console API key as the bearer token, and has the docs tools and the account tools.

[The ViteHub MCP page](https://vitehub.dev/docs/console/mcp) lists every tool and the OAuth scopes that some tools need.

```sh
claude mcp add --transport http vitehub https://console.vitehub.dev/mcp/account
```

The client registers itself (Dynamic Client Registration), and the browser opens `/oauth`. There the person signs in with GitHub or a passkey and allows the client. `mcpOAuth()` in `server/auth.ts` adds Better Auth's `jwt()` and `oauthProvider()`. Their tables (`jwks`, `oauth_client`, `oauth_access_token`, `oauth_refresh_token`, `oauth_consent`, and the others) are in the first migration.

The account tools act on the team that the person opened last in the Console, else their first team, and they keep the rules of the HTTP routes because they call the same code:

- `link_app` and `archive_app` need the `owner` or `admin` role. `link_app` returns the variable line that the app must set, such as `VITEHUB_CONSOLE_KEY_CONSOLE_3F9A12BC=<public key>`. With `kind: "site"` it registers a site for Hosted Comments, as `POST /api/projects` does, and returns the `<script>` tag of the embed instead.
- `archive_app` moves an app to Trash, and `archive_team` moves a team there. `list_trash` lists the Trash, and `restore_from_trash` returns an app with its key and its hosted comments, or a team with its members. `archive_team` and the restore of a team need the `teams:write` scope. No tool deletes an item forever: `trash.purge` runs only for a person who is signed in to the Console, and an API key gets `CONSOLE_TRASH_PURGE_FORBIDDEN`.
- `check_app` calls `project.get`, and `list_operations` returns the sections and operations of the app.
- The account tools call the app's Operations endpoint through the forward, signed with the key of the link for the person, with `surface: "mcp"` in the signed `x-vitehub-caller`. The Agent's access token never reaches the app. The app applies its MCP rules: it refuses operations with `exclude.mcp` (such as `documents.action`), runs the others with the `mcp` surface (so `content.save` needs `ifDigest`), and lists only those in `project.get`.
- `read_operation` runs reads and dry runs, including `content.publish` with `dryRun: true`. The Console signs `readOnly: true`, and the app refuses any call that changes data.
- `run_operation` runs only `comments.reply`, `comments.resolve`, and `content.save`. It has `destructiveHint: false`, so a client that asks only before destructive tools runs it without asking.
- `run_destructive_operation` runs changes that require confirmation, including writes such as `kv.set` and `blob.put`. Clients can use `destructiveHint: true` to decide when to prompt. Ask the user before passing `confirm: true`. The Console then signs `confirmed: true`. That input is a caller assertion, not proof of consent. The app refuses changes that require confirmation on the signed MCP surface without signed confirmation.

## MCP client

Console tries `server/discover` first for MCP `2026-07-28`. It uses `initialize` for older servers.

The **MCP client** page of the account area connects to MCP servers from the Console server, not from the app. The page sends each call to `POST /api/mcp-client/<operation>`, with the same `mcp-client.*` operation names as the app's own section. Each connection belongs to one person and works in every project. The Console seals it with `VITEHUB_CONSOLE_SECRET`, bound to that person and id, in `console_mcp_connections`. A person can keep 20 connections. The page suggests the MCP servers that the projects of the active team announce. OAuth client registrations are in `console_mcp_clients`, below a SHA-256 of the server and redirect URL. The OAuth callback is `<console origin>/mcp-client/callback`, so register that URL when a server needs a fixed callback. API keys cannot use the connections.

The Console refuses private MCP addresses, such as `localhost` and `10.0.0.8`, as it does for project links. To use an MCP server that only listens on your computer:

- Run a self-hosted Console on the same computer or network with `VITEHUB_CONSOLE_ALLOW_PRIVATE=true`. It then also accepts `http:` for private addresses.
- Or put the server behind an HTTPS tunnel and connect to the tunnel URL.

## Page tools for apps

The Console serves the Console tool of the page tools pill (`page-tool.js`) and the menu of the pill (`account.js`). `/page/<version>/<file>` moves with `307` to `/page/<version>/<hash>/<file>`, which never changes and has `cache-control: public, max-age=31536000, immutable`. The move keeps the query. The files are public, with `access-control-allow-origin: *`, so a page loads them as cross-origin modules without cookies.

The contract with an app's page tools loader:

- The app reads its Site access cookie at `<base>/_vitehub/page/tools`. Only members get the `console` role. The Console limits signed Comments roles to the member’s sections and the app’s policy. A member can use Comments without permission to manage guest invites. Site cookies last up to 12 hours. Hosted Comments checks access on each request.
- The `script` of the Console tool is `<console origin>/page/<vite-hub version>/page-tool.js?base=<app base>`. The tool reads the app base from `base` and opens the Console that served it. It adds the item **Open in the Console** to the menu of the pill and draws no button in the bar. When the page shows a document, it also adds **Edit this page**, which opens `/open?embed=editor` of the Console in a window of the pill. Only that response may be framed, by the origin of the registered project URL (`src/editor-embed.ts`).
- The menu of the pill, with the person who is signed in, is `<console origin>/page/<vite-hub version>/account.js`. Its default export is `mountViteHubPageAccount` from `@vite-hub/internal/runtime/page-account`.
- An app with a Content Security Policy adds the Console origin to `script-src`, for example `script-src 'self' https://console.vitehub.dev`. A policy with `'strict-dynamic'` ignores origins, so the app must then serve the same files itself.

## Configure

| Variable | Use |
| --- | --- |
| `BETTER_AUTH_SECRET` | The key that signs sessions, at least 32 characters. |
| `VITEHUB_PUBLIC_URL` | The public URL of this Console, such as `https://console.example.com`, read when the server starts. Sign-in uses this URL, Auth also uses it when it starts without a request, and the Console accepts signed calls through a Console link only for it. Required on Node, including Docker. A change needs a restart, not a new build. |
| `VITEHUB_CONSOLE_PUBLIC_URL` | Optional, build time. Writes the public URL into the build, where it wins over `VITEHUB_PUBLIC_URL`. The Docker image does not set it. |
| `VITEHUB_TRUST_PROXY` | Optional. `1` trusts `X-Forwarded-Proto` and `X-Forwarded-Host` from the proxy in front of the Console. |
| `VITEHUB_CONSOLE_SECRET` | The key that encrypts the private keys of the project links, at least 32 characters. Create it with `openssl rand -hex 32`. If it changes, the Console cannot open the keys, and teams must link their projects again. |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | Optional. GitHub sign-in. |
| `VITEHUB_MEMBERS` | Optional. Who may sign up and sign in, such as `github-org:acme`. Unset lets anyone sign up. See [Let only members sign in](#let-only-members-sign-in). |
| `VITEHUB_CONSOLE_DEFAULT_TEAM` | Optional. The team ID to open for its members on sign-in. This setting grants no access. |
| `VITEHUB_CONSOLE_AUTO_ACCEPT_INVITES` | Optional. Set to `true` to accept matching invitations to the default team on sign-in. Off by default. |
| `VITEHUB_CONSOLE_HOME_LINK_LABEL`, `VITEHUB_CONSOLE_HOME_LINK_URL` | Optional. A link back to the site that this Console belongs to, on the sign-in page and in the sidebar. Both are needed, and the URL must use `https:`. No link by default. |
| `VITEHUB_CONSOLE_ALLOW_PRIVATE` | `true` lets the Console link private addresses, such as `localhost`, `10.0.0.8`, or `*.internal`, over `https:` or `http:`. Off by default, so a person who links a project cannot make the Console fetch an address in its own network. The check reads the host name: a public name that resolves to a private address passes it. |
| `VITEHUB_CONSOLE_COMMENTERS` | Optional. The emails, comma-separated, of the people who may comment on the Console's own pages. A signed-in account is not enough. Without it, nobody may. |
| `VITEHUB_CONSOLE_ENV_VALUES` | Optional. `1` stores env values in this Console. Off by default. The operator can read the stored values. See [Env values](#env-values). |
| `VITEHUB_CONSOLE_ENV_KEY` | The 32-byte key that encrypts env values, as base64 or 64 hex digits. Required when `VITEHUB_CONSOLE_ENV_VALUES` is `1`, unless `VITEHUB_CONSOLE_ENV_KEYS` is set. |
| `VITEHUB_CONSOLE_ENV_KEYS` | Optional. In place of `VITEHUB_CONSOLE_ENV_KEY` during a rotation: comma-separated keys, the current key first. See [Rotate the env key](#rotate-the-env-key). |
| `VITEHUB_CONSOLE_KEY_<NAME>` | Optional. The public key of a link to this Console from a Console, such as itself. See [Link the Console to itself](#link-the-console-to-itself). |
| `PORT`, `HOST` | Optional, Node only. The port and the address that `node .output/server/index.mjs` listens on. The defaults are `3000` and all addresses. The Docker image sets `PORT=3000` and `HOST=0.0.0.0`. |
| `GET /api/health` | Not a variable: the route that answers `200` with `{ "ok": true, "commit" }` while the server runs. The Docker image checks it. |

## Link the Console to itself

The Console is a ViteHub app with Comments and `console: true`, so you can comment on its pages and triage the comments in a Console, as with any app:

On Node (including Docker), first start the Console with `VITEHUB_PUBLIC_URL` set to its own public URL, as in the VPS steps below. Signed calls trust only that origin.

1. Set `VITEHUB_CONSOLE_COMMENTERS` to your email, such as `wrangler secret put VITEHUB_CONSOLE_COMMENTERS --config .output/server/wrangler.json`. On the next page you open, the tools pill shows **Comments**.
2. In the Console, **Link an app** with the Console's own URL, such as `https://console.vitehub.dev`. The next page shows a line `VITEHUB_CONSOLE_KEY_CONSOLE_<ID>=<public key>`.
3. Set that line on the Console, such as `wrangler secret put VITEHUB_CONSOLE_KEY_CONSOLE_<ID> --config .output/server/wrangler.json`, then click **Check connection**.

A call through the link comes from the Console's server to its own public URL, signed like a call to any other app. Comments in the Console follow the same list: the person that the Console signs needs an email in `VITEHUB_CONSOLE_COMMENTERS`.

## Routes

The `/api/projects` routes and the forward need a session or an API key. They act on the session's active team, and a person who is not a member gets `403`.

| Route | Use |
| --- | --- |
| `GET /api/account` | The person, their teams, their roles in the session's team, and its projects, with one session check. The page HTML starts this read with `<link rel="preload">` when the request has a session cookie. Signed out, it answers `401`. |
| `GET /api/project-team?project=<app URL>&app=<id>` | The single team through which the signed-in person can access the project, or `{ "teamId": null }` when none or several match. The optional `app` id distinguishes links to the same URL. Pass `kind=app` to skip Hosted Comments-only registrations. |
| `GET /api/projects` | The projects of the team, with the public key of each link (`publicKey`) and its variable (`keyVariable`). |
| `POST /api/projects` | Owners and admins link a project with `{ "url": "https://app.example.com", "label": "Docs" }`. Set `"kind": "site"` to register a static site for Hosted Comments. A site registration has `publicKey: null` and `keyVariable: null`. Answers `201` with the new project and `400` for an invalid URL. When the team already linked the URL the same way, it answers `200` with that project and its key, so a deploy script can call it on every deploy. It answers `409` when the team linked the URL as the other kind (app or site), or when the Console cannot open the existing app's signing key. |
| `POST /api/projects/<id>/check` | Call `project.get` on the project. `linked` is `true` once the project has the public key. |
| `PATCH /api/projects/<id>` | Owners and admins rename a project: `{ "label": "Docs" }`. `{ "label": null }` removes the label, so the Console shows the name that the app reports. The key of the link does not change. |
| `DELETE /api/projects/<id>` | Owners and admins move a project to Trash. The answer is `200` with the project. The project keeps its key and its hosted comment threads and replies, and its URL stays taken in the team: linking it again returns `409` with `CONSOLE_PROJECT_IN_TRASH`. Restore it, or delete it forever, on the **Trash** page. |
| `/p/<id>/_vitehub/**` | The forward to the project's data routes. |
| `POST /mcp`, `POST /mcp/account` | The ViteHub MCP. `/mcp` needs no session; `/mcp/account` needs an OAuth access token or a Console API key instead of a session. |
| `GET /oauth` | The sign-in and consent page of MCP clients. It needs no session. |
| `POST /api/mcp-client/<operation>` | With a session: one `mcp-client.*` operation of the MCP client page, run by the Console server. |
| `GET /mcp-client/callback` | The OAuth callback of the MCP client page. The page completes the sign-in. |
| `GET /page/<version>/<file>` | `page-tool.js` and `account.js` for the page tools pill of apps. No session. |
| `GET /api/sign-in-methods` | `{ "github": true, "passkeySignUp": true }`. `github` is `true` when GitHub sign-in is configured. `passkeySignUp` is `false` when `VITEHUB_MEMBERS` is set. |
| `GET /api/whoami` | With an API key: the person, the team, the roles, the projects of the key, and its expiry. `vitehub whoami` calls it. |
| `GET /api/api-keys`, `POST /api/api-keys` | With a session: list the person's API keys, or make one with `{ "name": "CI", "teamId": "<team>", "projectIds": ["<project>"], "days": 90 }`. Only `name` is required. The answer of `POST` holds the key once, in `key`. |
| `DELETE /api/api-keys/<id>` | With a session, revoke one of the person's keys. With an API key, `DELETE /api/api-keys/current` revokes that key, as `vitehub logout` does. |
| `GET /api/projects/<id>/env` | The stages of a project. Every env route answers `404` with `CONSOLE_ENV_VALUES_OFF` while values are off. |
| `GET /api/projects/<id>/env/<stage>` | The names of a stage and when each changed, and `canReveal`. Never values. |
| `PUT /api/projects/<id>/env/<stage>/<NAME>` | Owners and admins set or replace a value: `{ "value": "..." }`. |
| `DELETE /api/projects/<id>/env/<stage>/<NAME>` | Owners and admins delete a value. |
| `POST /api/projects/<id>/env/<stage>/reveal` | Owners and admins read values: `{ "names": ["API_TOKEN"] }`, or `{}` for every value of the stage. |
| `GET /api/projects/<id>/env/<stage>/<NAME>/activity` | Owners and admins read the writes and reveals of a name. |
| `GET /api/projects/<id>/site` | Site access of a project: the browsers with a pass (`sessions`, with the roles of the guest invite or of the member's last token), the open guest invites, and the roles that the app gives the caller (`grants`). Each Site access route first asks the app with the signed `site.access` call, so `console.authorize` decides; the routes that change Site access also need write access to the `site` section. |
| `POST /api/projects/<id>/site/invites` | Invite a guest: `{ "name": "Grace", "grants": ["comments-write"], "expiresInDays": 7, "path": "/docs" }`. `expiresInDays` is 1, 7, or 30. Guests never get `console` or a role that the app marks `membersOnly`. The answer of `201` holds the link `/i/<secret>` once. |
| `DELETE /api/projects/<id>/site/invites/<id>` | Revoke an invite that nobody opened. |
| `POST /api/projects/<id>/site/codes` | A one-time code for the caller, such as for a phone: `{ "path": "/runs/42" }`. The answer holds the link `/go/<secret>`. It works once, for 10 minutes. |
| `DELETE /api/projects/<id>/site/sessions/<id>` | Revoke the pass of a browser. The Console signs no new token for it. |
| `POST /api/projects/<id>/site/token` | A Site access token for the caller, a member of the team: `{ "path": "/docs", "state": "<state hash of the app>" }`. The answer is `{ "url": "<app>/_vitehub/site?token=vst1.…" }` and sets the browser's revocable Console pass, as a signed-in `/visit` does. Revoking a pass does not revoke a token the app already accepted; it can remain valid for up to 12 hours. A member with a Console session can get a new pass. |
| `POST /api/projects/<id>/site/open` | Start an impersonation or a Content preview for the caller, a member of the team: `{ "kind": "impersonate", "target": { "action": "start", "userId": "<user>" } }`, `{ "kind": "impersonate", "target": { "action": "stop" } }`, or `{ "kind": "preview", "target": { "section": "content", "collection": "posts", "id": "hello" } }`. The Console first calls the app operation of the kind (`auth.impersonate`, `auth.stop-impersonating`, or `documents.preview`) as the caller. It keeps the intent for 60 seconds in a cookie of this browser and answers `201` with `{ "url": "<app>/_vitehub/site?…&intent=<id>", "expiresAt" }`. It does not ask `site.access`. |
| `GET /visit?app=<app URL>&state=<state hash>&return=<path>&project=<id>` | The app's `/_vitehub/site` sends a browser here. With a pass of this browser, or a session of a team member, of the `project` when it is set, the Console asks the app with the signed `site.access` call and signs a token for 60 seconds with the roles of the current policy. A guest gets only the invite roles that the inviter can still give. Then it goes back to the app. Else it opens `/open?…&app=<id>`, which asks for a sign-in. It needs no session. With `&intent=<id>`, it needs the session of the member who started the intent, in the browser that holds its cookie. It calls the app operation of the intent again as that member, and signs an `impersonate` or `preview` token for 60 seconds with the path that the app answered. |
| `GET /i/<secret>`, `GET /go/<secret>` | Open a guest invite or a one-time code once. First the Console asks the app with `site.access`: for a code, as its member; for an invite, as the inviter, who must still give at least one of the invite's roles to guests. If not, it answers `403` and the link stays unused. The browser gets a pass for 7 days, renewed on each visit, and goes to the app's `/_vitehub/site` with a signed handoff. The handoff sends the browser back to the Console that set the pass. A second open answers `410`. They need no session. |
| `GET /device` | The page where a person approves `vitehub login`. It needs no session to open. |
| `/api/auth/**` | Better Auth: sign-in, passkeys, and teams (`/api/auth/organization/*`). |

Another path with a dot, such as `/favicon.ico`, answers `404`, except below `/agents/`, `/content/`, `/databases/`, and `/invite/`. Other paths answer with the Console page, built by `pnpm --filter vite-hub build:console-account`. Build it before the app.

## Deploy

`vitehub console deploy` will run these steps for you. Until it ships, run them from `packages/console`. Each host keeps the Console's data in its own database, so run the same steps again to update.

| Host | Database | Limits |
| --- | --- | --- |
| VPS (Node, with or without Docker) | SQLite in `/data` with Docker, or under `VITEHUB_DATA_DIR` with plain Node. The server runs migrations at start. | You run TLS, such as Caddy. It can link apps on a private network with `VITEHUB_CONSOLE_ALLOW_PRIVATE=true`. |
| Cloudflare Workers | D1 | Cannot reach private addresses. The build sets `global_fetch_strictly_public`, without which a Worker that fetches another Worker on the same zone gets error 1042. |
| Vercel | Hosted libSQL, such as Turso from the Vercel Marketplace | Request bodies stop at 4.5 MB, so Blob and Media uploads above that fail through the Console. Cannot reach private addresses. |

Pages with Hosted Comments show a change to a thread at once, through Realtime. Before each notice the Console checks the session of each page again. A page whose session expired or lost access gets no more notices, and it closes its socket. On Node the rooms are in the server process. On Cloudflare the build adds a Durable Object to `wrangler.json`, with the migration tag `vitehub-realtime-v1`. Vercel has no Realtime, so these pages load their threads again on tab focus and every 30 seconds while visible.

### VPS with Docker

The image `ghcr.io/vite-hub/console` runs the Console on Node with SQLite in `/data`. Tags: `latest` is the newest release, `0.7` and `0.7.0` are releases, `main` follows the main branch, and `sha-<commit>` is one commit. It runs as the `node` user and checks `GET /api/health`.

The image takes its public URL when it starts, so one image serves any URL. Create each secret with `openssl rand -hex 32` and export it as `BETTER_AUTH_SECRET` or `VITEHUB_CONSOLE_SECRET` before running Docker. Keep `VITEHUB_CONSOLE_SECRET` in a password manager: without it, the Console cannot open the private keys of the project links.

```sh
docker run -d --name vitehub-console --restart unless-stopped \
  -p 127.0.0.1:3000:3000 -v vitehub-console:/data \
  -e VITEHUB_PUBLIC_URL=https://console.example.com \
  -e BETTER_AUTH_SECRET -e VITEHUB_CONSOLE_SECRET \
  ghcr.io/vite-hub/console:latest
```

Or use `compose.yaml` in this folder: set `VITEHUB_PUBLIC_URL`, `BETTER_AUTH_SECRET`, and `VITEHUB_CONSOLE_SECRET`, then run `docker compose up -d`. It publishes the Console on `127.0.0.1:3000`; set `VITEHUB_CONSOLE_PORT` to use another port. Put a TLS proxy such as Caddy in front of it. To build the image from this checkout, run `docker compose up -d --build`, or from the root of the repository:

```sh
docker build -f packages/console/Dockerfile -t vitehub-console .
```

Inside the container, `localhost` refers to the container, not the host. To link an app on the host, use an HTTPS URL the container can reach, such as `https://app.example.com`, with a certificate the container trusts. If the app uses a private address, set `VITEHUB_CONSOLE_ALLOW_PRIVATE=true`. This setting does not allow plain HTTP to the host.

To check an image, run `node scripts/host-smoke.mjs docker <image>` from this folder. It starts the image with only runtime variables and runs the host smoke checks, the env value checks, and a signed link from the Console to itself.

### VPS without Docker

Before you build, create a persistent directory for SQLite, such as `/var/lib/vitehub-console`. The Console service user must be able to write there. Set `VITEHUB_DATA_DIR` to that path at build time. The server runs the migrations when it starts.

Set `VITEHUB_PUBLIC_URL` to the URL that people open when the server starts. Put a TLS proxy such as Caddy in front of the Console and send traffic to `127.0.0.1:3000`.

Create each secret with `openssl rand -hex 32`, save it, and set `BETTER_AUTH_SECRET` and `VITEHUB_CONSOLE_SECRET` in your shell before you run these commands. Reuse the same secrets when you restart the Console.

```sh
VITEHUB_DATA_DIR=/var/lib/vitehub-console vp build &&
VITEHUB_PUBLIC_URL=https://console.example.com \
BETTER_AUTH_SECRET="${BETTER_AUTH_SECRET:?Set BETTER_AUTH_SECRET first}" \
VITEHUB_CONSOLE_SECRET="${VITEHUB_CONSOLE_SECRET:?Set VITEHUB_CONSOLE_SECRET first}" \
PORT=3000 HOST=127.0.0.1 node .output/server/index.mjs
```

To try it on your computer, omit `VITEHUB_DATA_DIR` at build to use the default `.data` directory in the writable Console checkout. Start with `PORT=4795 VITEHUB_PUBLIC_URL=http://localhost:4795`. Add `VITEHUB_CONSOLE_ALLOW_PRIVATE=true` at start to link apps that run on your computer.

### Cloudflare

```sh
wrangler d1 create vitehub-console    # note the database id
VITEHUB_HOST=cloudflare VITEHUB_CONSOLE_D1_ID=<id> vp build
wrangler d1 migrations apply DB --remote --config .output/server/wrangler.json
wrangler secret put VITEHUB_CONSOLE_SECRET --config .output/server/wrangler.json   # and BETTER_AUTH_SECRET, GITHUB_CLIENT_SECRET
wrangler deploy --config .output/server/wrangler.json
```

### Vercel

Add a Turso database from the Vercel Marketplace to the project, so the project has `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`. Then:

```sh
VITEHUB_HOST=vercel TURSO_DATABASE_URL=... TURSO_AUTH_TOKEN=... vitehub database migrate
VITEHUB_HOST=vercel vp build
vercel env add VITEHUB_CONSOLE_SECRET    # and BETTER_AUTH_SECRET, GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET
vercel deploy --prebuilt --prod
```

## Develop

```sh
corepack pnpm --dir packages/console exec vitehub database migrate
VITEHUB_CONSOLE_SECRET=$(openssl rand -hex 32) VITEHUB_CONSOLE_ALLOW_PRIVATE=true corepack pnpm --dir packages/console run dev
corepack pnpm --dir packages/console run test
```

CI builds the Console for each host from the same commit and runs the same checks against the running build: the real page, a write and read in the database after the migrations, and `/mcp`. Then it checks env values on the database of that host. It writes a test owner, a member, and their API keys into the database, and starts the build three times: with values off, as console.vitehub.dev runs, with values on, and with values on and another key. With values on, an owner sets, lists, reveals, and deletes a value over HTTP, a member gets `403`, the activity and the database hold no plain value, and another key opens no value: the reveal answers `CONSOLE_ENV_KEY_MISSING` and the activity logs it as failed. Run them for one host after you build the page:

```sh
cd packages/console
VITEHUB_HOST=node vp build && node scripts/host-smoke.mjs node    # or cloudflare, vercel
node scripts/smoke.mjs https://console.example.com                # only the checks, against a running Console
```
