---
title: ViteHub MCP
seo.title: ViteHub MCP server for docs and your apps
description: Connect a coding agent to the ViteHub MCP to read the docs, and sign in with your Console account to run the operations of your apps.
navigation.order: 30
navigation.group: Agents and tools
icon: i-lucide-plug
---

## Connect an agent

Pick your client. Each one adds the server as `vitehub`, so prompts such as "use the vitehub MCP server" match.

::mcp-install
  :::mcp-client{label="Claude Code" icon="i-simple-icons-claude" method="Terminal"}
    1. Add the server from your terminal:

       ```bash [Terminal]
       claude mcp add --transport http vitehub https://vitehub.dev/mcp
       ```

       It is added for the current project. Add `--scope project` to share it with your team through `.mcp.json`, or `--scope user` for all your projects.
    2. Start a new session and ask Claude Code to list the `vitehub` tools.
  :::

  :::mcp-client{label="Codex" icon="i-simple-icons-openai" method="Terminal"}
    1. Add the server from your terminal:

       ```bash [Terminal]
       codex mcp add vitehub --url https://vitehub.dev/mcp
       ```

    2. The command writes this entry to `~/.codex/config.toml`. You can also add it yourself:

       ```toml [~/.codex/config.toml]
       [mcp_servers.vitehub]
       url = "https://vitehub.dev/mcp"
       ```

    3. Start a new Codex session.
  :::

  :::mcp-client{label="Cursor" icon="i-simple-icons-cursor" method="One-click install or mcp.json" install="cursor"}
    1. Select **Add to Cursor**, or add the server to `.cursor/mcp.json`:

       ```json [.cursor/mcp.json]
       {
         "mcpServers": {
           "vitehub": {
             "url": "https://vitehub.dev/mcp"
           }
         }
       }
       ```

    2. Use `~/.cursor/mcp.json` instead to add it for all your projects.
  :::

  :::mcp-client{label="VS Code" icon="i-simple-icons-visualstudiocode" method="One-click install or mcp.json" install="vscode"}
    1. Select **Add to VS Code**, or add the server to `.vscode/mcp.json`:

       ```json [.vscode/mcp.json]
       {
         "servers": {
           "vitehub": {
             "type": "http",
             "url": "https://vitehub.dev/mcp"
           }
         }
       }
       ```

    2. To add it to your user profile instead of the workspace, run:

       ```bash [Terminal]
       code --add-mcp '{"name":"vitehub","type":"http","url":"https://vitehub.dev/mcp"}'
       ```

    3. Open Copilot Chat in agent mode. GitHub Copilot uses the server there.
  :::

  :::mcp-client{label="Claude" icon="i-simple-icons-anthropic" method="Custom connector"}
    1. In Claude, open **Customize › Connectors**, then **Add connector › Add custom connector**.
    2. Name it **ViteHub**, paste `https://vitehub.dev/mcp`, and select **Add**.
    3. Start a new chat and ask Claude to list the ViteHub tools.
  :::

  :::mcp-client{label="Windsurf" icon="i-simple-icons-windsurf" method="mcp_config.json" note="Windsurf is now Devin Desktop. Older Windsurf installs use ~/.codeium/windsurf/mcp_config.json."}
    1. Open the raw MCP configuration from the Cascade MCP settings, and add the server:

       ```json [mcp_config.json]
       {
         "mcpServers": {
           "vitehub": {
             "serverUrl": "https://vitehub.dev/mcp"
           }
         }
       }
       ```

    2. Devin Desktop keeps the file at `~/.config/devin/mcp_config.json` on macOS and Linux, and at `%APPDATA%\devin\mcp_config.json` on Windows.
  :::

  :::mcp-client{label="Other" icon="i-lucide-plug" method="Any remote MCP client"}
    1. In your client's settings, add a remote MCP server named `vitehub`.
    2. Choose **Streamable HTTP** and paste `https://vitehub.dev/mcp`. The docs address needs no sign-in.
  :::
::

## Docs or your apps

The commands above use the docs address. To let the agent work on your apps too, use the account address in the same place:

| Address | Sign-in | Tools |
| --- | --- | --- |
| `https://vitehub.dev/mcp` | None | `list-pages` and `get-page`, for the docs. |
| `https://console.vitehub.dev/mcp/account` | Your Console account | The docs tools, and [project tools](#project-tools) for the apps your team linked. |

The account address answers `401` with OAuth metadata, so your client opens the Console in your browser once. Sign in with GitHub or a passkey and allow the client. `https://console.vitehub.dev/mcp` serves the same docs tools as the docs address, without sign-in.

### Connect without a browser

A scheduled job or a CI run cannot open a sign-in page. Give it a Console API key as the bearer token instead:

1. Make a key for only the app that the agent works on: `vitehub keys create nightly-agent --project-ids <id>`. Without `--project-ids`, the key reaches every app of the team.
2. Put the key in the environment of the agent, such as `VITEHUB_CONSOLE_TOKEN`. Do not write it in a file that you commit.
3. Send it in the `Authorization` header. In Claude Code, set the server in `.mcp.json`:

   ```json [.mcp.json]
   {
     "mcpServers": {
       "vitehub": {
         "type": "http",
         "url": "https://console.vitehub.dev/mcp/account",
         "headers": { "Authorization": "Bearer ${VITEHUB_CONSOLE_TOKEN}" }
       }
     }
   }
   ```

The agent acts as the person who made the key, on the team and the apps of the key. It gets no more than the same key gets [from the CLI](/docs/console/account/keys). An unknown, revoked, or expired key answers `401`.

::note
Your app serves no MCP server for the Console. To give your own users one, see [MCP server](/docs/mcp).
::

## Check the connection

Ask the agent to list and read a docs page, or query the tool list directly:

```bash [Terminal]
curl -s https://vitehub.dev/mcp \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

The response lists `get-page` and `list-pages`. The docs tools never connect to your app.

## Project tools

With the account address, the agent works on the apps of one team, with your role in it. Every tool below, except `list_teams`, takes an optional `team`: the id or slug of a team from `list_teams`. You must be a member of that team. Without `team`, the tool acts on the team that you opened last in the Console. A team that you are not in gets the same answer as a team that does not exist.

| Tool | Does |
| --- | --- |
| `list_teams` | Lists the teams that you are a member of, each with its id, name, slug, logo, and your roles. `default` is `true` for the team that you opened last. |
| `whoami` | Shows who the agent acts as, the team and roles that it acts on, and in `projectIds` the apps that it reaches, or `null` for every app. |
| `list_apps` | Lists the apps that your team linked and that you may reach. |
| `link_app` | Links an app by its URL, and returns the `VITEHUB_CONSOLE_KEY_<NAME>` line to set on it. With `kind: "site"`, it registers a site for [Hosted Comments](/docs/comments/configure#add-hosted-comments) and returns the script tag to add to its pages. Only owners and admins of the team can link. |
| `check_app` | Answers `linked: true` when the app takes its link's signed calls. |
| `archive_app` | Moves an app to [Trash](/docs/console/account/trash). The app keeps its key and its hosted comments. Only owners and admins of the team can archive. |
| `list_trash` | Lists the apps and teams in Trash, each with its kind, its id, who moved it to Trash, and when. |
| `restore_from_trash` | Takes an app or a team out of Trash. No tool deletes an item forever: a signed-in person does that on the **Trash** page of the Console. |
| `list_operations` | Lists the [operations](/docs/console/operations) of an app that you may call, each with its kind, description, and input JSON Schema. |
| `read_operation` | Runs a read or dry run, such as `kv.list` or `content.publish` with `dryRun: true`. The app refuses a call that changes data. |
| `run_operation` | Runs `comments.reply`, `comments.resolve`, or `content.save` without confirmation. |
| `run_destructive_operation` | Runs changes that require confirmation, including operations of kind `write` such as `kv.set`, `blob.put` and `media.upload`. `media.upload` stores up to 20 files in one call, so one confirmation covers a batch; see [Upload media from an agent](/docs/content/console#upload-media-from-an-agent). Requires `confirm: true`. |

To check a Content draft without a browser, call `read_operation` with `content.render` and `{ "path": "/blog/hello" }`. It returns the HTML of that page rendered from the draft, and `{ "path": "/blog/hello", "ref": "published" }` returns the live page. `content.share` gives a link for a person, and only a signed-in browser can open it. See [Draft and Published on the page](/docs/content/preview#draft-and-published-on-the-page).

To link an app, have the agent call `link_app` with its URL, set the returned line in the app's environment with `console: true`, and deploy. `check_app` then answers `linked: true`. A [supported production deploy with `vitehub deploy`](/docs/cli/project#link-the-app-in-the-console) can link the app and set the key for you. Before skipping manual setup, check that `console: true` is set, `--no-console` is not set, and `vitehub whoami` shows an owner or admin login for the same Console and team as MCP `whoami`. Check that deploy reports the expected app link and `linked: true`.

The CLI covers these tasks, but a Console login and a direct app signing key give different access:

| Tool | CLI |
| --- | --- |
| `whoami` | `vitehub whoami` shows the team that the call acts on, by default the team of the CLI key, not the last team you opened in the Console. |
| `list_teams` | `vitehub teams list` lists your teams and marks the default team of the CLI key. It does not need a team selection. Put `--team <id\|slug>` before a command that selects one team, as with the `team` input of the other tools. The key of `vitehub login` is account-wide, and a key made in the Console acts only on its own team. |
| `list_apps` | `vitehub apps list` |
| `link_app` | `vitehub apps link <url>` |
| `check_app` | `vitehub apps check <id>` |
| `archive_app` | `vitehub apps archive <id>` |
| `list_trash`, `restore_from_trash` | [`vitehub trash`](/docs/console/account/trash) |
| `list_api_keys`, `create_api_key`, `revoke_api_key` | [`vitehub keys`](/docs/console/account/keys) |
| `list_mcp_connections`, `revoke_mcp_connection` | [`vitehub mcp-connections`](/docs/console/account/keys) |
| `update_account` | [`vitehub account update <name>`](/docs/console/account/account) |
| `list_operations` | `vitehub project get --url <app>` reports the operation names allowed for the CLI caller, not the MCP caller's list or schemas. Namespace `--help` shows commands from local config, not remote operations. |
| `read_operation`, `run_operation`, `run_destructive_operation` | `vitehub <namespace> <operation> --url <app>` runs an operation that has a CLI command. For a destructive change, the CLI prompts interactively or accepts `--yes` in a script. It ignores `--yes` from a coding agent. |

The `--url` commands above call the app directly. Give the CLI [its own app signing key](/docs/console/signed-requests#make-a-key-for-the-cli). `vitehub login` alone does not sign direct app requests.

### One list of account operations

`whoami`, `list_teams`, `list_apps`, `link_app`, `check_app`, and `archive_app` come from one list of Console account operations, such as `apps.list`. Their CLI commands come from the same list, so the two cannot drift. The Console runs each operation at `POST /api/operations/<name>` for a Console session or a CLI key. Send the input with `Content-Type: application/json`. Session requests must come from the Console's own origin. To select a team, use the operation's `team` input, not the `x-vitehub-team` header. A success answers `{ "ok": true, "output": ... }`. A refusal or an error answers `{ "ok": false, "failure": { "code", "why", "fix" } }` with an HTTP error status. These codes come from the route itself, before an operation runs:

| Code | When |
| --- | --- |
| `WHOCALLS_UNKNOWN_OPERATION` | The Console has no operation with that name. |
| `WHOCALLS_UNSUPPORTED_MEDIA_TYPE` | The request has no `Content-Type: application/json`. |
| `WHOCALLS_INVALID_JSON` | The body is not valid JSON. |
| `WHOCALLS_INVALID_INPUT` | The input does not match the schema. The message names the fields. |
| `CONSOLE_OPERATION_ORIGIN_FORBIDDEN` | A session request came from another origin. |

Each account tool takes its name, title, description, input schema, and hints from its operation. A `write` operation that can overwrite data has `destructiveHint: true`. A `write` operation that only adds data, such as `link_app`, sets `additive: true` and has `destructiveHint: false`.

Every surface refuses a destructive operation until its confirm key is `true`. The CLI sets it only when you confirm at the prompt or a script passes `--yes`. It has no flag for the key and refuses the key in `--input`. `apps.archive` and `teams.archive` are of kind `write` and need no confirmation, because [Trash](/docs/console/account/trash) keeps the app or the team. `trash.purge` deletes forever, so it has no MCP tool and no CLI command, and the Console refuses it for an API key.

The other tools are not in the list. `list_operations`, `read_operation`, `run_operation`, and `run_destructive_operation` send a call to an app operation by its name, with any input. The docs tools read vitehub.dev.

To add an account operation to the ViteHub repository:

1. Add an entry with `defineConsoleOperation()` in `packages/internal/src/console-operations/<group>.ts`. Give its name (`<group>.<verb>`), kind, input schema, description, MCP tool (`mcp: { tool, title }`, with a snake case name), and CLI command (`cli: { command }`, a list of words). Use `exclude.mcp` or `exclude.cli` with the reason to leave one out. Set `additive: true` on a `write` that only adds data. Set `oauthScope` when an agent needs a scope to call it.
2. Add its handler in `packages/console/server/console-operations/<group>.ts`. The Console typecheck fails until each entry has a handler.
3. Add `packages/console/server/mcp/tools/<tool>.ts` with one line: `export default consoleMcpTool(<entry>)`.
4. Map its Console UI action to the operation in `packages/console/test/console-ui-actions/<group>.ts`.
5. Print its answer, when the JSON value is not enough, in `packages/cli/src/setup/console-presenters/<group>.ts`, and answer it in `packages/cli/test/fake-console/<group>.ts`.
6. Describe it on the page of its group, listed below.

Each group has its own file in each folder, so a change to one group touches only its files. The group files list their operation names, `<name>.<verb>`:

| Group file | Operation names and CLI namespaces | Page |
| --- | --- | --- |
| `account.ts` | `account` (`whoami`, `account`) | [Account operations](/docs/console/account/account) |
| `teams.ts` | `teams` | [Team operations](/docs/console/account/teams) |
| `members.ts` | `members`, `invitations` | [Member and invitation operations](/docs/console/account/members) |
| `apps.ts` | `apps` | [App operations](/docs/console/account/apps) |
| `trash.ts` | `trash` | [Trash operations](/docs/console/account/trash) |
| `keys.ts` | `keys`, `mcp-connections` | [API key and MCP connection operations](/docs/console/account/keys) |
| `app-env.ts` | `app-env` | [App env operations](/docs/console/account/app-env) |
| `access.ts` | `access` | [Site access and comments access operations](/docs/console/account/access) |

`vitehub env` diffs, pushes, and pulls the env of a project, so the Console's app env operations use the namespace `app-env`. The CLI builds a command for each namespace of the list, and `setupCommandNames` in `packages/internal/src/operation-definition.ts` already reserves each name above.

The CLI builds the command from the entry. `packages/console/test/console-interfaces.test.ts` reads the MCP tool list, the CLI help, the HTTP routes, and the calls of the Console page. It fails when an entry is missing from one of them without a reason, or when a tool or command reaches no operation.

### Console actions and operations without a tool or command

Each Console action in `packages/console/test/console-ui-actions/` maps to an account operation or has a UI-only reason. An account operation has both an MCP tool and a CLI command unless it has an exception. `packages/console/test/console-interfaces.test.ts` checks the lists against the table below. It does not discover actions from Console components. The first rows are UI-only actions. The last rows are operations without an MCP tool.

| Console action or operation | Why |
| --- | --- |
| `account-page-open` | It runs in the browser only and changes no Console data. |
| `github-link` | It needs the OAuth redirect of GitHub in the browser. |
| `passkey-add` | It needs a WebAuthn ceremony in the browser to register a passkey. |
| `passkey-remove` | Removing a sign-in method needs the signed-in browser session, so an API key cannot lock the person out. |
| `app-copy-link` | It runs in the browser only and changes no Console data. |
| `app-favorite` | The favorite is kept in the browser. |
| `app-open` | It runs in the browser only and changes no Console data. |
| `app-switch` | It runs in the browser only and changes no Console data. |
| `app-visit` | It runs in the browser only and changes no Console data. |
| `team-switch` | Each MCP tool accepts a team argument and defaults to the team last opened in the Console; each CLI command accepts `--team` and defaults to the key's team, so neither surface needs a switch. |
| `invitation-copy-link` | It runs in the browser only and changes no Console data. |
| `env-value-copy` | It runs in the browser only and changes no Console data. |
| `comments-open-page` | It runs in the browser only and changes no Console data. |
| `site-copy-invite` | It runs in the browser only and changes no Console data. |
| `site-open` | It runs in the browser only and changes no Console data. |
| `site-open-as-app` | It runs in the browser only and changes no Console data. |
| `site-token-visit` | It runs in the browser only and changes no Console data. |
| `mcp-client-call` | The Console server runs the MCP client for the signed-in Console session at `/api/mcp-client/<operation>`, not as an account operation. |
| `mcp-client-connect` | The Console server runs the MCP client for the signed-in Console session at `/api/mcp-client/<operation>`, not as an account operation. |
| `mcp-client-disconnect` | The Console server runs the MCP client for the signed-in Console session at `/api/mcp-client/<operation>`, not as an account operation. |
| `mcp-client-items` | The Console server runs the MCP client for the signed-in Console session at `/api/mcp-client/<operation>`, not as an account operation. |
| `mcp-client-prompt` | The Console server runs the MCP client for the signed-in Console session at `/api/mcp-client/<operation>`, not as an account operation. |
| `mcp-client-read` | The Console server runs the MCP client for the signed-in Console session at `/api/mcp-client/<operation>`, not as an account operation. |
| `mcp-client-reconnect` | The Console server runs the MCP client for the signed-in Console session at `/api/mcp-client/<operation>`, not as an account operation. |
| `sign-in-not-now` | It is a sign-in step of the browser. The CLI signs in with `vitehub login`, and the MCP with OAuth. |
| `sign-out` | It is a sign-in step of the browser. The CLI signs in with `vitehub login`, and the MCP with OAuth. |
| `signin-github` | It is a sign-in step of the browser. The CLI signs in with `vitehub login`, and the MCP with OAuth. |
| `signin-passkey` | It is a sign-in step of the browser. The CLI signs in with `vitehub login`, and the MCP with OAuth. |
| `signup-passkey` | It is a sign-in step of the browser. The CLI signs in with `vitehub login`, and the MCP with OAuth. |
| `theme-select` | It runs in the browser only and changes no Console data. |
| `trash.purge` | MCP and CLI: Deleting forever cannot be undone, so only a person who is signed in to the Console does it, on the Trash page. An API key that calls the operation gets CONSOLE_TRASH_PURGE_FORBIDDEN. |
| `app-env.reveal` | MCP: A secret value that an MCP tool returns stays in the model's context and its logs. Reveal values in the Console, or with `vitehub app-env reveal` in a terminal. |
| `access.site-phone-link` | MCP: The link signs in as you. Keep it out of the model's context and logs. Create it in the Console or with `vitehub access site-phone-link`. |

### Where the MCP and the CLI differ

The MCP and the CLI share an operation catalog, but listing an operation is not the same as being able to run it. For example, `vitehub project get` can list `site.access` even though it has no CLI command. The MCP can run it when the app has Site access and the caller has permission.

**App roles.** To replace a user's role in an app, run `auth.set-role` with `run_destructive_operation`, `confirm: true`, and an input such as `{ "userId": "usr_123", "role": "admin" }`. Use the user ID from the app's [Auth section](/docs/auth/console#app-roles) and a role that the app defines. Console team roles stay unchanged.

**Operations that the MCP hides.** An operation with `exclude.mcp` is not in `list_operations`, and the app refuses it when the MCP calls it. The Console page can still run it, and `vitehub project get` can still list it. These built-in operations set `exclude.mcp`. Each one exists only when the app uses its primitive:

| Section | Operations |
| --- | --- |
| Auth | `auth.activity`, `auth.agents`, `auth.ban`, `auth.describe`, `auth.edit-field`, `auth.impersonate`, `auth.organization`, `auth.organizations`, `auth.overview`, `auth.remove`, `auth.revoke-consent`, `auth.revoke-session`, `auth.revoke-sessions`, `auth.sessions`, `auth.stop-impersonating`, `auth.unban`, `auth.user`, `auth.users` |
| Agents | `channels.replay` |
| Comments | `comments.upload`, `comments.attachment` |
| Content | `documents.action`, `documents.preview` |
| Blob | `media.action`, `media.crop` |

**Confirmation.** The CLI prompts for `destructive` operations (or takes `--yes` in a script, never from a coding agent) and runs `write` operations such as `kv.set` without a prompt. For MCP changes, use `run_destructive_operation` with `confirm: true` (including `write` operations); the tool rejects a missing or false `confirm` before contacting the app. The exceptions are `comments.reply`, `comments.resolve`, and `content.save`, which use `run_operation` without confirmation (`content.save` writes only the draft and needs `ifDigest` on MCP; visitors keep the published version until `content.publish`). The Console sends each call as a [signed request](/docs/console/signed-requests) with `via: "console"` and your Console user, so `console.authorize` decides what the agent may do; the agent's sign-in and link key never reach your app or the agent. The agent must ask before passing `confirm: true`: it is the caller's assertion, not proof of consent, and the app refuses other changes from signed MCP callers without signed confirmation.

For open comment threads, read them with `comments.threads` and resolve handled threads in one `run_operation` call to `comments.resolve` (`{ threads: [{ threadId, reply }] }`); see [Resolve what you handled](/docs/comments/operations/server-api#resolve-what-you-handled).

### Agents in the browser

A browser with [WebMCP](https://developer.chrome.com/docs/ai/webmcp), such as Chrome with `chrome://flags/#enable-webmcp-testing` on, lets its Agent call tools that a page registers. The Console page registers each read operation of the open app as one tool with the same name, such as `kv.list` or `logs.list`. The operations your app adds with `defineOperation()` are there too.

There is nothing to set up. The tools run as the person who is signed in to the page, with the same access, and they change when you open another app. Write and destructive operations, and operations with `exclude.mcp`, are not registered. In a browser without WebMCP, the page loads no code for it.

### Scopes of the account MCP

The account address asks for OAuth scopes only for tools that change teams or keys. Reads, apps, env, and site access need none:

| Scope | Tools that need it |
| --- | --- |
| `teams:write` | Creating, updating, archiving, or leaving a team, managing members and invitations, moving an app to another team, and restoring a team from Trash |
| `keys:write` | Creating and revoking an API key, and revoking an MCP connection |

The consent screen lists the requested scopes, and the MCP client hides tools whose scope is missing from an older grant. `whoami` returns `scopes.granted` and `scopes.missing` (with the tools each unlocks); reconnect the client and approve the scopes to add them. An API key has no scopes: the limits of the key apply, and `whoami` returns `key` instead of `scopes`.

### A Console older than the CLI

For a self-hosted Console, follow the [server-first upgrade order](/docs/console/self-host#upgrade) before upgrading `@vite-hub/cli`. Without `POST /api/operations/<name>`, the CLI stops with [`CLI_CONSOLE_OUTDATED`](/docs/cli/project#cli_console_outdated) and does not retry legacy routes.
