# @vite-hub/cli

[![npm version](https://img.shields.io/npm/v/@vite-hub/cli)](https://npmx.dev/package/@vite-hub/cli)
[![npm downloads](https://img.shields.io/npm/dm/@vite-hub/cli)](https://npmx.dev/package/@vite-hub/cli)
[![license](https://img.shields.io/static/v1?label=license&message=Apache-2.0&color=blue)](https://github.com/vite-hub/vitehub/blob/main/LICENSE)
[![docs](https://img.shields.io/static/v1?label=docs&message=vitehub.dev&color=blue)](https://vitehub.dev/docs)

`@vite-hub/cli` runs the development commands contributed by a ViteHub project's active Vite plugins. It loads the local Vite or Nuxt config, combines their command namespaces, and adds the built-in `inspect` and `provision` namespaces. User docs: [CLI](https://vitehub.dev/docs/cli).

## Choose the package

Install `vite-hub`. It publishes the one `vitehub` binary, which runs this package.

```sh
pnpm add vite-hub
pnpm vitehub --help
```

`@vite-hub/cli` has no binary of its own. A custom entry calls `runViteHubCliEntrypoint()`, as the `vitehub` binary of `vite-hub` does. It requires Vite, and Nuxt when the project has a Nuxt config but no Vite config.

`@vite-hub/cli` and `vite-hub` require Node.js 24.15 or newer.

Print the installed CLI version without loading project config:

```sh
pnpm vitehub --version
```

`-v` is equivalent.

## Start from a template

`vitehub init journal --template cms --yes` creates a Nuxt publication. Run `cd journal` and `pnpm dev`, then open `/admin` on the dev server to edit a post in Console. See [Project commands](https://vitehub.dev/docs/cli/project) for other templates and the `--from` option for a downloaded project.

## Open project help

Run help from the project root. The CLI loads the project config before it prints help, so only run it in a repository whose config you trust.

```sh
pnpm vitehub --help
```

Every project includes `inspect` and `provision`. Other namespaces appear when their Vite integrations are active.
The CLI can reuse root and namespace help in Vite projects after successful discovery. It does not cache Nuxt help because Nuxt does not report all config imports.
When the config throws, `vitehub --help` and `vitehub env --help` print the error, show reduced help, and exit with code 1. Of the listed commands, only `deploy`, `provision run`, and `provision status` load the config.
When the CLI loads the project, it resolves each active plugin's CLI contributor once. Commands and Provision Steps use that contribution for the invocation.

The CLI owns the `inspect` namespace. Plugin command contributions with that name are ignored. Generated operations cannot use the built-in `inspect` or `provision` namespaces: registry creation rejects them. Set the operation's `cli.namespace` to another name.

```txt
Usage: vitehub <namespace> <feature> [args...]

Available namespaces:
  inspect      Inspect the final ViteHub options, discovered Definitions, host resources, server routes, and generated Provider Output.
  provision    Idempotently create missing provider resources.
```

## Inspect the project

`inspect config` prints the final ViteHub options and the source of each top-level option: `file` (`vitehub.config.ts`), `nuxt.config`, `inline`, or `default`. `inspect definitions` lists the Definitions that each active package discovered. The Console reads the same package-owned summaries. `inspect output` lists generated Provider Output files and shows which exist. `inspect resources` lists the D1, KV, R2, Queue, and Vercel Blob resources that Definitions map to, with each id and its source: config, env, Provision State, generated provider output, or bound by name. It never calls a provider API. `inspect routes` lists the server routes and middleware that ViteHub and other Vite plugins add to the build, with each method, path, owner, and handler file. Routes in `server/routes` and `server/api` are not listed. These three commands resolve Vite configuration for build with production mode and load Nuxt with development disabled, so production-only contributors are included. `provision run` and `provision status` load the config of a build for their `--host` the same way as `vitehub deploy --host`: with `VITEHUB_HOST=<host>` and `VITEHUB_HOST_SOURCE=cli`, so a config that picks its stores with `detectHost()` plans the resources of that host. Other commands use development configuration.

```sh
pnpm vitehub inspect config --json
pnpm vitehub inspect definitions --kind queue
pnpm vitehub inspect definitions --json
pnpm vitehub inspect output --json
pnpm vitehub inspect resources --json
pnpm vitehub inspect routes
```

Human output is the default. `--json` prints a stable object. Both forms redact secret-like keys, Worker `vars` values, and URLs with embedded credentials.

Open namespace help to see the commands contributed by one integration. Open feature help for its current arguments and defaults.

```sh
pnpm vitehub agent --help
pnpm vitehub agent invocations --help
```

The Agent integration contributes `get`, `dev`, and `invocations`, plus `channels history` and `channels sync`. It adds `eval` only when the project contains an Agent Eval file. Database contributes `generate` and `migrate`, and Workspace contributes `dev`. The Agent and Database integrations can disable their commands through their integration options.

`--url <origin>` points a command at a running or deployed app. It works in any position: `vitehub schedule --url https://app.example.com runs list` is the same as `vitehub schedule runs list --url https://app.example.com`. After `--`, the CLI leaves the arguments as they are.

See the [complete command index](https://vitehub.dev/docs/cli/commands) for command availability and the task each command performs.

## Update ViteHub packages

`vitehub update` moves `vite-hub` and every `@vite-hub/*` package to one version: the latest npm release, or the pkg.pr.new build of a commit with `--preview <commit>`. It edits the dependencies of every workspace package, npm, Yarn, Bun, and pnpm overrides, and catalogs, then installs. With pnpm it adds `vite-hub` and `@vite-hub/*` to `minimumReleaseAgeExclude` for a release, and sets `blockExoticSubdeps: false` for a preview.

The JSON plan lists `breakingChanges` with the path, line, message, and `fixable` flag. Updates across 0.11.0 check for removed Rate Limit and Schedule imports, direct uses of the `checkRateLimit()` result, and the old `defineSchedule()` option `handler`. The current checks report changes for manual review and do not edit source code.

```sh
pnpm vitehub update --dry-run --json
pnpm vitehub update
pnpm vitehub update --preview 01898b8 --dry-run
```

## Link and deploy several hosts

`vitehub link` and `vitehub deploy` run before the CLI loads the project config. One app can link one project on each host. `.vitehub/link.json` keeps a target for each host and the default host:

```sh
pnpm vitehub link --host cloudflare
pnpm vitehub link --host vercel
pnpm vitehub deploy                # the default target, cloudflare
pnpm vitehub deploy --host vercel
```

The first linked host is the default. `vitehub link --host <host> --default` changes it. `vitehub deploy --host <host>` builds with `VITEHUB_HOST=<host>`, and that host wins over `host` in `vitehub()`. With several targets and no default, deploy needs `--host`. Resources such as D1, KV, R2, and libSQL are separate on each host. See [Link a project to its host](https://vitehub.dev/docs/cli/project#link-a-project-to-its-host).

`link` and successful non-temporary deploys add missing ignore rules for `.vitehub` and the host CLI folder to an existing `.gitignore`.

On Cloudflare and Vercel, a production `vitehub deploy` first runs the provision plan of the host with the same credentials, including a `wrangler login`. It lists the resources it creates, asks first unless you pass `--yes`, and records their ids in `.vitehub/provision.json` before the build, so a second deploy creates nothing. `--no-provision` skips it. See [Create the host resources](https://vitehub.dev/docs/cli/project#create-the-host-resources).

`vitehub deploy --preview` skips provisioning. It checks Worker bindings and resource variables in the build before setting env values or uploading code. `--json` lists each target in `previewResources` as `shared`, `separate`, or `unverified`. Shared and unverified targets need consent for each resource, such as `--allow-shared d1:DB`. `--yes` alone does not grant it. A Cloudflare Worker version uses the deploy bindings even when the config has Wrangler preview IDs. A Vercel Blob connection can span both stages.

## Check and push host env

`vitehub env diff` and `vitehub env push` read the env names that the last build wrote to `deployment.json` and the variables of the linked host target. They run before the CLI loads the project config, and they run the host CLI with your login.

```sh
pnpm vitehub env diff                     # missing required, missing optional, extra
pnpm vitehub env push --yes               # values from the shell, then .env.production
pnpm vitehub env diff --host vercel --stage preview
```

`env diff` compares names only, because hosts do not return values. It exits with 1 when a required name is missing. `env push` reads each value from the shell, then from `.env`, `.env.local`, `.env.<stage>`, and `.env.<stage>.local`, as Vite does. It decrypts dotenvx `encrypted:` values with `DOTENV_PRIVATE_KEY_<STAGE>`. It reads the files in the build's Vite `envDir`, refuses a plaintext secret from a file that git tracks or does not ignore (also through `$NAME` expansion and symlinks), sends each value on stdin or in an API body, prints names only, and never deletes a host variable. See [Check and push host env](https://vitehub.dev/docs/cli/primitives#check-and-push-host-env).

`vitehub deploy` runs the same check after provisioning and the build, before migrations, env writes, or publishing code. `vitehub deploy` reads stage `production`, and `vitehub deploy --preview` reads stage `preview`. A required name that is on neither the host nor a local value stops the deploy. Deploy sets the names that the host lacks from their local values, and `--push-env` also replaces the names that the host has. Cloudflare gets the values with the new version through `wrangler deploy --secrets-file`. With `--yes`, deploy generates a missing `VITEHUB_SECRET` and saves it in the git-ignored `.env.<stage>.local`. See [Check Env before a deploy](https://vitehub.dev/docs/cli/project#check-env-before-a-deploy).

After the upload, `vitehub deploy` requests the paths of `deploy.check` in `vitehub()`, and the health route with `health`, on the deployed URL. When one does not answer with a `2xx` status, it exits with `SETUP_DEPLOY_CHECK_FAILED` and prints the command that rolls production back to the deployment it replaced, such as `npx wrangler rollback <version-id> --name my-app --yes`. With `deploy: { indexNow: true }` and a string `publicUrl`, a production deploy that passed its checks sends the URLs of `/sitemap.xml` to IndexNow. `--no-check` and `--no-index-now` skip them. See [Check the deployed app](https://vitehub.dev/docs/cli/project#check-the-deployed-app).

`--to github` writes the same names to the Actions secrets of a GitHub repository instead of the host, for a deploy that your own workflow runs. It does not set up CI deploy. The repository comes from `--repo owner/name` or the git remote `origin`, `--environment <name>` targets a GitHub deployment environment, and the token comes from `GITHUB_TOKEN`, `GH_TOKEN`, `gh auth token`, or the GitHub App of `@vite-hub/forge`. Each value is sealed with the repository public key before it leaves the CLI.

```sh
pnpm vitehub env diff --to github
pnpm vitehub env push --to github --environment production --yes
```

## Run the CLI from code

Use `runViteHubCli()` when another command runner needs ViteHub's config discovery and exit code without starting the binary entry point.

```ts
// scripts/vitehub.ts
import { runViteHubCli } from "@vite-hub/cli";

const exitCode = await runViteHubCli({
  args: ["agent", "invocations", "list", "--json"],
  cwd: process.cwd(),
});

process.exitCode = exitCode;
```

Pass `runtimeNamespaces` for namespaces that never need the project config, such as `vitehub sandbox` inside a deployed container. Pass `runtimeFeatures` for single features that do not need it, such as `vitehub agent invocations`, which only talks to a server or a journal database. A matching runtime feature runs before the CLI loads the config. The other features of a namespace with the same name still load it. If the project does not contribute that namespace, `vitehub <namespace> --help` lists the runtime features that pass `runtimeFeatureGuard`.

`runViteHubCli()` returns `0` for successful commands and help, or a non-zero code when a command reports failure. It rejects if config loading or a contributor throws. Pass custom `stdout`, `stderr`, `env`, or `spawn` implementations only when the host needs to capture output or control subprocesses.

The binary catches these failures, writes them to stderr, and exits with code
`1`. Nostics errors include the diagnostic code, message, fix, source locations,
and documentation link when present. Causes and stacks are omitted. Plain errors
print their message. Error output is bounded by Runtime's diagnostic limits.

## Limits and safety

CLI-owned argument and execution defects use stable `CLI_R####` Nostics codes. Contributing packages keep their own diagnostic codes.

- Root and namespace help is human-readable text, not a structured output contract. Use `inspect ... --json` for machine-readable output.
- Help loads and executes the local Vite or Nuxt config. A missing dependency or config error can stop help before it prints.
- Command effects come from the package that contributes the command. Review command-specific help before applying Database migrations, Channel registration changes, or Provider provisioning.
- `provision run` creates missing resources but does not delete or replace existing resources. Start with `--dry-run` and pass `--host cloudflare` or `--host vercel`. It reads the credentials as `vitehub deploy` does: environment variables first, then a `wrangler login`. The old `--provider` flag exits with a `fix:` line. When a step cannot check its resources, `provision run` applies nothing and exits with code 1. The `--json` result has `checked`.
- `provision status` shows recorded ids from `.vitehub/provision.json` and pending plan actions. It marks a recorded id as `not declared` when no current Definition uses it, for example after a rename, and prints a `fix:` line that says how to delete the resource on the host. It never applies actions, deletes resources, or edits `.vitehub/provision.json`. Add `--json` to `provision run` or `provision status` for one JSON document on stdout.

Status also marks an R2 or Queue entry when its key is still declared but its recorded bucket name, jurisdiction, or Queue name differs from current config. After a rename, status defers deletion guidance if a current declaration's resource cannot be verified against config, including when the new key already has a stale id. Verify D1 and KV ids against provider resource names and bindings before deleting anything. `provision run` refreshes R2 and Queue identities for comparison with config. R2 resource identities include jurisdiction; older entries with only a bucket name require checking the jurisdiction manually and receive no deletion guidance while an R2 Store remains declared.

Read the [CLI guide](https://vitehub.dev/docs/cli) for every public command, examples, and troubleshooting.

Cloudflare deploys always re-supply the stage's local values, including existing Worker secrets, to prevent inheritance from a preview upload. Every existing secret needs a local stage value; otherwise deploy stops with `SETUP_DEPLOY_ENV_STAGE_UNSAFE`. Deploy keeps a generated `VITEHUB_SECRET` in the stage's local env file for the next deploy. The file cannot be a symlink or hard link, and deploy saves it with mode 600 on Unix.
