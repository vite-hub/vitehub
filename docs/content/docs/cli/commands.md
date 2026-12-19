---
title: CLI command index
description: Complete index of every vitehub CLI namespace, project command, and package-owned subcommand.
navigation.title: Command index
navigation.order: 1.5
navigation.group: Learn
icon: i-lucide-list
---

Each `vitehub` run loads your Vite config and collects the commands and Provision Steps of each active ViteHub plugin once.

The CLI loads your Vite config with Console routes, but without the development invocation route. During `vite dev`, the development invocation endpoint stays inside the reserved `/_vitehub/agent` namespace. An app fallback route may contain it, but exact, parameterized, and wildcard routes still conflict. Your own routes keep strict conflict checks. The first SSR import can load the generated Agent registry before server internals finish starting. Registry refreshes still reset found public URL names.

## Install and open help

The `vite-hub` package includes the CLI. Active Vite plugins add project commands. Outside a project, `vitehub agent --help` and `vitehub connections --help` list the commands that can run without a project config.

```bash [Terminal]
pnpm add vite-hub
pnpm vitehub --help
```

`@vite-hub/cli` is the command runner that the `vitehub` binary uses. It has no binary of its own.

`--help` lists the namespaces (command groups) that you have:

- `agent` when Agent is on, and `channels` when Agent or Channels is on. With the Console on, `agent` also has `list` and `invoke`.
- `analytics`, `blob`, `daemon`, `database`, `env`, `kv`, `rate-limit`, `schedule`, `workflow`, and `workspace`, each when its feature is on in `vitehub()`. With Daemon on, `prepare` writes the host files of the Vercel Daemons.
- `content` when the app defines `server/content.ts`.
- `console` when `console` is enabled.
- `types`, `task`, `choices`, and `sandbox` from the framework. `choices` and `sandbox` skip loading the project config, and `sandbox` also runs in a deployed container without Vite.
- `inspect` and `provision`, which are built into the CLI. Any plugin command named `inspect` is ignored.

`vitehub database --help` and `vitehub database <feature> --help` print help text without loading the project config, so they answer at once, even in a Nuxt app.

```txt [Output]
Usage: vitehub <namespace> <feature> [args...]
       vitehub <command> [args...]
Put --team <id|slug> before the command to select a Console team.
Run `vitehub <command> --help` for the details of a command.

Project:
  catalog     List every ViteHub feature and how each host supports it.
  status      Show the host, the features, and the live deployment of this project.
  drain       Drain a running Node server before it stops, for systemd ExecStop.

Available namespaces:
  workspace   Workspace development workflows and retained history.
  pull        Merge the remote changes of a Workspace ref into a local folder.
  push        Pull, then commit the local changes of a checkout folder to its ref.
  resolve     Keep the local version of binary files that both sides changed.
  hooks       Git hooks that check checkout folders before a commit and push them with the default branch.
  agent       Agent development workflows.
  analytics   Count the recorded events and read a funnel.
  blob        Read and write blobs of the Blob stores of the app, on the dev server or on a deployed app.
  channels    External Channel registration workflows.
  content     Inspect, edit, delete, restore, publish, and schedule Content documents in the running dev server or a deployed app.
  cms         Inspect the CMS roles and their permissions.
  database    Database development workflows.
  kv          Read and write keys of the KV stores of the app, on the dev server or on a deployed app.
  cache       List, read, and invalidate the entries of Nitro's cache, on the dev server or on a deployed app.
  queue       List Queue Definitions and send a job to one.
  rate-limit  Read and reset Rate Limit counters of the app, on the dev server or on a deployed app.
  env         Server Env inspection workflows.
  secret      Generate and derive application secrets.
  email       Inspect and preview development Email messages.
  daemon      List Daemons, read one with its state, and restart it, on the dev server or on a deployed app.
  prepare     Write the host files that a deploy reads before it builds the app.
  schedule    Run Static Schedule Definitions, start Schedules from the CLI, and inspect their recorded runs.
  workflow    Start and inspect Workflow runs in development.
  task        List and run Nitro tasks, such as server/tasks/seed.ts, in the running app.
  durability  Show where each primitive of this Node server keeps its state: shared, on this host, or in this process.
  types       Generate ViteHub TypeScript declarations.
  bundle      Inspect the size of the last production build.
  i18n        Show translation coverage, and move translations to and from PO files.
  choices     List the Choices of the app and run one with a text.
  sandbox     Serve and check an SSH Sandbox runner, and print the status of a Sandbox.
  inspect     Inspect what ViteHub resolves for this app.
  provision   Idempotently create missing provider resources.
  seed        Write the seed files of Database, KV, and Blob.

Console account:
  login       Sign in to a ViteHub Console and save an API key for this machine.
  whoami      Show the person, the key, and the team that Console calls act as.
  apps        Manage the apps of your team in the ViteHub Console.
```

Root help shows the first sentence of each description. `vitehub <command> --help` shows all of it. The commands of a ViteHub Console account come last. A mistyped command or feature names the closest one, such as `deploy` for `vitehub deplyo`.

## Commands

| Command | Status | Owner | Use it for |
| --- | --- | --- | --- |
| `vitehub init` | Available | ViteHub CLI | Create a Vite or Nuxt app, or adopt an existing app, with a host and features. Does not load the project config. |
| `vitehub add` | Available | ViteHub CLI | Turn on features: edit the `vitehub()` options, install the owner packages, and create a starter Definition. Does not load the project config. |
| `vitehub remove` | Available | ViteHub CLI | Turn off features: edit the `vitehub()` options, delete unchanged starter Definitions, and uninstall packages that nothing else uses. Does not load the project config. |
| `vitehub update` | Available | ViteHub CLI | Move `vite-hub` and every `@vite-hub/*` package in the workspace to the latest npm release, or to one pkg.pr.new build with `--preview <commit>`, then install. Edits dependencies, overrides, catalogs, and the pnpm `minimumReleaseAgeExclude` list. Does not load the project config. |
| `vitehub catalog` | Available | ViteHub CLI | List every feature and how each host supports it. Does not load the project config. |
| `vitehub status` | Available | ViteHub CLI | Show the host, the enabled features, what each one still needs, and the checkout folders of `vitehub.lock`. Does not load the project config. |
| `vitehub link` | Available | ViteHub CLI | Link the project to a project on a host in `.vitehub/link.json`. Each host is one target, and linking another host keeps the others. Does not load the project config. |
| `vitehub unlink` | Available | ViteHub CLI | Remove `.vitehub/link.json`, or only one host target with `--host`. Does not load the project config. |
| `vitehub deploy` | Available | ViteHub CLI | Create the missing host resources, build the app for the default host target, or the one of `--host`, and run the host deploy that the build wrote, with your local login. Pushes the checkout folders of `vitehub.lock`. Loads the project config only after the deploy question, to read the Provision Steps. |
| `vitehub deployments` | Available | ViteHub CLI | List the deployments of the linked project from the host, and mark the one that receives production traffic. `--host` picks a target. Does not load the project config. |
| `vitehub plugin` | Available | ViteHub CLI | `vitehub plugin emit --from <url> --out <dir>` writes the Agent Plugins package that an app serves with `servePlugin()` to a directory. `vitehub plugin validate <source>` checks a package directory, a `.tar.gz` file, or a URL against Agent Plugins 1.0.0 and 1.1.0. Both exit with `1` when the package is not valid. Does not load the project config. See [Publish an Agent Plugin](/docs/agents/publish-a-plugin#emit-and-validate-with-the-cli). |
| `vitehub drain` | Available | ViteHub CLI | Drain a running Node server before it stops, for systemd `ExecStop`. Does not load the project config. |
| `vitehub login` | Available | ViteHub CLI | Sign in to a ViteHub Console with the device flow and save an API key for this machine. The key acts on every team that you are in. `--console` names a self-hosted Console. Put `--team <id|slug>` before a command to pick the team of a Console call. Does not load the project config. |
| `vitehub logout` | Available | ViteHub CLI | Revoke the saved API key on the Console and remove it from this machine. Does not load the project config. |
| `vitehub whoami` | Available | ViteHub CLI | Show the person, the projects, and the team that the call acts on for the Console API key, and whether the key is account-wide. Does not load the project config. |
| `vitehub account` | Available | ViteHub CLI | [Rename your account](/docs/console/account/account) in the Console. Does not load the project config. |
| `vitehub keys` | Available | ViteHub CLI | [List, create, and revoke API keys](/docs/console/account/keys) in the Console. Does not load the project config. |
| `vitehub mcp-connections` | Available | ViteHub CLI | [List and revoke the MCP connections](/docs/console/account/keys) of your account in the Console. Does not load the project config. |
| `vitehub teams` | Available | ViteHub CLI | [List your teams](/docs/cli/project#list-your-teams) in the Console and mark the default team of the API key. Does not load the project config. |
| `vitehub members` | Available | ViteHub CLI | [List the members of a team, change their roles, and remove them](/docs/console/account/members) in the Console. Does not load the project config. |
| `vitehub invitations` | Available | ViteHub CLI | [Invite people to a team by email or GitHub login, and resend, cancel, list, and accept invitations](/docs/console/account/members) in the Console. Does not load the project config. |
| `vitehub apps` | Available | ViteHub CLI | [List, link, check, and archive apps](/docs/cli/project#link-an-app-to-a-console) in the Console. Does not load the project config. |
| `vitehub trash` | Available | ViteHub CLI | [List the apps and teams in Trash, and restore them](/docs/console/account/trash) in the Console. The CLI cannot delete them forever. Does not load the project config. |
| `vitehub app-env` | Available | ViteHub CLI | [List, set, reveal, and delete the env values of an app](/docs/console/account/app-env) in the Console. Does not load the project config. |
| `vitehub access` | Available | ViteHub CLI | [Invite guests to a site or its comments, and revoke their invitations and sessions](/docs/console/account/access) in the Console. Does not load the project config. |
| `vitehub agent eval` | Opt-in tooling | Agent Package | Run discovered Agent Evals through ViteHub defaults. |
| `vitehub agent get` | Available | Agent Package | Inspect one Agent by name through the running dev server, or a deployed app with `--url`. |
| `vitehub agent dev` | Available | Agent Package | Talk to a discovered Agent through a running Vite Development Server. |
| `vitehub agent emulator` | Available | Agent Package | Show the URL, rules, and recent calls of the AI emulator that answers Agent models under `VITEHUB_MODELS=emulate`. |
| `vitehub agent invocations` | Available | Agent Package | List, inspect, follow, export, or cancel records in the application's Agent Invocation journal, locally or on a deployed Console, or wait until no Invocation is active. |

| `vitehub analytics query` | Available | Analytics Package | Count events, visitors, sessions, or users: one number, a time series with `--every`, or a ranking with `--by`. `vitehub analytics` runs it too. |
| `vitehub analytics funnel` | Available | Analytics Package | Count the visitors who reached each event in order, on the same day. |
| `vitehub blob list` | Available | Blob Package | List blobs of a Blob store, one page at a time. |
| `vitehub blob head` | Available | Blob Package | Show the metadata of one blob. |
| `vitehub blob get` | Available | Blob Package | Download one blob (up to 8 MiB) to a file or to stdout, byte for byte. |
| `vitehub blob put` | Available | Blob Package | Upload one file as a blob and print what changed. |
| `vitehub blob delete` | Available | Blob Package | Delete one blob and print what changed. |
| `vitehub blob media` | Available | Blob Package | Show the media record of one blob: dimensions, hash, alt text, focal point, and crops. |
| `vitehub blob variants` | Available | Blob Package | List the cached image variants of one blob. |
| `vitehub agent conversations` | Available | Agent Package | `export` one conversation as Markdown or JSON, to stdout or to a directory with its attachments. |
| `vitehub channels cursors` | Available | Channels Package | Show the driver, the `firehose` and `pull` support, and the kept firehose and pull cursors of each Channel, or of the Channel `name`. It needs no Agent. |
| `vitehub channels history` | Available | Agent Package | Download one deployed conversation and its attachments with the webhook secret. It writes the same archive as `agent conversations export --format json --output`. |
| `vitehub channels sync` | Available | Agent Package | Inspect or apply provider-owned webhook registrations for a deployed stage. |
| `vitehub channels replay` | Available | Agent Package | Replay stored Channel history through an Agent on the dev server of this project, or on the app of `--url`. |
| `vitehub content collections` | Available | Content Package | List collections and singletons with their fields and document counts. |
| `vitehub content schema` | Available | Content Package | Show the fields and metadata of one collection. Use `--json` to include its JSON Schema. |
| `vitehub content list` | Available | Content Package | List the documents of one collection with their state, title, and field issues. |
| `vitehub content get` | Available | Content Package | Print the stored file of one document and its field issues. |
| `vitehub content tenants` | Available | Content Package | List the tenants that have content and that you may read the drafts of. |
| `vitehub content status` | Available | Content Package | Show whether each document is draft, published, changed, or deleted, with field issues and schedules. |
| `vitehub content diff` | Available | Content Package | Print a unified diff of one document from published to draft. |
| `vitehub content share` | Available | Content Package | Print the page link that opens the draft of one document. |
| `vitehub content revisions` | Available | Content Package | List the revisions of one document, newest first. |
| `vitehub content edit` | Available | Content Package | Edit one draft in `$EDITOR` or save it from a file. Honours edit leases unless `--override-lease`. |
| `vitehub content delete` | Available | Content Package | Delete one draft after confirmation, pinned to its digest. The next publish deletes it from the site. |
| `vitehub content rename` | Available | Content Package | Move one document and its translations to a new id on the draft, pinned to the draft digest that it read. The site keeps the old URL until the next publish. |
| `vitehub content restore` | Available | Content Package | Save the version of a document from `--revision` as its draft, pinned to the draft digest that it read. Publishes nothing. |
| `vitehub content trash` | Available | Content Package | List the documents deleted from the draft and not restored. |
| `vitehub content purge` | Available | Content Package | Drop the trash record of one document, or of every document deleted longer ago than `--older-than`. |
| `vitehub content revert` | Available | Content Package | In a tenant, drop the tenant's change to a base document from the draft, pinned to the draft digest that it read. |
| `vitehub content rebase` | Available | Content Package | In a tenant, merge the base changes into the tenant's change to a base document. Prints the clashes and saves nothing when both changed the same part. |
| `vitehub content publish` | Available | Content Package | Publish the listed draft documents in one revision after confirmation, pinned to their digests. |
| `vitehub content export` | Available | Content Package | Save published documents and the Blob files selected with `--media` to an archive. |
| `vitehub content load` | Available | Content Package | Check a [Content archive](/docs/content/cli#move-published-content) against the destination. Add `--yes` to copy missing files and publish documents. |
| `vitehub content previews` | Available | Content Package | Print pull request preview links as a Markdown comment, or create or update the comment with `comment --pr <n> --post`. See [Pull request previews](/docs/content/cli#pull-request-previews). |
| `vitehub content schedule` | Available | Content Package | Publish the listed draft documents at a later time, pinned to their digests. |
| `vitehub content scheduled` | Available | Content Package | List pending, overdue, and failed schedules. |
| `vitehub content unschedule` | Available | Content Package | Cancel a pending schedule, or dismiss a failed one. |
| `vitehub content sitemap` | Available | Content Package | Print the sitemap URLs of published documents. |
| `vitehub content head` | Available | Content Package | Show the commit that each `github()` Source serves, the rejected commit, the last webhook delivery, and what holds the head back. |
| `vitehub content advance` | Available | Content Package | Move the head of a `github()` Source to the latest commit of its branch when every document parses and `content check` finds no error. Exits 1 when the head is held back. |
| `vitehub content pin` | Available | Content Package | Serve one commit of a `github()` Source until `unpin`, for example to roll back. |
| `vitehub content unpin` | Available | Content Package | Remove the pin of a `github()` Source and move to the latest valid commit. |
| `vitehub content check` | Available | Content Package | Check frontmatter, links, titles, and descriptions of Content documents, and each collection document against its fields. With `--dir`, check a folder without an app. Exits 1 on errors. |
| `vitehub content infer` | Available | Content Package | Read the frontmatter of existing files and print the `documents()` call that describes them. Writes no file and needs no running app. |
| `vitehub content import` | Available | Content Package | Save each Markdown, JSON, or YAML file of a folder as a draft of one collection. Skips files that the draft already holds. Exits 1 when a write fails. |
| `vitehub daemon list` | Available | Daemon Package | List the Daemons with their status, holder, last heartbeat, restarts, and last error. |
| `vitehub daemon get` | Available | Daemon Package | Show one Daemon with its stored state, and the role of the server that answered. |
| `vitehub daemon restart` | Available | Daemon Package | Stop a Daemon and start it again. When another server holds it, the holder restarts it at its next heartbeat. |
| `vitehub cms roles` | Available | CMS Package | List each CMS role with the Content and Comments actions it allows. See [Roles and access](/docs/cms/access). |
| `vitehub connections` | Available | Connections Package | Connect OAuth accounts, set API keys, list Connections, read activity, and approve or deny writes. |
| `vitehub env list` | Available | Env Package | List declared Server Env variables and their status without values. With `--url <app>`, ask a running app, such as a deployment. |
| `vitehub env check` | Available | Env Package | Fail CI or a deploy step when Server Env would not load for a stage. |
| `vitehub env example` | Available | Env Package | Write a value-free `.env.example` from the Server Env declarations, or check it for missing entries. |
| `vitehub env diff` | Available | ViteHub CLI | Compare the env names of the last build with the variables of the linked host. Exits with `1` when a required name is missing. Does not load the project config. |
| `vitehub env push` | Available | ViteHub CLI | Set the host variables of the build's env names from the shell and `.env.<stage>`, with the host CLI. Does not load the project config. |
| `vitehub env pull` | Available | ViteHub CLI | With `--from console`, write the env values of a stage from a self-hosted Console to `.env.<stage>`, with mode `600`. Does not load the project config. |
| `vitehub secret generate` | Available | Env Package | Print a new root secret for `VITEHUB_SECRET`. |
| `vitehub secret derive` | Available | Env Package | Print the secret derived from `VITEHUB_SECRET` for one purpose. |
| `vitehub secret console-key` | Available | Env Package | Print a new key pair for signed Console requests. |
| `vitehub email outbox` | Available | Email Package | List, show, or clear the messages that the development outbox captured, on the dev server or with `--url`. |
| `vitehub email preview` | Available | Email Package | Render a `server/emails` template without sending it. Needs no server. |
| `vitehub database generate` | Available | Database Package | Refresh generated Database artifacts and generate Drizzle migrations. |
| `vitehub database migrate` | Available | Database Package | Refresh generated Database artifacts and apply Drizzle migrations. |
| `vitehub database up` | Available | Database Package | Convert migrations folders of Drizzle Kit 0.x to the Drizzle Kit 1.0 layout. |
| `vitehub database export` | Available | Database Package | Write a SQL dump of the local SQLite file, or of the deployed database with `--remote`. |
| `vitehub database sql` | Available | Database Package | Run SQL from an argument or stdin on the local database, or on the deployed one with `--remote`, and print the rows. |
| `vitehub database drop` | Available | Database Package | Drop every table of a database and its migrations table, after a confirmation or with `--yes`. |
| `vitehub database reset` | Available | Database Package | Drop every table of a database, then apply its migrations again, after a confirmation or with `--yes`. |
| `vitehub seed` | Available | CLI Package | Write the Database seed files and the files in `server/seed/kv/` and `server/seed/blob/`, locally or with `--remote` on the deployed app. |
| `vitehub database migrations` | Available | ViteHub Framework | List the migrations of a database as applied or pending in the live database, with the data loss of the pending ones, from the running app or a deployment. |
| `vitehub database tables` | Available | ViteHub Framework | List the tables of a database with their columns and relationships, from the running app or a deployment. |
| `vitehub database rows` | Available | ViteHub Framework | Read one page of rows of a table, sorted or searched, from the running app or a deployment. |
| `vitehub bundle report` | Available | Bundle Package | Show the client and server size, the startup size, and the largest groups of the last production build. `vitehub bundle` runs it. `--against <report>` compares with a saved report. Needs `bundle: true` in `vitehub()`. |
| `vitehub bundle why` | Available | Bundle Package | Show why a package or file is in the output, or what a page route loads. |
| `vitehub kv list` | Available | KV Package | List the keys of one KV store, one page at a time. |
| `vitehub kv get` | Available | KV Package | Print the value of one key. |
| `vitehub kv has` | Available | KV Package | Check if a key exists. The exit status is 0 or 1. |
| `vitehub kv set` | Available | KV Package | Write the value of one key and print what changed. |
| `vitehub kv delete` | Available | KV Package | Delete one key and print what changed. |
| `vitehub cache list` | Available | ViteHub Framework | List the entries of Nitro's cache with group, name, size, and expiry. |
| `vitehub cache get` | Available | ViteHub Framework | Print one cache entry and its value. |
| `vitehub cache delete` | Available | ViteHub Framework | Invalidate one cache entry, or the entries under a prefix. |
| `vitehub rate-limit peek` | Available | Rate Limit Package | Show the counter of one key without consuming a token. |
| `vitehub rate-limit reset` | Available | Rate Limit Package | Delete the counter of one key, where the provider supports it. |
| `vitehub schedule runs` | Available | Schedule Package | Inspect recorded Schedule Runs with `list` or `get`. Run `vitehub schedule runs --help` to list its subcommands. |
| `vitehub schedule runs list` | Available | Schedule Package | List the recorded Schedule Runs, newest first, of every Schedule or of one. |
| `vitehub schedule runs get` | Available | Schedule Package | List the attempts of one Schedule Run. |
| `vitehub schedule run` | Available | Schedule Package | Run a manual Static Schedule Definition locally, or on a deployment with `--url`. |
| `vitehub schedule list` | Available | Schedule Package | List the Static Schedule Definitions with their cron, and the Schedules that code started with `useSchedule(name).start()`. |
| `vitehub schedule start` | Available | Schedule Package | Start a Schedule Definition without `cron`, once with `--at` or on `--cron`. |
| `vitehub schedule cancel` | Available | Schedule Package | Cancel a started Schedule. |
| `vitehub i18n export` | Available | i18n Package | Write the messages and translations of one locale as a PO file. |
| `vitehub i18n import` | Available | i18n Package | Save the translations of a PO file as records in `locales/<locale>/`. |
| `vitehub i18n prune` | Available | i18n Package | Delete the records of messages that the code no longer has. Lists them unless --yes. Export changed messages first: prune deletes their old translations. |
| `vitehub i18n status` | Available | i18n Package | Show how many messages each locale translates. |
| `vitehub choices list` | Available | Choices Package | List the exports of `defineChoices()` results, by file. |
| `vitehub choices run` | Available | Choices Package | Run one Choices definition with a text and print the selection as JSON, or the questions with `--inspect`. |
| `vitehub queue list` | Available | Queue Package | List the Queue Definitions of the app and the provider that sends their jobs. |
| `vitehub queue send` | Available | Queue Package | Send one job to a Queue Definition. |
| `vitehub queue jobs` | Available | Queue Package | List, show, retry, or clear stored jobs in development or on a Node server with the local provider. Supports `--json` and `--url`. Clearing jobs asks for confirmation, or needs `--yes` without a terminal. |
| `vitehub queue outbox` | Available | Queue Package | List, send, or retry the jobs in the outbox of the Default Database, which keeps a job that `send({ transaction })` saved until it is sent. Needs a Default Database. |
| `vitehub task list` | Available | ViteHub Framework | List the Nitro tasks that the app registers. |
| `vitehub task run` | Available | ViteHub Framework | Run one Nitro task, such as a seed or a backfill, with the app's bindings. |
| `vitehub durability list` | Available | ViteHub Framework | Show where each primitive of a Node server keeps its state (`shared`, `host`, or `process`), and the instance count. See [Durability and instances](/docs/hosts/node-self-hosted#durability-and-instances). |
| `vitehub agent traces` | Available | Agent Package | List runs and imported OTLP traces with one summary line each, read their spans, or import an OTLP/JSON file. Supports `--json` and `--url`. |
| `vitehub agent usage` | Available | ViteHub Framework | Read token use and cost of Agent Invocations over a time window. |
| `vitehub sandbox check` | Available | Sandbox Package | Start the provider Driver through the SSH runner and report readiness. |
| `vitehub sandbox serve` | Available | Sandbox Package | Serve authenticated SSH commands from this machine. With `--drain-timeout <ms>` or `VITEHUB_SANDBOX_DRAIN_TIMEOUT_MS`, SIGTERM and SIGINT stop new connections and wait up to that time for open ones to close. |
| `vitehub sandbox status` | Available | Sandbox Package | Run `vitehub sandbox status <id>` to print what `useSandbox(id).status()` returns: the id, the driver, and the state of the ViteHub session. `--driver` picks the driver, and `--json` prints JSON. |
| `vitehub workflow start` | Available | Workflow Package | Start a discovered Workflow, with an optional run `--id` and `--delay`. |
| `vitehub workflow start-batch` | Available | Workflow Package | Start many runs of one Workflow from a JSON array. |
| `vitehub workflow list` | Available | Workflow Package | List the runs of one Workflow, newest first, when the host can list runs. |
| `vitehub workflow runs` | Available | Workflow Package | Inspect the Workflow runs that `vite dev` recorded with `get` or `clear`. Run `vitehub workflow runs --help` to list its subcommands. |
| `vitehub workflow runs get` | Available | Workflow Package | Read a Workflow run, with its steps when `vite dev` recorded it. |
| `vitehub workflow send-event` | Available | Workflow Package | Send an event to a run that waits in `step.waitForEvent()`. |
| `vitehub workflow pause` | Available | Workflow Package | Pause a run at its next step, when the host can. |
| `vitehub workflow resume` | Available | Workflow Package | Resume a paused run, when the host can pause. |
| `vitehub workflow restart` | Available | Workflow Package | Run a Workflow again from the start with the same id and payload, when the host can. |
| `vitehub workflow cancel` | Available | Workflow Package | Cancel a run when the host supports it. |
| `vitehub workflow runs clear` | Available | Workflow Package | Remove the Workflow runs that `vite dev` recorded. It asks for confirmation, or needs `--yes` without a terminal. |
| `vitehub workspace dev` | Available | Workspace Package | Run commands through a Workspace Session exposed by a Compatible Vite Development Server. |
| `vitehub workspace history` | Available | Workspace Package | List the retained revisions of a Workspace with ref, author, message, and time. |
| `vitehub workspace refs` | Available | Workspace Package | List the history refs of a Workspace and their head revisions. |
| `vitehub workspace get` | Available | Workspace Package | Show one revision and its files, or print one file as it was in that revision. |
| `vitehub workspace changes` | Available | Workspace Package | List the files of a ref that changed since a revision, with their content. `vitehub pull` reads it. |
| `vitehub workspace stale` | Available | Workspace Package | List derived files on a ref, such as translations, whose `derivedFrom` source changed or is gone. |
| `vitehub workspace commit` | Available | Workspace Package | Commit files to a ref when its head is still `ifHead`. `vitehub push` calls it. |
| `vitehub pull` | Available | Workspace Package | Merge the remote changes of each checked-out Workspace ref into its local folder, and update `vitehub.lock`. |
| `vitehub push` | Available | Workspace Package | Pull, then commit the local changes of each checkout folder to its ref. It never publishes or deploys. |
| `vitehub hooks install` | Available | Workspace Package | Write `.git/hooks/pre-commit` and `pre-push`, or print the commands for Husky, lefthook, pre-commit, simple-git-hooks, or `core.hooksPath`. |
| `vitehub hooks uninstall` | Available | Workspace Package | Remove the hooks that `vitehub hooks install` wrote. |
| `vitehub hooks pre-commit` | Available | Workspace Package | Fail while a checkout folder has conflicts. Works offline. |
| `vitehub hooks pre-push` | Available | Workspace Package | Run `vitehub push` when the Git push updates the default branch. Fails when that changes `vitehub.lock` or pulls files: commit them and push again. |
| `vitehub prepare` | Available | Daemon Package | Write the `daemons` of `vercel.json`, `Dockerfile.vitehub`, and its `.dockerignore` for the `vercel` host. Commit them. Other hosts need no prepared files. |
| `vitehub resolve` | Available | Workspace Package | Keep the local version of binary files that both sides changed. |
| `vitehub types prepare` | Available | ViteHub Framework | Prepare generated TypeScript declarations for editors and type checking. |
| `vitehub inspect capabilities` | Available | ViteHub CLI | Show what the driver of each primitive can do, with the reason for each missing capability. |
| `vitehub inspect config` | Available | ViteHub CLI | Print the final ViteHub options and the source of each option: `vitehub.config.ts`, `nuxt.config`, inline, or default. |
| `vitehub inspect definitions` | Available | ViteHub CLI plus package inspection contributors | List the Definitions that each active package discovered. |
| `vitehub inspect output` | Available | ViteHub CLI plus package inspection contributors | List generated Provider Output files with secrets redacted. |
| `vitehub inspect resources` | Available | ViteHub CLI plus package inspection contributors | List the host resources that Definitions map to, with each id and where it came from. |
| `vitehub inspect routes` | Available | ViteHub CLI | List the server routes and middleware that plugins add to the build, with method, path, and owner. |
| `vitehub provision run` | Available | ViteHub CLI plus package Provision Steps | Create missing provider resources idempotently. |
| `vitehub provision status` | Available | ViteHub CLI plus package Provision Steps | Show recorded provider ids, ids that no Definition declares, and pending plan actions. |
