---
title: Project commands
description: Create a ViteHub app, turn features on and off, link the app to its host, and deploy it from your machine with the vitehub CLI.
navigation.order: 2
navigation.group: Learn
icon: i-lucide-folder-cog
---

Project commands work on the files of your app. They read `vite.config.*` or `nuxt.config.*`, and the optional [`vitehub.config.*`](/docs/reference/config-file#tools-that-read-the-file), without running them, so they work before the app starts and when the config does not load.

## Create a project

`vitehub init` creates a ViteHub app in a folder, or sets up the Vite or Nuxt app that is already there. `pnpm create vitehub` and `npm create vitehub` run the same command from the `create-vitehub` package, with the same flags. Both need no install first.

```bash [Terminal]
pnpm create vitehub@latest
pnpm create vitehub@latest my-app --host cloudflare --features kv,queue --yes
pnpm create vitehub@latest my-agent --template agent --yes
npm create vitehub@latest -- my-app --host cloudflare --features kv,queue --yes
pnpm dlx vite-hub init my-agent --template agent --yes --json
pnpm dlx vite-hub init my-app --host vercel --features email --option email.driver=resend --yes --json
```

`npm create` needs `--` before the flags. Without it, npm reads the flags itself.

The [CMS starter](/cms) needs a compatible CLI and runtime. ViteHub 0.13.0 lacks both. While the starter is in preview, try the editor on the CMS page. That page shows a setup command after we verify a release.

In a terminal, `init` asks for each input that the flags do not give, in this order:

1. The folder. The default is `vitehub-app`. A folder that has files but no app shows the error and asks again.
2. Start with an empty Vite or Nuxt app, or choose the Starter, Dashboard, Agent, or Jobs template. An existing app keeps its framework, so `init` does not ask. A template skips the next three questions.
3. The host. An existing app with features already set up keeps its host.
4. The features. The list shows only the features that the host supports and that are not always on. Select none to start without features.
5. Required options, such as `email.driver` on Vercel or `i18n.locales`. For signed MCP access, `init` offers to enable Auth if it is off. If a feature needs an option that the wizard cannot collect, change your selection or pass that option with `--option`.
6. The plan. `init` shows the files and asks to confirm. The default answer is yes for a new app and no for changes to an existing app.

At the end, `init` prints the `Stack:` command, which creates the same app without questions. `--json` never asks.

- `<dir>`: the app folder. A new or empty folder gets the app from [Installation](/docs/getting-started/installation): `package.json`, `vite.config.ts` with `vitehub({ host })`, `tsconfig.json`, `server/api/health.get.ts`, and a `.gitignore` that ignores `node_modules`, the `.output` build, `.vitehub`, the host CLI folder, and every `.env*` file except `.env.example`. A folder with a Vite or Nuxt app keeps its files; `init` registers `vitehub()` or the Nuxt module in the config, and adds each of these lines that its `.gitignore` does not cover yet. The host CLI folder is `.wrangler` on Cloudflare, `.vercel` on Vercel, and `.netlify` on Netlify. Any other folder that is not empty exits with `3`.
- `--host`: `cloudflare`, `vercel`, `netlify`, `deno`, or `node`. It becomes `host`. An existing ViteHub stack with enabled features keeps its host; migrate its providers and Definitions by hand before changing the host.
- `--features`: feature ids separated by commas, as `vitehub catalog` lists them. `init` plans them in one step with `vitehub add`, so a feature that the host does not support exits with `3` before any file is written.
- `--option feature.key=value`: an option of a feature, such as `email.driver=resend`. Repeat it for more options.
- `--framework vite|nuxt`: the default is `vite`. For `nuxt`, `init` runs the pinned `nuxi init` with a pinned starter, then adds the `vite-hub/nuxt` module. The new app gets Nuxt 4.7 (`nuxt@^4.7.0`) with `nitro@^3.0.261103-rc`. A new or existing Nuxt app must declare a Nuxt range from 4.7 to 5, such as `^4.7.0`, `^5.0.0`, or a Nuxt 5 nightly, before any installation or config edit. When the range allows Nuxt 4.7, `init` adds `nitro@^3.0.261103-rc` if Nitro is missing from both `dependencies` and `devDependencies`. It keeps compatible declarations and stops before adoption if a declaration does not guarantee a compatible version. A Nuxt tag other than the `5x` tag of `nuxt-nightly`, or an unsupported Nuxt version, also stops adoption and leaves existing files for manual setup.
- `--nuxt-nightly`: a new Nuxt app gets the latest Nuxt 5 nightly instead of Nuxt 4.7, and no `nitro` package. nuxi writes it as `npm:nuxt-nightly@<version>`. It implies `--framework nuxt`. An existing app keeps its Nuxt version. `stack.command` includes the flag when the app allows only Nuxt 5.
- `--template starter|cms|dashboard|agent|jobs`: start a new app from a [template](https://github.com/vite-hub/vitehub/tree/main/templates) instead of an empty app. `starter` uses Vite and Nitro 3. `cms`, `dashboard`, `agent`, and `jobs` use Nuxt. Each template sets its own config and features, so `--template` does not go with `--framework`, `--host`, `--features`, `--option`, or `--nuxt-nightly`. `init` downloads the template of its own release with the pinned `giget`, names the package after the folder, and installs. The folder must be new or empty. Each template has a `README.md` with its setup and deployment steps.
- `--from <url|file.zip>`: start a new app from a browser demo, with the edits that you made in it. The folder must be new or empty, and `init` never overwrites a file. See [Start from a browser demo](#start-from-a-browser-demo). `--from` does not go with `--template`, `--framework`, `--host`, `--features`, `--option`, or `--nuxt-nightly`, because the project sets them. The command fails and writes no files when you combine them.
- `--pm pnpm|npm|yarn|bun` selects the package manager. The `rerun` command keeps your choice. Without `--pm`, ViteHub uses the folder's package manager, then the one that ran the command, then pnpm.
- `--no-install` skips the install. `nextSteps` gives the install command. `--dry-run` prints the plan and writes nothing.
- `--yes` applies the plan without the confirm question. Without a terminal, a missing input fails and names the flag, for example `Pass --host (cloudflare, vercel, netlify, deno, node) when running without an interactive terminal.` The command exits with `2` and gives `missing` and `rerun`.

For both `init` and `add`, use `--dry-run` to preview changes and `--yes` to apply them. These flags take no value. Passing `--yes=false` returns `CLI_R0003` and leaves your files unchanged.

Run `vitehub status --json` for the current `stack.command`. Before replaying it, read `stack.omits` for settings the command cannot reproduce, such as credentials or config expressions. Restore those settings separately. If `stack.command` is `null`, the CLI could not plan a fresh setup; use the reported omissions to see what needs attention.

`init` requires `vite-hub` 0.5.1 or newer from the 0.x line when it installs the module for Nuxt 4.7. With pnpm, `init` and `add` also write the [pnpm build policy](#pnpm-build-policy) before the install.

`status` checks the declared Nuxt range, including pnpm catalog entries. If it cannot choose the Nuxt line for replay, it lists `nuxt (unresolved-nuxt-version)` in `stack.omits` instead of claiming an exact replay.

### Start from a browser demo

`init --from` creates the app of a browser demo on your machine. The [Workspace](/docs/ui/workspace) of a playground shows the command in its Run locally dialog, with your edits in it.

```bash [Terminal]
pnpm create vitehub@latest my-demo --from 'https://vitehub.dev/playground?example=hello'
pnpm create vitehub@latest my-demo --from 'https://vitehub.dev/playground#code=...'
pnpm create vitehub@latest my-demo --from ./my-demo.zip
pnpm dlx vite-hub init my-demo --from ./my-demo.zip --no-install --yes --json
```

`--from` takes one of these:

- A playground or template page URL that has no edits. `init` reads the static project of the page from `/_tutorials/projects/` on the same site. The `?example=` value picks the example. Without it, `init` uses the first example of the page. A URL that ends in `.json` names a project manifest directly.
- A share link with `#code=...`. `init` takes the example from the link, then applies your edited, added, and deleted files on top of it. A `#code` that is damaged, too big, or has an unsafe path exits with `1` and writes nothing. ViteHub never drops your edits without a notice.
- A local `.zip` that you downloaded from the Workspace. The zip must hold a `package.json`. Use the zip when your edits are too big for a share link of 16,000 characters.

`init` checks the whole project before it writes a file:

- A path that leaves the project, such as `../x` or an absolute path, is refused. So is any path inside `.git`.
- A private file is refused: `.env` and `.env.*` (but not `.env.example`), `.dev.vars*`, `.npmrc`, `.netrc`, and `*.pem`, `*.key`, `*.p12`, and `*.pfx` files. ViteHub never writes a secret from a link.
- A project has at most 500 files, 200 folders, a path depth of 16, and 20 MiB in total. Paths that collide on case-insensitive filesystems (such as `package.json` and `PACKAGE.JSON`) are refused. A manifest is at most 8 MiB. A zip is at most 20 MiB.
- A URL uses `https:`, or `http:` on `localhost` or `127.0.0.1`. A fetch times out after 15 seconds. `init` follows at most 5 redirects, and only on the same origin.

`init` writes the files in a staging folder, sets `name` in `package.json` to the name of the folder, and then copies them to the app folder. The name stays as you set it when your `#code` changes the `name`. Automatic installation runs only for unmodified projects from `https://vitehub.dev`. Any share link that edits, adds, or removes files, any third-party host, and any local `.zip` writes the files without running the package manager, because edited files or third-party scripts can run during install. `init` prints a warning, and `nextSteps` gives the install command to run after you review the files. `--no-install` skips the install in any case, and `--dry-run` prints the plan and writes nothing.

With `--json`, the result gives `source` (`url` or `zip`), `example`, `files`, `edited`, `added`, `removed`, `install`, `installSkippedReason`, and `nextSteps`. Without a terminal, pass the folder and `--yes`. A missing input exits with `2` and gives `rerun`. A folder that has files exits with `3`.

### `SETUP_INIT_FROM_INVALID`

`--from` names a link, a manifest, or a zip that `init` cannot use. The reason names the cause: an invalid URL or scheme, a failed fetch, a redirect to another origin, a manifest that is not valid, a zip that is too big or damaged, a missing `package.json`, a damaged `#code`, or a path that is unsafe or private. Nothing was written. Check the link or the zip, then run the command again. The command exits with `1`.

### `SETUP_INIT_DIR_NOT_EMPTY`

The folder has files but no Vite or Nuxt app, so `init` cannot create or adopt an app there. ViteHub never overwrites a file. Choose a new or empty folder. The command exits with `3`.

### `SETUP_INIT_FRAMEWORK_MISMATCH`

`--framework` names another framework than the app in the folder uses. Pass the framework of the app, or choose another folder. The command exits with `3`.

### `SETUP_INIT_HOST_MIGRATION`

`init` cannot change the host of an existing ViteHub stack with enabled features. Use its current host, or review and migrate the feature options, providers and Definitions in the config first. The command exits with `3` before installing packages or writing files.

### `SETUP_INIT_NUXT_VERSION`

The Nuxt app does not declare a supported Nuxt version. ViteHub needs Nitro 3, which runs on Nuxt 4.7 with the `nitro` package, or on Nuxt 5. ViteHub stops before adoption and package installation. If the command created a scaffold, those files remain. Run `pnpm add nuxt@^4.7.0 nitro`, or set `nuxt` to a Nuxt 5 version, then run `init` on the folder again. The command exits with `3`.

## Read a project without loading it

Other commands load the project config the way `nuxt dev` does: in a Nuxt app, the `$development` overrides apply, so a command next to a running dev server resolves the same config and leaves its generated files alone. `--stage <name>` loads `$<name>` instead.

`vitehub catalog` and `vitehub status` run before the CLI loads the project config. `catalog` needs no project and works in an empty folder. `status` needs a project folder with `package.json`, `vite.config.*`, or `nuxt.config.*`. It parses the config file without running it, so it works on a config that throws. In an empty folder, `status` exits with `1` and `SETUP_NOT_A_PROJECT`.

Without `vite-hub` installed, run both commands from the `vite-hub` package with `pnpm dlx`. There is no `vitehub` package on npm. Once `vite-hub` is installed in the project, run `pnpm vitehub`.

```bash [Terminal]
# From any folder, without vite-hub installed
pnpm dlx vite-hub catalog --json

# From a project folder, without vite-hub installed
pnpm dlx vite-hub status --json

# From a project folder with vite-hub installed
pnpm vitehub catalog --json
pnpm vitehub status --json
```

`catalog` lists every feature of `vitehub add`, the packages that it needs, and how each host supports it: `native`, `explicit` (an option chooses the provider), or `unsupported`.

`status` reads `package.json`, `vite.config.*` or `nuxt.config.*`, and `vitehub.config.*` in the current folder and reports the items below. With `vitehub.lock`, it also lists each checkout folder with its local changes and conflicts, read by the installed Workspace package without calling the app; `--json` puts them in `checkouts`. See [Work on Workspace files in a local folder](/docs/cli/primitives#work-on-workspace-files-in-a-local-folder).

`status` reports:

- `framework`: `vite`, `nuxt`, or `none`, from the config files and the dependencies.
- `config`: the file and the config form, or `manual` with the reason when the options are not an object literal. `vitehubConfig` names the `vitehub.config.*` file when the project has one.
- `host`: the `host` from the config, else the host from the environment, as `detectHost()` reads it, else `node`. `source` tells which one. A dynamic host or config reports `name: "unknown"` and feature support with `level: "unknown"`.
- `link`, `targets`, and `default`: the host targets of `.vitehub/link.json`. `link` is the target that `vitehub deploy` uses without `--host`. See [Link a project to its host](#link-a-project-to-its-host).
- `live`: the deployment that receives production traffic of the `link` target, with its commit and how many commits it is `behind` and `ahead` of HEAD. See [List deployments](#list-deployments).
- `features`: each feature as `on`, `off`, or `unknown`. The reason is `config` when the config sets the key, `default` when it does not (including file discovery in `server/`), and `implied` when another feature turns it on or may turn it on. Expressions and keys overridden by a spread are `unknown`; their implications remain uncertain, respecting explicit `false`. An enabled feature lists `missingPackages` and a `fix`, such as the install command.

With `--json`, a command prints exactly one JSON document on stdout, `{ "schemaVersion": 1, ... }`. A failure prints `{ "schemaVersion": 1, "error": { "code", "message", "why", "fix", "docs" } }`. The exit code is `0` when the command is done, `1` for an error, `2` when input is needed, `3` for an unsupported or conflicting change, and `4` for a stale plan. The commands that call a Console, such as `vitehub apps` and `vitehub whoami`, print the [result document](/docs/cli/inspect#result-document) instead.

## Add a feature

`vitehub add` turns on one or more features. It plans the change first, then installs the owner packages, creates the starter files, and edits the config last. It parses the config and never runs it.

```bash [Terminal]
pnpm vitehub add kv queue --dry-run
pnpm vitehub add queue --name welcome-email --yes
pnpm vitehub add email --option email.driver=resend --yes --json
```

- `--dry-run` prints the diff, or the plan with `--json`, and writes nothing.
- `--yes` applies the plan. In a terminal without `--yes`, the command shows the diff and asks. Without a terminal, or with `--json`, it prints the plan and exits with `2` and a `rerun` command that includes `--yes`.
- `--no-install` skips the install. The plan still lists the packages and the install command.
- `--name <name>` creates a starter Definition, such as `server/queues/<name>.ts`, for each feature that has Definitions: Agent, Database, Queue, Realtime, Schedule, and Workflow. In Nuxt, it uses the application server directory when literal `rootDir` and `serverDir` options make that directory known; unresolved directories require creating the Definition by hand. It never overwrites a file.
- `--option key=value` sets an option of the feature, such as `--option email.driver=resend`. With one feature, the feature name is optional. Dotted keys make nested objects.

The command sets `<feature>: true`, or the object from `--option`. With `--name`, the starter Definition turns the feature on, so the command sets no `<feature>: true`. A feature that is already on gives no change, so a second run prints `"status": "unchanged"`. Features that an added feature turns on, such as Workflow for Agent, are listed in `implied`; the config names them when you supply their provider options. When an added feature requires Database, the command explicitly enables it if it was disabled. For example, on Netlify or Deno, `add comments` requires `--option database.connection.url=libsql://your-host` before writing the config.

The host decides what `add` accepts. A feature that the host does not support exits with `3`. A host that needs an explicit provider, such as Email on Vercel, exits with `2` and lists the option in `missing` with its `choices`. For Email, the choices are `resend` and `log`. `log` prints each message to the server log and sends nothing, for a build without an Email provider. When ViteHub can choose the values, `rerun` is a command that succeeds as it is, including any provider prerequisites. Node Schedules require `--option schedule.runtime.driver=process`, or `--option schedule.providerOutput=false` when you will wake them yourself.

Some host defaults build and run but keep state in one process. `nextSteps` names them, with the option that selects a durable driver. For example, Workspace on Vercel keeps files in memory until `BLOB_READ_WRITE_TOKEN` is set. A driver option that needs more packages, such as `blob.driver=s3`, adds them to the install.

`vitehub add console` sets `console: true`, so the app takes only [signed calls](/docs/console/signed-requests). Add `--option console.authorize=server/console-authorize.ts` to limit who may use which section. `--option console.auth=false` takes calls without a signature, for development only.

`vitehub add content` has no key in `vitehub({...})`: `server/content.ts` turns Content on. It writes that starter with no `--name`, and leaves an existing `content.*` file as it is. It installs `@vite-hub/content`, `@vite-hub/cms`, `zod`, and the packages of Database, Workspace, and Blob. Run `vitehub database generate` next, to write the migration for the Content tables. `vitehub remove content` deletes `server/content.ts` only while it equals the starter.

Observability papercut reports require Agent and Console. The command collects their provider inputs before applying these options.

Console does not enable Comments or Database. `vitehub add observability` registers Evlog. `--option observability.service=<name>` adds Agent telemetry, installs `@vite-hub/agent`, and supports Agents only when Nitro hosts them. Selecting PostHog installs `posthog-node` and enables Server Env. To read an existing log source in production, set `logs: { source: './server/logs.ts' }` in `vitehub()`. A Realtime starter enables Workspace; add the Workspace Definition named in its next steps.

When running a pkg.pr.new preview of the CLI, added ViteHub packages use the same preview reference.

### pnpm build policy

pnpm 11 and later stop an install when a dependency has a build script that is not in `allowBuilds`. With pnpm, `init` and `add` set `false` in `allowBuilds` for each package below that the app installs and that `allowBuilds` does not name yet. Each one runs without its build script. The change is part of the plan, and it is written before the install, also with `--no-install`.

| Packages | When |
| --- | --- |
| `esbuild` | Nuxt 4.7, Workflow, or Cloudflare |
| `@swc/core`, `cbor-extract` | Workflow |
| `workerd` | Cloudflare, for Wrangler |

The command edits the `pnpm-workspace.yaml` of the app, or of the pnpm workspace that includes the app. If the app is outside the workspace's package patterns, the command writes an app-local policy instead. Existing build decisions, including version-specific entries, stay as they are.

### `SETUP_FEATURE_UNSUPPORTED`

The host of the project cannot provide the feature. Run `vitehub catalog` to see which hosts support it, or set `host` to another host.

### `SETUP_INPUT_NEEDED`

The command needs more input, such as a feature name or the provider option that the host needs. The JSON output lists the fields in `missing`, and `rerun` gives a command that works when ViteHub can choose a value.

### `SETUP_CONFIG_MANUAL`

`vitehub add` or `vitehub remove` cannot edit the config safely: there is no `vitehub()` call, there are two, or the options are not an object literal. The error gives the keys to paste into the `vitehub()` options, and the JSON output has them in `snippet`.

### `SETUP_FILE_EXISTS`

A starter Definition file exists and has other content, or another file already defines the same Definition, such as `src/database.ts` for the Default Database or `src/<name>.queue.ts` for a Queue. ViteHub never overwrites a file and never writes a second Definition. Choose another `--name`, or edit the file by hand.

### `SETUP_SERVER_DIR_MANUAL`

The CLI could not determine Nuxt's application server directory statically. For example, the app may use a dynamic `serverDir`, layers, directory overrides for a Nuxt environment, or a `.nuxtrc` file that sets directory or layer options or that the CLI cannot read or parse. Create the Definition in Nuxt's resolved server directory and rerun without `--name`.

### `SETUP_INSTALL_FAILED`

The package manager exited with an error. `why` ends with up to 20 lines from each of the package manager's output streams. ViteHub did not write starter or config files. The package manager may have changed package manifests or lockfiles, including during an earlier successful install. When pnpm stopped at a build script, `fix` names the packages and the `pnpm-workspace.yaml` to review: use `false` in `allowBuilds` to skip a build script, or `true` to run it.

### `SETUP_STALE_PLAN`

The config file changed between the plan and the write. Run the command again.

### `SETUP_PLAN_UNKNOWN`

The dev Setup page applied a plan id that the dev server does not have. A plan applies once, and a restart of the dev server drops its plans. Plan the change again.

### `SETUP_NOT_A_PROJECT`

The folder has no `package.json`, no `vite.config.*`, and no `nuxt.config.*`. Run the command in the folder of your Vite or Nuxt app.

### `SETUP_CONFIG_NOT_LITERAL`

The `vitehub()` options are not an object literal, for example a variable, a function call, or `mergeConfig()`. ViteHub does not run the config to read them. Write the options as an object literal, such as `vitehub({ kv: true })`, or edit the config by hand. `vitehub status` reports this case as `config.manual` and exits with `0`.

### `SETUP_CMS_STORE_MANUAL`

`vitehub add cms` found a Content Definition but could not detect an editable CMS store in it. The command leaves the file and packages unchanged. Edit the existing Definition to select a store or add an editable collection, then rerun the command.

## Remove a feature

`vitehub remove` undoes `vitehub add`. It plans the change first, then edits the config, deletes the starter files, and uninstalls the packages last, so the app stops using the feature before its files go. It parses the config and never runs it.

```bash [Terminal]
pnpm vitehub remove queue --dry-run
pnpm vitehub remove queue --yes
pnpm vitehub remove workflow --force --yes --json
```

- `--dry-run`, `--yes`, and `--json` work as they do for `add`. Without a terminal and without `--yes`, the command exits with `2` and a `rerun` command.
- `--keep-files` keeps the starter Definitions.
- `--no-uninstall` keeps the packages. `nextSteps` has the uninstall command.
- `--force` turns the feature off while the app still uses it. It writes `<feature>: false` when another feature turns it on, and it keeps every file that the app wrote.

The command deletes the `vitehub()` key. A feature that is on without a key, such as Env, gets `<feature>: false`. A feature that only the removed feature turned on, such as Workflow for Agent, goes off too and is listed in `turnedOff`. When `add` was the last change, `remove` gives back the original bytes of the config, the starter files, and package.json.

`remove` deletes a file only when it is exactly a starter that `add` writes. It refuses with `3` while the app still uses the feature: an import of `vite-hub/<feature>` or of a package that only this feature needs, a changed or extra file in the Definition folder, such as `server/queues/`, or a discovered file, such as `server/comments.ts`. The error lists each file and line in `references`. It uninstalls a package only when no enabled feature declares it and no source file imports it.

When the CLI cannot determine the Nuxt server directory statically, removing a feature with Definitions or discovered files exits with `3` and `SETUP_SERVER_DIR_MANUAL`. Removing Daemon with a Vite root that the CLI cannot read statically has the same result. Pass `--force` to turn the feature off while leaving those files in place.

`remove` never deletes host resources, such as a D1 database or a KV namespace, the local data in `.vitehub/data`, host credentials, or `.vitehub/link.json`. `nextSteps` names the host resources to delete by hand.

### `SETUP_FEATURE_IMPLIED`

Another enabled feature turns the feature on, such as Agent for Workflow, so deleting its key changes nothing. Remove the other feature too, or pass `--force` to write `<feature>: false`. The JSON output names the other features in `impliedBy`.

### `SETUP_FEATURE_IN_USE`

The app still uses the feature. `references` lists each file, with the line and the module for an import. Delete or move them and run the command again, or pass `--force` to turn the feature off and keep the files.

### `SETUP_FEATURE_REQUIRED`

An enabled feature's options require the feature, such as `cache: { driver: "kv" }` requiring KV. Remove both features in one command, or change the dependent options first. `--force` cannot remove these prerequisites.

### `SETUP_UNINSTALL_FAILED`

The package manager exited with an error after ViteHub deleted the starter files. The terminal command changes the config before uninstalling. The development Setup page keeps the config unchanged until cleanup succeeds, so a config-triggered restart cannot interrupt cleanup. Run the uninstall command by hand to see the error, then plan the removal again.

## Update ViteHub packages

::copy-prompt
Update every ViteHub package in this workspace with `vitehub update`, then run the build and tests. Follow https://vitehub.dev/docs/cli/project#update-vitehub-packages
::

```bash [Terminal]
pnpm vitehub update --dry-run --json
pnpm vitehub update
pnpm vitehub update --preview <commit> --dry-run
```

`vitehub update` moves `vite-hub` and all `@vite-hub/*` packages in the workspace to the latest npm release. Use `--preview <commit>` to move them to one pkg.pr.new build instead. The command updates dependencies, overrides, and catalogs, then installs without loading the project config. `--dry-run` shows the plan without writing files or installing.

When an update crosses 0.11.0, the CLI checks JavaScript and TypeScript files for removed Rate Limit and Schedule imports, direct uses of the `checkRateLimit()` result, and the old `defineSchedule()` option `handler`. It uses the installed version for `latest` and `next` tags, or when that version satisfies the dependency range. Otherwise it uses the start of the range when available. Preview builds skip this check.

Read `breakingChanges` in the JSON plan. Each entry gives the file path, line, message, and whether the CLI can fix it. For example, a read of `decision.allowed` needs a manual change. Check the error for `RATE_LIMIT_LIMITED` or `RATE_LIMIT_UNAVAILABLE` before using the decision.

The command leaves source code alone. Review comparisons with `RATE_LIMIT_R0009` and `RATE_LIMIT_R0013` manually: `RATE_LIMIT_UNAVAILABLE` covers both of those cases as well as other failures. Run your tests to check wrappers and dynamic calls that the CLI cannot follow.

For a pnpm workspace, a release adds the ViteHub packages to `minimumReleaseAgeExclude`, and a preview sets `blockExoticSubdeps: false` so pnpm can install the preview URLs.

For a preview, copy a 7 to 40 character commit SHA from the Continuous Releases comment of a `vite-hub/vitehub` pull request, or from a published `main` commit at `0.4.1` or newer. Each package then points at `https://pkg.pr.new/vite-hub/vitehub/<package>@<commit>`. Run `pnpm vitehub update` again to go back to the npm release. An older preview does not include `vitehub update`, so from it run `pnpm dlx vite-hub@latest update`.

`--no-install` updates the files and prints the install command. If pnpm reports `ERR_PNPM_IGNORED_BUILDS` for `esbuild`, run `pnpm approve-builds`, then run the install command again.

With pnpm, the command runs `pnpm update vite-hub "@vite-hub/*"` and not `pnpm install`. `pnpm install` can keep the npm packages of `pnpm-lock.yaml` next to a preview. To check, run `pnpm why @vite-hub/env`. After the update, it lists only one version.

## Use Setup during development

`vite dev` adds the Setup endpoints below `/__vitehub/setup`. They plan and apply the same feature changes as `vitehub add` and `vitehub remove`, with the same JSON documents. They exist only on the development server, never in a build.

Only a page of the development server itself, such as a DevTools panel, can call them. A page on another origin gets `403`, and the hosted Console too. The endpoints send no CORS headers. Apply also needs writable Setup access under the project's Console policy.

A page gets its session token only over a loopback TCP connection. For a remote dev server, forward its port to your machine, for example `ssh -L 5173:127.0.0.1:5173 user@dev-server`, then open `http://localhost:5173`. A host name that `server.allowedHosts` lists one by one also works over the local connection, HTTP included. Listing a host does not give network clients the session token.

## Link a project to its host

`vitehub link` connects the project to a project on a host, so later commands know where to deploy. It runs on your machine with your host login. It does not add a CI workflow.

```bash [Terminal]
pnpm vitehub link
pnpm vitehub link --host cloudflare --account <id> --create
pnpm vitehub link --host vercel
pnpm vitehub unlink --host vercel
pnpm vitehub unlink
```

- `--host`: `cloudflare`, `vercel`, `netlify`, or `deno`. The default is the host that `vitehub status` reports.
- `--project`: the project name on the host. The default is the `name` of `vitehub({ name })`, else the package.json name, in the same form that the build uses.
- `--account`: the Cloudflare account id, the Vercel team id, the Netlify team slug, or the Deno Deploy organization.
- `--create`: create the project on Cloudflare, Vercel, or Netlify when the host does not have it. Without it, a missing project exits with `3`. Create Deno apps separately in Deno Deploy before linking them; a missing Deno app exits with `3` even with `--create`.
- `--default`: make this host the target that `vitehub deploy` uses without `--host`. The first linked host is the default.

The credentials come from environment variables first, then from the host CLI login: `CLOUDFLARE_API_TOKEN` or a Wrangler login, `VERCEL_TOKEN` and `VERCEL_TEAM_ID`, `NETLIFY_AUTH_TOKEN`. For Cloudflare, install Wrangler in the project (for example, `pnpm add -D wrangler`) and run `pnpm exec wrangler login`, or make `wrangler` available on `PATH`. A login made only through a cached `npx` or `pnpm dlx` invocation needs that installation before ViteHub can discover it.

With only a saved `vercel login`, `link` without `--create` saves the project name without checking it on Vercel (`verified: false`). If the same project already has a verified link, ViteHub keeps that link unless you pass a different `--account`. `vitehub deploy` uses the login, and `vitehub status` shows the credentials as `host-cli`. Set `VERCEL_TOKEN` to use `link --create`, check the link, list deployments, provision, or show the `live` status. ViteHub never stores or prints a token.

The command looks up the project through the host API: a Worker on Cloudflare, a project on Vercel, a site on Netlify. On Deno, the command runs `deno deploy apps get` when `DENO_DEPLOY_TOKEN` and the organization (`--account` or `DENO_DEPLOY_ORG`) are set, and saves the verified organization. Without them, the link keeps the name with `verified: false`. The link is in `.vitehub/link.json`, with one target for each host:

```json [.vitehub/link.json]
{
  "schemaVersion": 2,
  "default": "cloudflare",
  "targets": {
    "cloudflare": {
      "account": { "id": "023e105f4ecef8ad9ca31a8372d0c353" },
      "project": { "id": "e8f70fdbc8b1fb0b8ddb1af166186758", "name": "my-app" },
      "verified": true,
      "linkedAt": "2026-11-05T12:00:00.000Z"
    },
    "vercel": {
      "account": { "id": "team_a1b2c3d4e5f6g7h8i9j0" },
      "project": { "id": "prj_12HKQaOmR5t5Uy6vdcQsNIiZgHGB", "name": "my-app" },
      "verified": true,
      "linkedAt": "2026-11-06T09:00:00.000Z"
    }
  }
}
```

`vitehub link --host <host>` adds the target of that host, or replaces it, and keeps the other targets. A file with `schemaVersion: 1` from an older CLI holds one host link. The CLI reads it as one target that is also the default, and the next write saves version 2.

Resources such as D1 databases, KV namespaces, R2 buckets, and libSQL databases are separate on each host. A second host starts with its own empty data. `link` and `deploy` print this once, when they add a second host.

The file holds no secret, but it is local to your machine. `link` and successful non-temporary deploys add missing ignore rules for `.vitehub` and the host CLI folder, such as `.wrangler` or `.vercel`. They update an existing `.gitignore` but do not create one. `vitehub status` shows the targets in `targets`, the default host in `default`, the target that deploy uses in `link`, and where its credentials come from in `credentials`. `vitehub unlink` removes the file, and `vitehub unlink --host <host>` removes one target. Neither changes the project on the host. When the default target goes and one target stays, that one becomes the default.

### `SETUP_LINK_HOST_UNSUPPORTED`

The host is `node`, a self-hosted server, which has no project to link. Pass `--host`, or set `host` in `vitehub()`. The command exits with `3`.

### `SETUP_LINK_HOST_REQUIRED`

The project links several hosts and none is the default, so `vitehub deploy` or `vitehub deployments` does not know which one to use. Pass `--host <host>`, or run `vitehub link --host <host> --default`. The command exits with `2` and lists the hosts in `missing[0].choices`.

### `SETUP_LINK_CREDENTIALS_MISSING`

No token was found in the environment or in the host CLI login. Run the login command or set the environment variable that the `fix` names. The command exits with `2` and lists the variables in `missing`.

### `SETUP_LINK_ACCOUNT_REQUIRED`

The Cloudflare token has access to more than one account, or to none. The command exits with `2` and lists the accounts in `missing[0].choices`. Run it again with `--account <id>`.

### `SETUP_LINK_NAME_REQUIRED`

The project name is not known, for example because `vitehub({ name })` is an expression. Pass `--project <name>`. The command exits with `2`.

### `SETUP_LINK_PROJECT_NOT_FOUND`

The host has no project with that name. Run the command in `rerun`, which adds `--create`, or pass `--project` with the name of a project that exists. On Deno, create the app in Deno Deploy first and then link it. The command exits with `3`.

## Deploy from your machine

`vitehub deploy` creates the missing resources of the app on one host target, builds the app for that host, then runs the deploy that the build wrote. It runs on your machine with your host login. It does not add a CI workflow.

```bash [Terminal]
pnpm vitehub deploy
pnpm vitehub deploy --host vercel
pnpm vitehub deploy --preview
pnpm vitehub deploy --push-env
pnpm vitehub deploy --temporary --yes --json
```

- `--host`: `cloudflare`, `vercel`, `netlify`, or `deno`. Without it, the command uses the default target of `.vitehub/link.json`, else the only target, else the host that `vitehub status` reports. With several targets and no default, it exits with `SETUP_LINK_HOST_REQUIRED`.
- `--preview`: a preview deploy instead of production. Deno has none. A preview does not push the checkout folders of `vitehub.lock`.
- `--allow-shared <resource>`: accept writes to one shared or unverified resource in a preview. Repeat for each resource.
- `--push-env`: set every env value that is available locally on the host, also the names that the host has. See [Check Env before a deploy](#check-env-before-a-deploy).
- `--no-build`: deploy the build output that is there.
- `--no-provision`: do not create the missing host resources first.
- `--no-push`: do not check or push the checkout folders of `vitehub.lock`.
- `--no-check`: do not request the `deploy.check` paths after the deploy. See [Check the deployed app](#check-the-deployed-app).
- `--no-index-now`: do not send the sitemap URLs to IndexNow.
- `--no-console`: do not link the app in the Console. See [Link the app in the Console](#link-the-app-in-the-console).
- `--temporary`: deploy without an account. Only Cloudflare and Vercel have it, and only when no credentials are found.
- `--yes`: deploy and create resources without the questions, and generate a missing `VITEHUB_SECRET`. Without a terminal, the command needs it and exits with `2` and a `rerun`.

The build runs with `VITEHUB_HOST=<host>` and `VITEHUB_HOST_SOURCE=cli`, so it uses the preset of that host even when `vitehub()` sets another `host`. A `nitro.preset`, `NITRO_PRESET`, or `SERVER_PRESET` for another host still fails the build. With `--no-build`, the build output must be for the same host.

A preview skips provisioning. Before it sets environment variables or uploads code, the CLI checks the write targets in the build. With `--json`, see `previewResources`. Each entry gives the resource name, its status and the reason.

- `shared` means the target can be used by production and previews, such as a site-wide Netlify Blob store or a Worker version with the same bindings as production. Wrangler's `preview_database_id`, `preview_id` and `preview_bucket_name` fields do not isolate that version.
- `separate` means the store is scoped to a Netlify deploy, or the selected `CLOUDFLARE_ENV` uses an existing D1, KV, R2 or Queue binding that differs from the top-level and production targets in the build. This comparison uses the generated configuration. It does not inspect the live Worker.
- `unverified` means the CLI cannot establish separation. For example, a Vercel Blob store can connect to both stages, and a separate native R2 binding does not isolate signed uploads. The CLI checks Worker bindings and the resource metadata in `deployment.json`; it cannot see writes in custom code. Rebuild older Netlify output to record Blob store scope.

On Cloudflare, previews use `wrangler versions upload --no-experimental-provision`. Previews with Containers are rejected before upload because Wrangler can create a Container app independently of that flag. Consent to shared writes does not bypass this restriction.

Shared and unverified targets stop the preview with `SETUP_DEPLOY_PREVIEW_RESOURCES` and exit code 3, even with `--yes` or `--no-provision`. Configure separate resources and rebuild. To accept the risk for specific resources, use the names the CLI prints.

```bash [Terminal]
pnpm vitehub deploy --preview --allow-shared d1:DB --allow-shared kv:CACHE
```

The command runs each host CLI with an argument array and no shell. It runs only the deploy command that ViteHub's build writes, and refuses any other command.

| Host | Deploy |
| --- | --- |
| Cloudflare | `wrangler deploy --config ./server/wrangler.json` from `commands.deploy` in `.output/nitro.json`, with `--tag` and `--message` for the commit, and `--secrets-file` when deploy sets env values. A ViteHub-managed D1 binding without `database_id` stops the deploy with [`SETUP_DEPLOY_D1_DATABASE_ID_MISSING`](/docs/cli/diagnostics/setup_deploy_d1_database_id_missing) before Wrangler runs. On production deploys, Wrangler can still resolve project-owned bindings by name. With `database.migrateOnDeploy`, deploy first runs `wrangler d1 migrations apply <binding> --remote` for each D1 binding and stops when one fails. Without it, deploy reads the migrations table with `wrangler d1 execute --remote` and stops with [`SETUP_DEPLOY_D1_MIGRATIONS_PENDING`](/docs/cli/diagnostics/setup_deploy_d1_migrations_pending) when the build has a migration that the table does not list. `--preview` requires IDs for both kinds of binding, runs `wrangler versions upload`, and applies no migrations. A Worker with `federated_credentials` or `oidc_tokens` bindings gets no Version URL, so for it `--preview` runs `wrangler preview` when the `previews` block of the Wrangler config declares each of those bindings by name, and stops with `SETUP_DEPLOY_PREVIEW_OIDC_BINDINGS` and the missing names when it does not. Deploy passes `--ignore-base-config`, so a new Preview takes no bindings or secrets from the Previews Base configuration in the Cloudflare dashboard. A Preview that already exists keeps what it started with. The Preview binds what `previews` declares, so deploy compares those bindings with the production ones, and ViteHub copies its build vars into `previews.vars`. |
| Vercel | `vercel deploy --prebuilt --prod --project <name>`, with `--meta vitehubCommit=<sha>` |
| Netlify | `netlify deploy --no-build --dir dist --prod`, with `--message` for the commit |
| Deno | `node .output/deploy.mjs` with `DENO_DEPLOY_ORG` and `DENO_DEPLOY_APP` |

The credentials are the ones that `vitehub link` reads, and the host CLIs read them from the environment. Vercel deploys also accept a saved `vercel login` session, checked with `vercel whoami`, without requiring `VERCEL_TOKEN`. Deno uses the saved organization from the link, or `DENO_DEPLOY_ORG` if the link has none.

For Cloudflare's read-only migration check, the API token needs at least the account's **D1 Read** permission (**D1 Write** also works). This applies even with `--no-provision` and an existing D1 database ID.

A temporary deploy has no account. The command prints the claim link: claim a Cloudflare Worker within 60 minutes. `--json` returns it in `temporary.claimUrl`. Do not share the claim link.

After a first deploy to a host, `.vitehub/link.json` gets the target of that host with `verified: false`, so `vitehub status` finds it, and keeps the other targets. Run `vitehub link --host <host>` to verify it.

Unless you use `--temporary`, the link wins over the name of the build. When the names differ, deploy prints both names and uses the linked project. To deploy to the new name, run `vitehub link --host <host> --project <name> --account <account> --create`, then deploy again. For `<account>`, use the Cloudflare account ID, Vercel team ID, or Netlify team slug that you want to deploy to. On Deno, create the app in Deno Deploy first, then run `vitehub link --host deno --project <name> --account <organization>` and deploy again.

### Create the host resources

On Cloudflare and Vercel, the deploy runs the [provision](/docs/development/provisioning) plan of the host before the build. It creates the missing D1 databases, KV namespaces, R2 buckets, Queues, and Vercel Blob stores of the app, and records their ids in `.vitehub/provision.json`. The build binds those ids. A second deploy finds the resources and creates nothing. The order is provision, build, D1 migrations, deploy.

```txt [vitehub deploy]
Provision on cloudflare:
create	cloudflare-d1	my-app
Create or change 1 resource on cloudflare? [y/N] y
Provisioned 1 resource on cloudflare. Ids are in .vitehub/provision.json.
```

- Provision uses the credentials of the deploy: environment variables first, then a `wrangler login`. A Cloudflare login with several accounts needs `CLOUDFLARE_ACCOUNT_ID`, or the account of the link.
- Vercel deploy uses the same project for provisioning, Env checks, and upload. It uses the `vitehub link` for Vercel, then `VERCEL_PROJECT_ID`, then the `.vercel/project.json` of `vercel link`. If the ViteHub link has only a name and the folder link matches the name and any specified team, ViteHub uses the folder link's project id. Vercel Blob needs a project id and `VERCEL_TOKEN`. If the id is still missing, run `vitehub link --host vercel` with the token to store it. A saved `vercel login` can deploy but cannot create resources.
- When a step cannot check its resources, the deploy stops before it builds or deploys, with `SETUP_DEPLOY_PROVISION_UNCHECKED`.
- The deploy asks before it creates or changes a resource. `--yes` skips the question. Preview and temporary deploys skip provisioning.
- `--json` returns the result in `provision`: `changed` lists what the deploy created or changed, and `ids` the ids of the host resources. It is missing when the app declares no host resource, or with `--no-provision`.

```json [vitehub deploy --json]
{
  "schemaVersion": 1,
  "host": "cloudflare",
  "url": "https://my-app.example.workers.dev",
  "provision": {
    "changed": [{ "status": "create", "kind": "cloudflare-d1", "name": "my-app", "step": "database:cloudflare-d1" }],
    "ids": { "d1": { "DB": "8f3c..." } }
  }
}
```

### Check Env before a deploy

::copy-prompt
Identify the deploy host and stage, build the app, and list local values the deploy rules require, including existing Cloudflare Worker secrets; use `vitehub env diff` only for linked targets and ask me to enter secrets locally, not in chat. Follow https://vitehub.dev/docs/cli/project#check-env-before-a-deploy
::

After provisioning and the build, before migrations, env writes, or publishing code, deploy checks the env names that the build wrote to `deployment.json`. The stage picks the local values and the host environment:

| Command | Stage | Local values | Host environment |
| --- | --- | --- | --- |
| `vitehub deploy` | `production` | The shell, then `.env.production.local`, `.env.production`, `.env.local`, `.env` | Production |
| Preview (`vitehub deploy --preview`) | `preview` | The shell, then `.env.preview.local`, `.env.preview`, `.env.local`, `.env` | Preview. Cloudflare re-supplies this stage’s local secrets with each version. |

1. Deploy reads the names that the host has, as `vitehub env diff` does. It reads them only when the build lists env names.
2. Each required name must be on the host or have a local value. When one has neither, nothing is deployed and the command exits with `SETUP_DEPLOY_ENV_MISSING`.
3. Deploy sets each name that the host lacks from its local value. `--push-env` also replaces the names that the host has. It uses the same rules as `vitehub env push`: it reads the env files in the recorded `envDir`, refuses a secret from a file that git tracks or does not ignore, never deletes a host variable, and prints names, never values.
4. An optional name that is on neither prints one warning line.

Cloudflare always uploads this stage's local values, including names already on the host, because Wrangler inherits omitted secrets from the latest uploaded version, which may be a preview. Every existing Worker secret (including undeclared and optional names) must have a local value for this stage. Otherwise deploy stops with `SETUP_DEPLOY_ENV_STAGE_UNSAFE`; set the listed names in the shell or a stage env file that git ignores. Secrets are never read back from Cloudflare. The exception is the `VITEHUB_CONSOLE_KEY_<NAME>` of a Console link: after a `vitehub login`, deploy gets that public key from the Console. See [Link the app in the Console](#link-the-app-in-the-console).

On Cloudflare, deploy writes the stage values to a temporary JSON file with mode 600 and passes it to `wrangler deploy --secrets-file`, or to `wrangler versions upload` for `--preview`, so the values arrive with the new version. It does not use `wrangler secret put` for these values because that would roll the old code out with the new values. The file is deleted when the deploy ends. It is JSON because Wrangler's dotenv mode expands `$VAR` and lets the shell override file values. On Vercel, Netlify, and Deno, deploy sets the values with the host env CLI just before the deploy.

A new project has no variables on the host, so every required name needs a local value. Cloudflare creates the Worker with the uploaded secrets. On Vercel, deploy uses a matching Vercel folder link or looks for the project by name when it has no project id. If the project is missing, a production deploy creates it, checks its variables, and sets the missing values before uploading code. Deploy to production once before you use `--preview` on Vercel. On Netlify, use `vitehub link --host netlify --create` for a new site. On Deno, create the app in Deno Deploy and run `vitehub link --host deno`. Without the required link, deploy exits with `SETUP_DEPLOY_ENV_NOT_LINKED`.

When the build lists `VITEHUB_SECRET` as required and neither the host nor a local value has it, deploy asks to generate one. `--yes` generates it without the question. Deploy saves it in `.env.production.local` (`.env.preview.local` with `--preview`) in the `envDir`, sets it on the host, and prints only that it did. The next deploy from the same folder reads it from that file. In a Git repository, the file must be ignored and untracked. Deploy refuses to write through a symlink or hard link and sets the file permissions to mode 600 on Unix before writing the secret. With `envDir: false`, deploy generates nothing and asks you to set `VITEHUB_SECRET`.

`--json` returns the check in `env`, with names only:

```json
{
  "schemaVersion": 1,
  "env": {
    "stage": "production",
    "checked": ["VITEHUB_SECRET", "API_KEY", "SENTRY_DSN"],
    "missing": [{ "names": ["SENTRY_DSN"], "path": "env.server.sentryDsn", "secret": false }],
    "pushed": ["VITEHUB_SECRET", "API_KEY"],
    "generated": ["VITEHUB_SECRET"]
  }
}
```

`missing` lists the optional names without a value. `pushed` lists the names that deploy set.

### Push the checkout folders

When `vitehub.lock` has checkout folders, a production deploy also pushes them, as `vitehub push` does. The project must install `@vite-hub/workspace` or `vite-hub`, which read the lock. Without a lock or a checkout, the deploy does not push. Without that package, it does not push and prints one warning when the lock has checkout folders.

1. After the deploy question and before the build, the command checks each folder for conflicts, pulls remote changes, and checks for conflicts again. The build uses the pulled files. A declined question loads no project code. A file with unresolved conflicts stops the deploy with `SETUP_DEPLOY_CHECKOUT_CONFLICT`. A failed pull stops it before the build or deploy. An installed package that does not load stops it with `SETUP_DEPLOY_CHECKOUT_MODULE_FAILED`.
2. After the deploy, it pushes each folder to the app that `remote` of its lock entry names. A folder without `remote` goes to the dev server, as with `vitehub push`.
3. The push pulls again, so it can change `vitehub.lock` and files in the folders. The command lists the files changed by both pulls and the push. Commit them.

A `--preview` deploy does not push, so a preview never writes the shared Workspace ref. `--json` returns the push in `checkouts`:

```json [vitehub deploy --json]
{
  "schemaVersion": 1,
  "host": "cloudflare",
  "url": "https://my-app.example.workers.dev",
  "checkouts": {
    "results": [{ "workspace": "docs", "ref": "main", "revision": "r3", "pushed": ["guide.md"], "pull": { "ref": "main", "from": "r1", "head": "r2", "files": [{ "path": "news.md", "action": "added" }] } }],
    "changed": ["vitehub.lock", "content/news.md"]
  }
}
```

### Check the deployed app

Set `deploy.check` in `vitehub()` to the paths that must work after each deploy. With `health`, deploy checks the health route first.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ["vite-hub/nuxt"],
  vitehub: {
    health: true,
    deploy: { check: ["/", "/api/products"] },
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from "vite"
import { vitehub } from "vite-hub"

export default defineConfig({
  plugins: [vitehub({
    health: true,
    deploy: { check: ["/", "/api/products"] },
  })],
})
```
:::
::

After the upload, deploy requests each path on the deployed URL. A path must answer with a `2xx` status, after redirects. Deploy tries each path 4 times in 7 seconds, because a new version can take a few seconds to reach every location.

On Cloudflare, the deployed URL is the `workers.dev` URL. Without a `workers.dev` URL (`workers_dev: false`, or `routes` without `workers_dev`), it is the first custom domain, such as `https://example.com`, and then the first route with one host and the path `/*`, such as `example.com/*` or `https://example.com/*`. A Worker whose routes all have a wildcard host or a narrower path, such as `*.example.com/*` or `example.com/api/*`, has no URL to request: deploy skips the checks and IndexNow, prints a warning, and exits with `0`. `--json` then has no `url`, `checks`, or `indexNow`.

```txt [vitehub deploy]
Deployed my-app to cloudflare: https://my-app.example.workers.dev
Version: 6b1f2c84-0d3e-4a52-9a77-3c1e5f0b2d19
Checked /_vitehub/health: 200
Checked /: 200
Checked /api/products: 200
```

When a path fails, the new version already serves production. Deploy exits with `1` and `SETUP_DEPLOY_CHECK_FAILED`, and prints the command that puts the deployment that it replaced back on production. It does not run that command for you. It does not push the checkout folders and does not send URLs to IndexNow.

| Host | Rollback |
| --- | --- |
| Cloudflare | `npx wrangler rollback <version-id> --name <worker> --yes` |
| Vercel | `npx vercel rollback <deployment-id> --yes` |
| Netlify | `npx netlify api restoreSiteDeploy --data '{"deploy_id":"<id>","site_id":"<site>"}'` |
| Deno | No CLI command. Promote the revision that the error names in the Deno Deploy dashboard. |

Deploy reads the deployment that serves production before it uploads, with the credentials of the deploy. It needs a link in `.vitehub/link.json`. On a first deploy, or with a saved `vercel login` and no `VERCEL_TOKEN`, the error says that the previous deployment is not known: run `vitehub deployments` to find it. A failed `--preview` check does not change production, so it prints no rollback.

`--json` returns the checks in `checks`, and on a failure the rollback in `rollback`:

```json [vitehub deploy --json]
{
  "schemaVersion": 1,
  "host": "cloudflare",
  "url": "https://my-app.example.workers.dev",
  "checks": [
    { "path": "/_vitehub/health", "url": "https://my-app.example.workers.dev/_vitehub/health", "ok": false, "status": 503 }
  ],
  "rollback": {
    "previous": { "deploymentId": "182bd5e5-6e1a-4fe4-a799-aa6d9a6ab26e", "version": "bcf48806-b317-4351-9ee7-36e7d557d4de" },
    "command": "npx wrangler rollback bcf48806-b317-4351-9ee7-36e7d557d4de --name my-app --yes"
  },
  "error": { "code": "SETUP_DEPLOY_CHECK_FAILED" }
}
```

### Tell search engines about new pages

`deploy: { indexNow: true }` sends the URLs of your sitemap to [IndexNow](https://www.indexnow.org) after each production deploy that passes its checks. Bing, Yandex, Seznam, Naver, and Yep then crawl the pages again. It needs a string `publicUrl`, and a `/sitemap.xml` on that site: [`seo: { sitemap: true }`](/docs/hosts/sitemap) serves one.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ["vite-hub/nuxt"],
  vitehub: {
    publicUrl: "https://shop.example.com",
    deploy: { indexNow: true },
  },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from "vite"
import { vitehub } from "vite-hub"

export default defineConfig({
  plugins: [vitehub({
    publicUrl: "https://shop.example.com",
    deploy: { indexNow: true },
  })],
})
```
:::
::

- The build serves the IndexNow key at `/<key>.txt`. The key comes from `publicUrl`, so each build serves the same key and you keep no file. The key is public: it only lets a sender submit URLs of your site.
- Deploy reads `<publicUrl>/sitemap.xml`, and the sitemaps of a sitemap index on the same site. It sends each URL of the site once, at most 10,000 in one request.
- A failed submission prints one line and does not fail the deploy. `--json` returns `indexNow: { submitted, status }`, or `indexNow: { error }`.
- A `--preview` or `--temporary` deploy sends nothing. `--no-index-now` skips it for one deploy.

### Link the app in the Console

With `console: true` in `vitehub()` and a [`vitehub login`](#sign-in-to-a-console), a production deploy links the app in that Console. You do not copy a key by hand.

1. After the host deploy, it links the production URL in the team of the login, as [`vitehub apps link`](#link-an-app-to-a-console) does. Deploy skips linking if Vercel does not report a production alias. If the installed key is for an old URL, deploy keeps the record and asks you to link the new URL and set its key.
2. When the host lacks the `VITEHUB_CONSOLE_KEY_<NAME>` of the link, deploy sets it. On Cloudflare it is a Worker secret, and the Worker reads it at once. Vercel, Netlify, and Deno read a new variable only on the next deploy, so deploy deploys a second time.
3. It checks that the app answers a signed request of the Console, as [`vitehub apps check`](#link-an-app-to-a-console) does, and prints the Console page of the app.

```txt [vitehub deploy]
Deployed my-app to cloudflare: https://my-app.example.workers.dev
Linked the app in https://console.vitehub.dev as 9f3c2a1e-4b7d-4c1a-8e2f-0a1b2c3d4e5f.
Set VITEHUB_CONSOLE_KEY_CONSOLE_9F3C2A1E on the host.
Console: https://console.vitehub.dev/open?project=https%3A%2F%2Fmy-app.example.workers.dev
```

- A second deploy finds the link and sets nothing. On Cloudflare, it re-supplies the key from the Console with each version.
- `--json` returns `console: { console, app, url, created, keySet, linked }`, and `problem` when the app did not answer.
- Without a login, deploy works as before: the key must be on the host or in a local value. Deploy from CI with `VITEHUB_CONSOLE_TOKEN` and `VITEHUB_CONSOLE_URL` to link there too.
- When the Console fails, deploy prints a warning and skips linking. If Cloudflare already has the key, deploy still needs its public value to keep production and preview separate. Copy the value from the existing link into the shell or an untracked `.env.production` file until the Console is available again.
- Only owners and admins of the team link apps. A `--preview` or `--temporary` deploy links nothing.

### `SETUP_DEPLOY_CHECK_FAILED`

The app is deployed, and it serves production, but a `deploy.check` path did not answer with a `2xx` status. The `why` lists each failed path with its status or error. Run the rollback command in the `fix`, then fix the app and deploy again. `rollback` has the previous deployment. Pass `--no-check` only when the check itself is wrong. The command exits with `1`.

### `SETUP_DEPLOY_HOST_UNSUPPORTED`

`vitehub deploy` exits with `3` when the host is `node` or when it cannot determine the host from the project config.

- **Node:** A production build writes `.output/Dockerfile` by default. Build the image with `docker build -t <name> .output`, then start the container with `docker run` as shown in the Dockerfile. Or run `node .output/server/index.mjs` directly. Once the server is reachable at its public URL, run `vitehub apps link <url>` to link the app in the Console. To use `vitehub deploy` instead, set `host` in `vitehub()` to `cloudflare`, `vercel`, `netlify`, or `deno`.
- **Unresolved host:** Run `vitehub deploy --host <host>` with your intended provider: `cloudflare`, `vercel`, `netlify`, or `deno`.

### `SETUP_DEPLOY_CREDENTIALS_MISSING`

No token was found. Run the login command or set the variable that the `fix` names. On Cloudflare and Vercel, `rerun` is a temporary deploy that needs no account. The command exits with `2`.

### `SETUP_DEPLOY_TEMPORARY_UNSUPPORTED`

The host has no temporary deploy, `--preview` was passed, credentials were found, or the Vercel CLI refuses it (in CI, or in a folder with `.vercel/project.json`). The command exits with `3`.

### `SETUP_DEPLOY_PREVIEW_UNSUPPORTED`

The Deno deploy that the build writes always goes to production. The command exits with `3`.

### `SETUP_DEPLOY_ORG_REQUIRED`

Set `DENO_DEPLOY_ORG`, or run `vitehub link --host deno --account <org>`. The command exits with `2`.

### `SETUP_DEPLOY_BUILD_FAILED`

The build script failed, or package.json has no `build` script. The command exits with `1`.

### `SETUP_DEPLOY_OUTPUT_MISSING`

The build output has no `deployment.json` or no deploy command for the host. Build again. The command exits with `1`.

### `SETUP_DEPLOY_HOST_MISMATCH`

The build output is for another host than the deploy target, for example after `--no-build` with an output of an earlier build. Deploy again without `--no-build`. The command exits with `3`.

### `SETUP_DEPLOY_COMMAND_REJECTED`

The deploy command in the build output is not the one that ViteHub writes, so the command does not run it. The command exits with `1`.

### `SETUP_DEPLOY_FAILED`

A host CLI exited with an error. The reason shows its last lines. The command exits with `1`.

### `SETUP_DEPLOY_PROVISION_UNCHECKED`

A Provision Step could not read the host resources, so the deploy created, built, and deployed nothing. The reason names what is missing, such as `CLOUDFLARE_ACCOUNT_ID` for a `wrangler login` with several accounts, or `VERCEL_TOKEN` for a saved `vercel login`. `rerun` deploys with `--no-provision`. The command exits with `2`.

### `SETUP_DEPLOY_PROVISION_NEEDS_BUILD`

The deploy must create or change resources, but `--no-build` would deploy an output that was built without their ids. Nothing was created or deployed. Deploy again without `--no-build`. The command exits with `3`.

### `SETUP_DEPLOY_CHECKOUT_CONFLICT`

A checkout folder of `vitehub.lock` has a file with conflict markers or an open binary conflict. Nothing was built or deployed. Remove the markers, or run `vitehub resolve` for a binary file, then deploy again. `--no-push` deploys without the push. The command exits with `1`.

### `SETUP_DEPLOY_CHECKOUT_MODULE_FAILED`

The project installs `@vite-hub/workspace/checkout` or `vite-hub/workspace/checkout`, but the module does not load: it has a syntax error, a missing dependency, an error when it starts, or no `localCheckoutStatus` and `pushWorkspaces` exports. Nothing was built or deployed. Reinstall the dependencies and use the same version of the Workspace package as the CLI. `--no-push` deploys without the push. The command exits with `1`.

### `SETUP_DEPLOY_ENV_MISSING`

A required env name is on neither the host nor a local value for the stage. Nothing was deployed. Run `vitehub env push --host <host>`, set the name in the host dashboard, or set it in the shell or `.env.<stage>`. On a first deploy, every required name needs a local value. For `VITEHUB_CONSOLE_KEY_*`, run `vitehub login`, and deploy sets it. `missing` lists the names, and `env` the check. The command exits with `2`.

### `SETUP_DEPLOY_ENV_NOT_LINKED`

Deploy has values to set, but the Netlify or Deno project is not linked, so it cannot set them before the first deploy. Nothing was deployed. On Netlify, run `vitehub link --host netlify --create`. On Deno, create the app in Deno Deploy if needed, then run `vitehub link --host deno`. Deploy again after linking. The command exits with `2`.

### `SETUP_DEPLOY_PUSH_FAILED`

The app is deployed, but the Workspace push failed. `checkouts.error` has the code, message, and fix of the push. Fix the cause and run `vitehub push`. Do not deploy again. The command exits with `1`.

## Sign in to a Console

`vitehub login` signs the CLI in to a ViteHub Console with the device flow of RFC 8628. It needs no project.

```bash [Terminal]
vitehub login                                         # console.vitehub.dev
vitehub login --console https://console.example.com   # a self-hosted Console
vitehub login --no-open                               # print the address, do not open the browser
```

```txt [Output]
Open https://console.vitehub.dev/device and enter the code WDJB-MJHT
Or open https://console.vitehub.dev/device?user_code=WDJBMJHT
Waiting for approval...
Signed in to https://console.vitehub.dev as Ada (ada@example.com) in team Acme.
The key works on every team that you are in, and team Acme is its default. Put --team <id|slug> before the command to act on another. Revoke the key in the Console if it leaks.
The API key expires on 13 Feb 2027. Saved in /home/ada/.config/vitehub/credentials.json.

Next, paste this into your coding agent:
  Set up ViteHub for me on https://console.vitehub.dev. Fetch https://vitehub.dev/docs/console/agent-setup.md and follow it.
```

1. The CLI asks the Console for a code, prints it with the `/device` address, and opens the page with the code filled in. It opens no browser with `--no-open`, with `--json`, or without a terminal.
2. In the browser, you sign in, check the machine name and the code, choose a team, and click **Approve** or **Deny**.
3. The CLI gets an account-wide API key, valid for 90 days. It acts on every team that you are a member of, and the team that you chose is its default. The Console keeps only a SHA-256 hash of the key, and the CLI never prints it.
4. After **Approve**, the page shows **Device Authorized** and an **Onboard Your Agent** button. It copies the same prompt that the CLI prints. See [Set up ViteHub with your agent](/docs/console/agent-setup).

The CLI saves the key in `$XDG_CONFIG_HOME/vitehub/credentials.json`, else `~/.config/vitehub/credentials.json`, with mode `600`, one entry for each Console origin. Console commands use `--console` where supported, else `VITEHUB_CONSOLE_URL`, else a literal `console.url` in the ViteHub options of the app in the current folder. If none is set, `vitehub login` uses `https://console.vitehub.dev`. Other commands use the only saved Console if there is one, else `https://console.vitehub.dev`. `vitehub deploy` does not accept `--console`; use `--no-console` to skip linking. Plain `http://` works only for `localhost`.

- `vitehub whoami` shows the person, whether the key is account-wide, the team that the call acts on and whether you chose it, the role in that team, and the projects of the key. `--json` prints the answer of the Console in `output`, where `expiresAt` is a number in milliseconds.
- `vitehub logout` revokes the key on the Console and removes it from the file.
- In CI, set `VITEHUB_CONSOLE_TOKEN` to an API key from **Account settings** > **API keys** in the Console. The token wins over a saved key only for its Console: `--console` where supported, else `VITEHUB_CONSOLE_URL`, else `https://console.vitehub.dev`. App config can select a saved login, but cannot change where the CLI sends the token.

The key of `vitehub login` is account-wide: it acts on every team that you are in. [Choose the team](#choose-the-team-of-a-console-call) of each call with `--team`. A key made in the Console acts on one team.

### `CLI_CONSOLE_LOGIN_FAILED`

The device flow did not finish: the Console did not answer, the person denied the code, or the code expired after 15 minutes. Run `vitehub login` again.

### `CLI_CONSOLE_SIGNED_OUT`

The CLI has no valid key for the Console: there is no saved key, or the Console answered `401` because the key expired or was revoked. Run `vitehub login` for that Console, or set `VITEHUB_CONSOLE_TOKEN` and name its Console with `VITEHUB_CONSOLE_URL` if it is self-hosted.

## Choose the team of a Console call

The key of `vitehub login` is account-wide. Each call acts on one team, and the key does not freeze your role: the Console reads your role in that team on every call, so a change of role applies to the key at once.

- Put `--team <id|slug>` before the command to choose the Console team. After the command, `--team` stays an operation input if the command defines it. `VITEHUB_CONSOLE_TEAM` selects the Console team for every call in a shell or a CI job. The leading flag wins.
- Without either, the call acts on the default team of the key: the team that you chose when you approved the code. `vitehub teams list` marks it in the `default` column, and `vitehub whoami` names the team that the call acts on.
- You must be a member of the team. A team that you are not in gets the same answer as a team that does not exist.
- If you left the default team, name a team with `--team`.
- Commands that do not call the Console ignore `--team`.

```bash [Terminal]
vitehub teams list                     # ids and slugs of your teams
vitehub --team beta apps list          # the apps of team Beta
vitehub --team beta apps link https://docs.example.com
```

A key made in the Console (**Account settings** > **API keys**) acts as you in one team only. The Console refuses `--team` for another team with that key. Make an account-wide key with `vitehub login`. A key made in the Console can name some projects of the team: it then opens only those and cannot link or unlink projects. A key of the CLI login keeps such a limit too, when it has one.

::warning
A leaked login key reaches every team that you are in, with your role in each. Revoke it in **Account settings** > **API keys**, or run `vitehub logout`. It expires after 90 days. Deleting its default team deletes the key. For CI, make a key in the Console, so that it reaches one team.
::

## List your teams

`vitehub teams list` lists the teams that you are a member of in the Console, with your roles. It matches the `list_teams` tool of the Console MCP. The `default` column marks the team that a call acts on when you name none: the team of your Console key. A key from `vitehub login` acts on any team in the list when you pass `--team <id|slug>`. A key made in the Console acts only on its own team. With `--json`, the default team has `default: true` in `output`.

```bash [Terminal]
vitehub teams list
```

```txt [Output]
id         name  slug  roles   default
team_a1b2  Acme  acme  owner   yes
```

## Link an app to a Console

`vitehub apps` lists, links, checks, and archives the apps of your team in the Console, with the key of `vitehub login`. It needs no project. The commands cover the same tasks as the Console MCP tools. With `--json` or in a pipe, they print the [result document](/docs/cli/inspect#result-document), not an MCP tool response.

| CLI | Console MCP tool |
| --- | --- |
| `vitehub apps list` | `list_apps` |
| `vitehub apps link <url> [--label <name>] [--kind site]` | `link_app` |
| `vitehub apps check <id>` | `check_app` |
| `vitehub apps archive <id>` | `archive_app` |

```bash [Terminal]
vitehub apps link https://app.example.com --label Docs
```

```txt [Output]
Linked Docs (https://app.example.com) as a1b2c3d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d.
VITEHUB_CONSOLE_KEY_CONSOLE_A1B2C3D4=MCowBQYDK2VwAyEA...
Set VITEHUB_CONSOLE_KEY_CONSOLE_A1B2C3D4 in the environment of https://app.example.com and enable console: true in its vitehub config. On Node, also set publicUrl: "https://app.example.com" in that config. Deploy it, then run `vitehub apps check a1b2c3d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d --console https://console.vitehub.dev`.
```

On Node, `vitehub({ console: true, publicUrl: "https://app.example.com" })` sets the app's public origin for signed requests. Set the key, deploy the app, and run the printed `apps check` command. A successful check prints:

```txt [Output]
The app answers signed requests of https://console.vitehub.dev.
```

- A supported production `vitehub deploy` can link the app and set the key when `vitehub whoami` shows an owner or admin of the intended Console team. See [Link the app in the Console](#link-the-app-in-the-console). Use `apps link` for an app that you deploy another way.
- `apps link` of a URL that the team already linked prints the same link and key again, so you can run it on every deploy. Only owners and admins may link.
- The variable holds the public key of the link. It is not a secret, but set it as a secret on Cloudflare so that a deploy from the dashboard or `wrangler deploy` keeps it.
- `apps check` exits with `1` if the deployed app does not accept the Console's signed request.
- `apps archive` moves the app to [Trash](/docs/console/account/trash). The app keeps its key and its hosted comments, and `vitehub trash restore app <id>` brings it back. The CLI cannot delete an app forever. A signed-in person does that on the **Trash** page of the Console.

### `CLI_CONSOLE_REQUEST_FAILED`

The Console refused the request. The message has the Console's code, such as `CONSOLE_PROJECT_FORBIDDEN` for a member who is not an owner or admin, `CONSOLE_PROJECT_EXISTS` when the team linked the URL as a site, or `CONSOLE_PROJECT_IN_TRASH` when the URL is of an app in Trash. See [Trash operations](/docs/console/account/trash#error-codes) for the Trash codes. Run `vitehub whoami` to see the team and the role of the key.

### `CLI_CONSOLE_OUTDATED`

The Console does not serve the operation route under `/api/operations/`, or answers it in the format of an older version. In the second case the operation may have run, so check its result before you repeat a change. For a self-hosted Console, [upgrade the server first](/docs/console/self-host#upgrade) or keep using the older CLI. The older routes, such as `/api/whoami` and `/api/projects`, stay in place for older CLIs.

## Pull env values from a Console

A self-hosted Console can keep the env values of each app and stage when its operator turns them on. The hosted Console at console.vitehub.dev never stores values. `vitehub env pull --from console` writes the values of one stage to `.env.<stage>` with the key of `vitehub login`. It needs no project config.

```bash [Terminal]
vitehub env pull --from console                                # production of the only project of the key
vitehub env pull --from console --stage preview --project <id>
vitehub env pull --from console --yes                          # replace the file
```

```txt [Output]
Wrote 2 values of production to .env.production (mode 600): API_TOKEN, DATABASE_URL.
```

- Values retain literal dollar expressions, quotes and newlines when Vite loads the file. If dotenv cannot represent a value faithfully (such as a carriage return or a value containing every quote delimiter), the pull fails before writing the file.
- With `--yes`, the command replaces the file entry; it never writes through a symlink to another file.
- The command prints names, never values. The Console logs each value that it gives out, with the key and the person.
- You must be an owner or admin of the team. A member gets `CONSOLE_ENV_FORBIDDEN`.
- `--project` is needed when the key opens more than one project.
- In a git repository, git must ignore the file and must not track it. The command checks this before it calls the Console.

### `CLI_ENV_FILE_EXISTS`

`.env.<stage>` exists. Pass `--yes` to replace it. A replaced file gets mode `600`.

### `CLI_ENV_FILE_NOT_IGNORED`

git tracks `.env.<stage>`, or `.gitignore` does not cover it, so the values could be committed. Add `.env.*` to `.gitignore`, and run `git rm --cached .env.<stage>` for a tracked file.

### `CLI_ENV_PULL_FAILED`

The Console refused the pull. The message has the Console's code, such as `CONSOLE_ENV_VALUES_OFF` when the Console stores no values, or `CONSOLE_ENV_FORBIDDEN` for a member.

## List deployments

`vitehub deployments` reads the deployments of the linked project from the host each time. ViteHub keeps no local deploy log. It needs a host link in `.vitehub/link.json` (from `vitehub link` or a first `vitehub deploy`) and the credentials that `vitehub link` reads.

```bash [Terminal]
pnpm vitehub deployments
pnpm vitehub deployments --limit 20 --json
pnpm vitehub deployments --host vercel
```

Each deployment has `id`, `url`, `createdAt`, `state` (`ready`, `building`, `error`, `canceled`, or `unknown`), `target` (`production` or `preview`), `live` (true for the one that receives production traffic), `source` (`cli`, `git`, `dashboard`, `api`, or `unknown`), and `commit`. `commit.from` is `vitehub` for the marker that `vitehub deploy` writes, and `host` for the commit of a Git integration build. `--limit` is 1 to 100, and the default is 10. `--host` reads another target than the default.

```json [vitehub deployments --json]
{
  "schemaVersion": 1,
  "host": "cloudflare",
  "project": { "name": "my-app" },
  "deployments": [
    {
      "id": "182bd5e5-6e1a-4fe4-a799-aa6d9a6ab26e",
      "url": "https://my-app.example.workers.dev",
      "createdAt": "2026-11-05T18:11:19.117Z",
      "state": "ready",
      "target": "production",
      "live": true,
      "version": "bcf48806-b317-4351-9ee7-36e7d557d4de",
      "commit": { "sha": "4f2a9c0e8b7d6a5f4e3d2c1b0a9f8e7d6c5b4a39", "dirty": false, "from": "vitehub" },
      "source": "cli"
    }
  ]
}
```

| Host | Deployments | Live | Commit |
| --- | --- | --- | --- |
| Cloudflare | Workers API `.../workers/scripts/{name}/deployments` and `.../versions`. A version in no deployment is a preview. | The newest deployment | The `workers/message` annotation of the version |
| Vercel | `GET /v6/deployments?projectId=` | `targets.production` of the project | `meta.vitehubCommit`, else `meta.githubCommitSha` |
| Netlify | `GET /api/v1/sites/{site_id}/deploys` | `published_deploy` of the site | The deploy `title`, else `commit_ref` |
| Deno | `deno deploy deployments list --json` | `productionRevisionId` of `deno deploy apps get --json` | None. Deno Deploy keeps no deploy message. |

`vitehub status` adds a `live` field and a `live` line, such as `live  4f2a9c0 (3 commits behind)`. `behind` and `ahead` come from `git rev-list --left-right --count <sha>...HEAD` when the commit is in the local repository. Otherwise `live.unknownReason` is `commit-not-local`, `no-marker`, or `no-git`. `status` asks the host only when the project is linked and the credentials resolve, and gives credential discovery and deployment lookup a shared 5-second budget. When the host CLI login check, such as `vercel whoami` through `npx`, runs past that budget, `credentials` has `unknown: "timeout"` and the line says `unknown`: the login can still exist. Run `vitehub status` again, or set the token variable. It follows the host’s production pointer even when that deployment is older than the recent history page. When it cannot read the host, `live` is `null` and `liveReason` is `offline`, `not-linked`, `no-credentials`, `no-live-deployment`, `timeout`, or `host-error`. The exit code stays `0`. Pass `--offline` to skip host requests and credential CLI discovery; the credential summary then uses environment variables only.

### `SETUP_DEPLOYMENTS_NOT_LINKED`

The project has no host link, or no target for `--host`. Run `vitehub link`, or `vitehub link --host <host>`. The command exits with `2`.

### `SETUP_DEPLOYMENTS_CREDENTIALS_MISSING`

No token was found for the linked host. Run the login command or set the variable that the `fix` names. The command exits with `2`.

### `SETUP_DEPLOYMENTS_ACCOUNT_REQUIRED`

The Cloudflare account is not known. Set `CLOUDFLARE_ACCOUNT_ID`, or run `vitehub link --host cloudflare --account <id>`. The command exits with `2`.

### `SETUP_DEPLOYMENTS_PROJECT_ID_REQUIRED`

The Netlify link has no site id. Run `vitehub link --host netlify`. The command exits with `2`.
