# Contributing to ViteHub

Use this guide to turn a requested behavior into a tested change. [AGENTS.md](AGENTS.md) explains the project's purpose, principles, and general rules.

## Code map

| Path | Responsibility |
| --- | --- |
| `packages/vite-hub/src/` | Framework distribution, discovery, generated output, and host integration |
| `packages/vite-hub/src/console/` | First-party inspection UI and server routes |
| `packages/agent/src/` | Agent Definitions, Drivers, Invocations, and Capabilities |
| `packages/runtime/src/` | Shared host-independent runtime contracts |
| `packages/workspace/src/`, `packages/source/src/` | File trees, access, and mounted Sources |
| Other `packages/*/src/` | Each Server Primitive or integration |
| `playground/console/` | Real Console UI with synthetic API data |
| `fixtures/`, `test/consumer/`, `test/output/` | Consumer applications and generated output proof |
| `test/multi-instance/` | One app on three Node instances against Postgres and Redis |
| `docs/` | User documentation and the first-party website |

Use these names consistently: Server Primitives, Agent Definitions, Drivers, Invocations, Capabilities, Workspaces, Sources, framework integrations, and generated host output. Runtime policy belongs in its owner package.

## Set up a checkout

Use the Node version required by `package.json`. For the full verification gate, install the Deno version in `.deno-version` with the [official Deno installation guide](https://docs.deno.com/runtime/getting_started/installation/). CI reads the same pin.

The checkout and every package require Node.js 24.15 or newer. The `node 24.15` CI job runs the tests for Node built-ins on exactly that version.

From a clean checkout, let Corepack select pnpm from `package.json` and install the workspace dependencies. This also installs Vite+.

```sh
corepack pnpm install --frozen-lockfile
```

The install only links dependencies. The docs scripts `dev`, `build`, `test`, `test:links`, and `typecheck` build the packages that the docs site uses and run `nuxi prepare` first, and Vite+ replays the package builds it already has. To get the docs types in your editor before you run one of them, run `corepack pnpm --dir docs run postinstall`. In CI (`CI` is set), the install runs these steps and a failure stops it.

Check the contributor tools without running tests:

```sh
corepack pnpm exec vp run preflight
```

Then run the full local gate:

```sh
corepack pnpm exec vp run verify
```

`verify` runs the preflight first and includes the native Deno package consumer test. A missing or different Deno version is a contributor setup error, not a ViteHub runtime failure. Package scripts own package-local test, build, and typecheck behavior.

A global `vp` installation is not required. Use `corepack pnpm exec vp` after installation. Node and pnpm requirements come from `package.json`; the Deno pin comes from `.deno-version`. The current preflight checks Deno. It does not validate credentials or every provider tool.

## Start with one user outcome

Reopen the latest issue, PR, screenshot, or consumer. State the input, action, and result that will prove completion. Name adjacent behavior that must remain unchanged. Start with one real feature before changing the delivery process.

Trace only the parts the feature uses: interface or CLI, server entry, runtime, persistence, background work, and external services. For state or resource owners, cover applicable failure, abort, cancellation, timeout, cleanup, restart, and concurrent reuse behavior. A mock proves only the boundary it controls.

Keep one owner responsible for integration and completion. Keep what the next person needs in the pull request; do not add a separate tracking system. Separate blocking defects from optional improvements. Add process only when this work shows why it is needed.

## Verify the changed behavior

Package scripts own package-local build, test, and typecheck behavior. [`vite.config.ts`](vite.config.ts) defines root tasks. [`test/layers.ts`](test/layers.ts) defines test discovery. Use these files when task details change; do not create a second task registry.

Start with the affected package's full `test` script so every package-owned test invocation runs, including suites with a separate configuration:

```sh
corepack pnpm --dir packages/vite-hub run test
```

For example, use `corepack pnpm --dir packages/internal run test` for `@vite-hub/internal` to include its default and Workerd suites. To run the package tests that a pull request runs, use `node test/run-package-task.mjs test --affected origin/main`. It selects the packages that the branch changes and the packages that depend on them. Add `--list` to print the selection without running it, or `--test-args "--shard=1/2"` to pass arguments to each `vp test`. The root package runner builds the selected packages and their dependencies once, then runs every command in these scripts after removing leading `vp run --cache -t <package>#build` commands (or the same commands without `--cache`) for builds it already completed.

The package `typecheck` script builds the package and its workspace dependencies first. It works from a fresh install without a manual build:

```sh
corepack pnpm --dir packages/vite-hub run typecheck
```

For one regression, build the package and its dependencies, then run Vitest from the package directory so it uses the package config:

```sh
corepack pnpm exec vp run --cache -t vite-hub#build && corepack pnpm --dir packages/vite-hub exec vp test test/console-colocated-skills.test.ts
```

With `--cache`, Vite+ replays package builds whose inputs did not change, so a repeat build takes about one second. Root Vitest runs only root contracts. If you give it a package test path, it stops and shows these commands. `vp check --no-fmt` is the CI lint gate. It needs no build, but it does not run TypeScript checks.

`pnpm exec` and `pnpm run` first check that `node_modules` matches the manifests. If it does not, for example after you add a workspace package or change a `package.json`, pnpm runs a full workspace install before your command. That takes a few minutes. When you only want to lint or run one test file in a checkout that is already installed, call the binary directly, as in `./node_modules/.bin/vp check --no-fmt <files>`, or set `pnpm_config_verify_deps_before_run=false` for that command. Run `corepack pnpm install` yourself when the dependencies did change.

Replace `vite-hub` with a manifest package name, such as `@vite-hub/agent`, and use the matching directory. Use the Vite+ target build for dependency builds; `run-package-task.mjs build --packages` builds only the selected packages. The root `build` task builds every package in dependency order and caches each package build by the files it reads, so it rebuilds only packages whose inputs changed. `--no-cache` does not reach its nested run; run `corepack pnpm exec vp cache clean` first to force a full rebuild. Add the following checks only when their behavior is affected:

| Change | Check from the repository root |
| --- | --- |
| Source code | `corepack pnpm exec vp run lint` and the owner package's typecheck |
| File size, local record guards, or realm probes in `packages/*/src`, or `vi.mock` and `vitest.mock` calls in package tests | `corepack pnpm exec vp check --no-fmt <files>` runs the `vitehub-ratchet` rules, then `node scripts/lint/update-baseline.mjs` when a count went down. For Vue components with a lintable script, the size limit counts the whole file. |
| Root contracts or development tooling | `corepack pnpm exec vp test --config vitest.config.ts test/<file>.test.ts` after required builds |
| Published imports or consumer integration | `corepack pnpm exec vp run test:consumer` |
| Generated Cloudflare or Vercel output | `corepack pnpm exec vp run test:output:cloudflare` or `test:output:vercel` |
| A primitive on several Node instances | `corepack pnpm exec vp run e2e:multi-instance` (needs Docker, see [its README](test/multi-instance/README.md)) |
| Behavior against a real Postgres or Redis | `corepack pnpm exec vp run test:services` with `VITEHUB_TEST_POSTGRES_URL` and `VITEHUB_TEST_REDIS_URL` set |
| User documentation links | `corepack pnpm exec vp run --filter vitehub-docs test:links`. It runs the full docs build with `MIMALLOC_PURGE_DELAY=0` and `NODE_OPTIONS=--max-old-space-size=1536`, peaking at about 3.9 GB tree RSS (production `build` keeps the 4096 MB heap cap and peaks at about 4.4 GB; without `MIMALLOC_PURGE_DELAY=0` the peak is about 7 GB) |
| Repository guides only | Review the changed instructions and verify their links and command examples |
| Comments overlay in the page | `corepack pnpm --filter @vite-hub/comments exec playwright-core install chromium-headless-shell` once, then `corepack pnpm --filter @vite-hub/comments test:browser` (not in CI) |
| The kit Tailwind bridge against Nuxt UI | `corepack pnpm --filter nuxt-ui-host test:bridge` (needs Chromium as above, not in CI) |
| Content live editing, previews, or signed Console rooms | Build `vite-hub`, then run `corepack pnpm --dir packages/vite-hub run build:console-account` and `node --test --test-concurrency=1 packages/vite-hub/test/console-live.browser.mjs packages/vite-hub/test/console-remote-live.browser.mjs`. The tests use two Chromium processes, temporary storage and virtual passkeys. |
| Console styles that must not move pixels | `node packages/vite-hub/test/console-pixels.browser.mjs capture <dir>` on the base and on the branch, then `compare <base> <head>` (see the [Console playground](playground/console/README.md)). CI runs it on a pull request that changes the Console, its playground, or the kit styles. Add the `console-pixels:expected` label when pixels change on purpose |
| Headless UI parts, such as Tabs, Collapsible, Toast, or Dialog | `corepack pnpm --filter @vite-hub/ui test:parity` (needs Chromium as above, not in CI) |
| What the Console adds to an app | `corepack pnpm exec vp run console:weight` after `vp run build` (not in CI, see below) |
| Dev server start, and rediscovery after one change, at 10, 100 and 1000 Definitions | `heavy corepack pnpm exec vp run bench dev-start --runs 5`. Apps go in `.bench/dev-start`. It also counts the Definition files read and parsed in each phase. Add `--sizes 10,100 --budget scripts/bench/dev-start.budget.json` to compare with the [published target](docs/content/docs/development/performance.md); the budget has no 1000 size. The `dev-start budget` CI job runs it on a pull request when the package test selector, `node test/run-package-task.mjs test --affected <base> --packages vite-hub --list`, selects `vite-hub` |
| Test time or speed of a command | `corepack pnpm exec vp run bench test-time --packages <name> --runs 2` or `vp run bench --runs 10 -- <command>` (not in CI, see below) |
| A protocol model in `test/formal` | `corepack pnpm exec vp run test:formal` (see the [README](test/formal/README.md)) |
| Repository-wide impact | `corepack pnpm exec vp run verify` |

The `vitehub-ratchet` rules fail a file in `packages/*/src` that has more than 1,000 lines, defines its own `isRecord`, `isObject`, `isPlainObject`, `isPlainRecord`, or `readString`, or reads an `Object.prototype.toString` tag or `Symbol.toStringTag` outside `packages/runtime/src`. The `max-vi-mocks` rule fails a test file in `packages/*` when the combined count of `vi.mock` and `vitest.mock` calls exceeds its baseline. Files that broke a rule before the rules existed are listed in `scripts/lint/ratchet-baseline/<rule>/<area>.json`. When you split a long file or delete a guard, probe, or mock, run `node scripts/lint/update-baseline.mjs` and commit the lower counts. The script fails when a count goes up. Fix the code instead; pass `--allow-raise` only when a reviewer agrees.

`console:weight` builds a small app with the Console off and on, on Cloudflare and Node, and prints what the Console adds: startup code, page HTML, public files, server size, tables, Auth schema, env and memory. It fails while any row misses its target, so it is not a CI job; add `--json <file>` for machine output.

`vp run bench` runs a command in N fresh processes and prints JSON with the median, min, p95, spread, and the machine: CPU model, cores, Node version, and load average at start. Run it through `heavy` and report the median and min. `vp run bench <script>` runs `scripts/bench/<script>.mjs`, and new benches import `scripts/bench/lib.mjs`. `test-time` runs the test script of each package with the Vitest JSON reporter and records wall time and the time of each test file in `test-results/test-time.json` (`--out <file>`). The time of a file comes from the JSON reporter: it runs from the start of its first test to the end of its last test, so it does not count import, collection, or a `beforeAll` hook that runs before the first test. Give a package the heap that its CI shard sets, such as `NODE_OPTIONS=--max-old-space-size=6144` for `vite-hub`. `--report <file>` prints the package wall times and the slowest test files as Markdown tables.

A fix for a bug gets a property test when the bug has a rule that holds for many inputs. Name the file `test/<area>.property.test.ts`, put the pull request number in the test title, such as `(#6045)`, and build inputs from the shared arbitraries in [`packages/internal/test-utils/property.ts`](packages/internal/test-utils/property.ts): hostile JSON, hostile paths, and durations. Use the values from another realm and the other hostile-object arbitraries only for the recognizers in `packages/runtime`. Do not use them for other packages. Pass `propertyRuns()` to `fc.assert()`. CI uses seed 6099 and 100 runs; `VITEHUB_PROPERTY_SEED` and `VITEHUB_PROPERTY_RUNS` replay a counterexample or run more cases. Prove the test: reverse the fix with `git show <sha> -- packages/<pkg>/src | git apply -R --3way`, or write the smallest mutant that puts the bug back when the patch does not apply, run only the property file and see it fail with a counterexample, then restore the source and see it pass with `VITEHUB_PROPERTY_RUNS=1000` on 3 seeds.

A property or table test may replace example tests in the same pull request. For each example test that you delete, either name the mutant or reverted fix that it fails on and show that the new test fails on the same one (with the mutant table in the pull request body), or prove with V8 coverage that the remaining tests execute the same source lines and branches and check the same outcome. For coverage-based removals, keep tests that cover a host, provider, or build output, have a second model review the diff before opening the pull request, and put the list of removed test cases plus the before-and-after package coverage in the pull request body (coverage must not drop).

A package test that needs a real Postgres or Redis reads `VITEHUB_TEST_POSTGRES_URL` or `VITEHUB_TEST_REDIS_URL` and skips when the variable is not set. The `postgres and redis tests` CI job finds these files by the variable they read and runs them against `postgres:17` and `redis:8` service containers, so a new file needs no CI change.

Package typechecks use the pinned `tsrs` Rust port of TypeScript in its default compatibility mode. The shared `test/package-typecheck.mjs` launcher retains native TypeScript 7 through the `typescript-native` alias on hosts without a `tsrs` payload. Keep `typescript` on version 6 for Vue checks and tools that use the JavaScript compiler API, including Sandbox Task discovery. `tsrs` is experimental; check compatibility before upgrading its pinned version. Package path mappings are relative to their config file because TypeScript 7 no longer supports `baseUrl`.

Root contracts do not include package tests. The full local gate does not replace provider runtime or browser checks. Read [CI](.github/workflows/ci.yml) for checks enabled on each event and the [live smoke workflow](.github/workflows/live-smoke.yml) for external-service requirements. Do not run live tasks without authorization.

A push to `main` deploys the docs site to vitehub.dev after all repository verification jobs pass. Scheduled and manual live-smoke runs test the newest `main` commit with successful CI from the last 48 hours, and fail when there is none. The `docs-deploy` job uses the Cloudflare token of the `Production` environment. Before it, the `docs-release-gate` job builds the registry code examples using the dependencies named in the published manifests, not workspace tarballs. If the examples need UI engine exports that are not on npm yet, the gate holds the deploy with a warning and CI stays green. vitehub.dev then keeps its last deploy until a push to `main` after the next release. For a manual deployment, run `REGISTRY_PUBLISHED=1 node --test --test-timeout=600000 test/registry-install/install.mjs` before `vp run --filter vitehub-docs deploy:cloudflare`.

The [Console playground](playground/console/README.md) exercises the real UI with synthetic data. It cannot prove invocation execution, persistence, or provider behavior. For a Console runtime change, also exercise the real route and runtime with a local consumer.

Report the observed user result, exact commands, failures, and unverified parts. Separate setup and infrastructure failures from product failures. Stop when the requested outcome and relevant checks pass; do not broaden testing without a new concern.

## Load relevant guidance

For package-specific contracts, read the affected package README and [user reference](docs/content/docs/reference/index.md). Do not copy those contracts into contributor instructions.

## Design and implementation

Build complex things as simply as possible. Simple and obvious are not always the same. Accept internal machinery when it makes the public contract behave as a developer or Agent would expect.

Normal work must not expose implementation details, framework details, or compatibility history. Put shared behavior at the ViteHub boundary that owns it. Preserve ViteHub abstractions over local convenience.

Before you preserve a legacy path, search this repository and known consumers for real callers. Migrate those callers to the final contract. Delete speculative compatibility unless the task requires it.

Treat a downstream workaround as evidence of a ViteHub gap unless it is product-specific.

Every runtime feature must be inspectable through code or CLI. This includes generated state, bindings, discovered definitions, and provider output. A dashboard can help, but it must not be the only inspection path.

A check that guards a sensitive action returns a grant, and the action requires that grant. Define grants with the [runtime grant helper](packages/runtime/README.md#grants). Grants are request-scoped. Never persist a grant. `test/grant-contract.test.ts` fails on known shapes that skip this rule.

Familiar interfaces such as filesystems, tools, and shells are useful. Keep their contracts honest. State durability, isolation, security, persistence, cost, and production readiness explicitly.

Keep changes small. Use existing code or a suitable library before building infrastructure. Prefer inferred types that make invalid states hard to represent. Avoid cast-only wrappers. Write no comments: [AGENTS.md](AGENTS.md#comments) gives the rule. Measure before and after when claiming a performance improvement.

`node scripts/lint/delete-comments.mjs --list <paths>` marks disallowed SAFETY notes that Doctor might use as `[manual review]`. Automatic cleanup skips those notes; rewrite repeated reasons or remove the annotations only after checking that Doctor does not need them.

ViteHub is in active development. Breaking changes and removal of unused compatibility are welcome when they clarify the final contract. Use Better Auth as a composition reference and UnJS for host-independent behavior. Document public behavior in `docs/content/docs/` and the affected package README.

### Errors

Every primitive follows one error contract. `@vite-hub/runtime` owns it: `Result`, `ResultError`, and `defineErrors()`.

1. A runtime operation returns `[error, data]`. Errors before a stream starts are in the tuple; errors after it starts go into the stream.
2. Definition and config errors throw, at build time, at define time, or when an operation starts.
3. Define a small catalog with `defineErrors()`. Each code has a guessable name (`KV_INVALID_CURSOR`), a real `why`, and a real `fix`. Keep the keys in alphabetical order. Do not pass a free `message` as the `why`.
4. Type each method with the union of the codes it can return, and check the union in a `*.test-d.ts` file.
5. Let the docs build write the page of each code from its `why` and `fix`; `error.docs` opens it. Put more text in `docs/diagnostics/<CODE>.md`, not on `limits-and-errors.md`.
6. Every thrown error is a diagnostic. For a state that only a ViteHub bug can reach, call `invariant(condition, what)` or throw `invariantError(what)` from `@vite-hub/internal/invariant`. Both raise `INTERNAL_INVARIANT_FAILED`, whose fix asks for a bug report. When a developer can cause the error or fix it, throw a code from the package catalog instead.

### Documentation structure

`docs/content/docs/` has one folder per product. Each Server Primitive folder is one docs section with its own page panel and uses the same task lanes when the product has real content for them: `index.md` (the Overview: set `layout: landing` so it renders as a landing page with a hero and page cards beside the shared navigation), `get-started.md` (the Tutorial), `configure.md` (Guides), `server-api.md` (Reference), `agent-capability.md` when the primitive has an Agent Capability, `hosts.md` (Deploy), and `limits-and-errors.md` (Operate). Create a page only when the product has real content for it. Product-specific pages such as `env/bridge.md` come after the template pages. Sidebar groups combine related tasks under Learn, Build, and Deploy and operate. Each page still follows the Diátaxis model: a Tutorial teaches a first result, a Guide completes one task, Reference describes the contract, and Concepts explain choices. Set `navigation.kind` when a page needs a lane other than the standard page id mapping. `.navigation.yml` declares the section `title`, `icon`, `order`, catalog `category`, and `related` section ids. Every docs page shows the primitive rail. Set the section `icon` to a `@vite-hub/icons` icon, such as `i-vitehub-kv`, so the rail, the sidebar, and the Console show the same icon. Draw a missing icon in `packages/icons/svg/` first. The site runs on `@vite-hub/docs` (`packages/docs`): the shell, the page layouts, search, and the agent resources live there, and `docs/nuxt.config.ts` sets the ViteHub options under `docs`. Markdown blocks that only ViteHub uses live in `docs/app/components/content/`. Pages outside `docs/content/docs/`, such as `docs/content/about.md`, render at their own path. Agent-only Capabilities live under `agents/capabilities/`. Get started, the shared architecture overview, and AI resources live under `getting-started/`. Detailed concepts live with their owner package. Framework, development, and shared reference sections are reached from Get started and the catalog. When a page moves, add its old path to `docs/modules/vitehub-docs/redirects.ts` and update inbound links; `corepack pnpm exec vp run --filter vitehub-docs test:links` checks every internal link and anchor.

### Writing docs pages

Write for a developer who has never used ViteHub. Explain a term the first time you use it, in one plain sentence. "A Schedule is server code that runs at set times" is better than "a Static Schedule Definition".

- Start a tutorial with what the reader builds and what they need. Then give the steps. End with what happens in production and with links to the next pages.
- Write one instruction per sentence, in the imperative: "Create `server/schedules/daily-report.ts`." Do not explain a tool, such as ESM or `pnpm pkg`, unless the step fails without it.
- After a code block, explain only the lines that the reader must understand, as a short list. Put the rest on the Configure or Server API page.
- Show the real output of each command that the reader runs. Copy it from a real run.
- Use comark-ui blocks, not hand-made Markdown. Write install commands once as a `bash pm` fence, so the reader picks npm, pnpm, yarn, or bun. Use `> [!NOTE]` for the one thing the reader must not miss, `::tabs` for Vite and Nuxt versions of a step, `::details` for text most readers skip, and `::card-group` for the next pages.

### Primitive landing pages

A primitive landing (`index.md` with `layout: landing`) shows what the primitive does, how to add it, and where to go next, in one screen of prose. Set `landingTemplate: v2` in the frontmatter to opt in to the checks in `docs/test/product-landings.test.ts`:

1. `::product-hero` sets `install`, such as `install="vitehub add kv"`. Write the headline as a Markdown heading of up to 8 words and the tagline as a paragraph of up to 20 words. Existing pages can keep the `headline` and `tagline` props instead.
2. End the hero with `:landing-demo{name="<primitive>"}` on its own line. The demo shows the code, so the page has no `::code-tree`.
3. `## How it works` holds `::how-it-works` with 2 or 3 steps. A step is an `h3` of up to 5 words, one line of up to 16 words, a code block of up to 12 lines with a file path and its marked lines, such as `{3}`, and the record that the code stores or returns, such as a table or a JSON block. Take the code from the demo files and add `fragment` to the fence. Leave out a step that shows nothing new. The CMS landing has no steps.
4. `## Use it when` compares the primitive with its neighbors, such as KV with Database and Rate Limit.
5. `## Hosts` contains `::support-matrix` or a table when the primitive needs its own host guidance. Use `Driver | Hosts` when support depends on the driver.
6. `## Limits` gives the hard numbers and links to `limits-and-errors`.
7. `## Next` links to the next pages.
8. `::agent-only` holds what only a coding agent needs.

The prose has 90 to 180 words. Code, frontmatter, component lines, the tables of the steps, and `::agent-only` text do not count. Run `corepack pnpm --dir docs exec vp test run test/product-landings.test.ts` after you change a landing.

### Code blocks

CI type-checks every `ts` block in `docs/content/docs/` and in the package READMEs against the built packages. Run the same package build and check as CI:

```sh
corepack pnpm exec vp run build
corepack pnpm exec vp run --filter vitehub-docs test:snippets
```

Write a block as a file that works when an Agent copies it: include its imports. The blocks of one page form one project, so a block labeled `[server/db/schema.ts]` can be imported by the other blocks of that page. When a page shows a file several times, an import gets the last full version of it above the importing block. If no full version appears above the importer, it uses the first full version on the page so the blocks can still be copied together as one project. The check also writes the `.vitehub` types that ViteHub generates for the Definitions that a page shows, such as `[server/queues/welcome-email.ts]` or `[server/databases/default.ts]`, the Auth plugins of `[server/auth.ts]`, and the Env values that `[vite.config.ts]` or `[nuxt.config.ts]` declares. A page that calls a Definition by name, such as `runQueue('welcome-email')` or `useDatabase('default')`, must show that Definition. Mark a block that is an excerpt of a larger file with `fragment` after its label, for example ```` ```ts [server/agents/support.ts] fragment ````. A block that shows a type error on purpose, such as the invalid example of a Doctor rule, names the errors it must fail with: ```` ```ts [server/auth.ts] fails=TS2769 ````. The check fails when such a block passes or fails with other errors. The site does not show either marker. `docs/scripts/check-snippets.baseline.json` lists blocks that are correct but fail because a package type is wrong. Fix the type and remove its entry; the check fails when a listed block passes, its code or label changes, or its diagnostics change.

Run `corepack pnpm --dir docs run test:snippets --update-baseline` to remove fixed entries. The command leaves the baseline unchanged and fails if it finds a new or changed failure.

### Content for agents

Agents get each page as raw Markdown at `/raw/<page>.md`, in llms-full.txt, and through the docs MCP server. They get everything a human sees, plus agent-only blocks:

```md
::agent-only
Run `pnpm vitehub schedule run weekday-report` to start a Static Schedule Definition now, the same run that the Console button starts.
::
```

The site renders nothing for `::agent-only`. Use it only for content that helps a coding agent and distracts a human: CLI or code equivalents of Console or UI steps, host-specific mistakes that agents make, and internals that an agent needs to debug a failure. Add a block when a real agent run or the agent docs eval shows the failure, not before. Put full option lists, edge cases, and long examples in visible content, such as `::collapsible` or a reference page, so that humans review them too. Agents get `::collapsible` content inline.

Rules that apply to every task belong in `agentDiscovery.llms.details` in `docs/nuxt.config.ts`, which prints them at the top of llms.txt. To measure whether agent-only content helps, run the [agent docs eval](docs/evals/agent-docs/README.md).

### Site parity

When a change can alter what vitehub.dev serves without a content edit, such as how `@vite-hub/docs` loads pages, prove that no page changed. `docs/scripts/parity.mjs` fetches every URL the site serves: each page as HTML, as negotiated Markdown, as its `.md` twin, at `/raw`, and as page JSON, and through the MCP `get-page` tool. It also fetches the sitemaps, llms.txt, llms-full.txt, `search.json`, the skills, and the links it finds in them. It removes build hashes and timestamps, and it keeps text, headings, links, and head tags. Record the base, then the change, from the same kind of build:

```sh
# On the base commit, then again on your branch
corepack pnpm exec vp run --cache -t vite-hub#build && corepack pnpm exec vp run docs:build
cd docs && ../node_modules/.bin/wrangler dev --config .output/server/wrangler.json --port 4791 &
node docs/scripts/parity.mjs crawl http://127.0.0.1:4791 /tmp/parity/base --site https://vitehub.dev
node docs/scripts/parity.mjs compare /tmp/parity/base /tmp/parity/branch
```

`compare` lists added, removed, and changed URLs with the changed lines, and exits with 1 when there is a difference. The snapshots are large (about 150 MB of bodies), so keep them out of the repository. `crawl https://vitehub.dev` records the live site in the same format.

`crawl` and `compare` also exit with 1 when requests fail after retries or the request limit skips URLs. These snapshots have `complete: false` and are only for diagnosis. Fix the request failure or increase `--limit` (default: 20000), then crawl again. HTTP responses such as 404s remain comparable. Record both snapshots again if they predate completeness tracking.

### Worker bench

When a change can make the docs Worker bigger or slower, such as how `@vite-hub/docs` loads pages, measure the built Worker before and after. `docs/scripts/bench-worker.mjs` reports:

- Worker bytes from `wrangler deploy --dry-run --outdir`, and aggregate gzip bytes from Wrangler's rounded upload report. Per-module gzip sizes are separate diagnostics.
- Start time: how long a fresh `workerd` takes to emit its control-pipe `listen` event after module compilation and top-level initialization, minus the same for an empty Worker. No request is sent.
- Cold latency: a fresh `wrangler dev` per sample, and the first request for each of 20 fixed pages.
- Warm latency: one `wrangler dev`, two warmup rounds, then ten measured rounds.
- Memory: the RSS that the loaded Worker adds to `workerd`, and the peak RSS of the `wrangler dev` `workerd`. These are process numbers, not the isolate heap that the 128 MB limit counts.

```sh
corepack pnpm exec vp run --cache -t vite-hub#build && corepack pnpm exec vp run docs:build
node docs/scripts/bench-worker.mjs run --out /tmp/bench/base.json
# Build your branch the same way, then
node docs/scripts/bench-worker.mjs run --out /tmp/bench/branch.json
node docs/scripts/bench-worker.mjs compare /tmp/bench/base.json /tmp/bench/branch.json
```

A run takes about two minutes and uses port 4813 (`--port` changes it). `compare` prints ratios and exits with 1 when cold p95 is more than 1.5 times the base. On a busy machine, two runs of the same build gave cold p95 values 1.8 times apart, so run each side twice and compare the per-page cold p50 values, which stayed within 15% for pages above 10 ms. Start time and bytes are stable.

## Upstream workarounds

When code works around a bug in another project, add a row to [UPSTREAM.md](UPSTREAM.md) in the same pull request. Remove the workaround in its own small pull request, and delete the row, only when the lowest version that ViteHub supports has the upstream fix. A fix that is released but not in that version does not allow removal. Read what the code does first, because an upstream fix can leave it needed.

## Downstream patch loop

Use `pnpm patch` in a consuming project to prove the smallest downstream fix:

1. Patch the smallest downstream change.
2. Verify the real consumer flow.
3. Upstream the source fix with focused coverage.
4. Update the consumer to the fixed version and remove the patch.

The fix is complete when the consumer works without the patch. Retire combined patches one hunk at a time as their fixes land upstream.

## Visual and design work

- Make interface, layout, and copy changes directly. Create a mock only when the task asks for one.
- When T3 Code is the named reference, inspect its current source and screenshots. Do not copy it from memory.
- Build new app UI on ui-sdk parts (`@ui-sdk/vue`) and the kit tokens (`@vite-hub/kit/styles/tokens.css`). Do not add `@nuxt/ui` or `reka-ui` to a new app. The docs site still uses Nuxt UI. Match ViteHub's compact spacing and T3 Code's interaction patterns.
- Prefer dense layouts, small icons, minimal copy, a near black page in dark mode (the tokens of `@vite-hub/kit/styles/tokens.css`), white primary text, and few borders.
- Avoid decorative cards, pills, shadows, and subtitle rows.
- Avoid continuously repainting animations such as pulse, shimmer, blur, and spinning loaders.
- Check overflow, narrow widths, long tab lists, empty states, keyboard access, and panel resizing when they apply.
- Check an interface change in a browser before you report it, at the widths and themes it affects.

## Releases

ViteHub publishes all public packages at one version. The checked-in root and public package versions are the release baseline. A push to `main` uses conventional commits since the latest `v*` tag to open or update a draft `release/vX.Y.Z` PR. GitHub creates the PR with `GITHUB_TOKEN`, so the `ci` run of the PR waits for approval and does not start. The workflow also dispatches the full `ci` suite on the release branch for each new head. That dispatched run shows if the candidate passes, but GitHub does not count it as the required checks of the PR.

A release PR is always open. We release every Friday when we merge it. Leave `release/v*` branches to uppt while it updates the draft from `main`. It cannot rebuild a branch with other commits. A workspace package names another ViteHub package with a `workspace:` range, or with `*` when a `workspace:` range makes a build cycle. Never use a version range. The release workflow writes the exact version when it packs, and `.github/scripts/check-release-candidate.mjs` fails on a version range.

When the release candidate is ready, generate and review the [notes](docs/releases/README.md) for its version. Merge the notes in a separate PR to `main`, not into the `release/v*` branch. The next update from `main` brings the notes onto the release branch and dispatches CI for its new head. Keep the full changelog in the release PR. If the version or content changes, update the notes in `main` before merging the release PR. Release branch CI requires valid notes for the candidate version.

Review the version, package changes, the dispatched full `ci` run, and release notes before merging the release PR. Then approve the waiting `ci` run of the PR and merge when it passes. It runs the same checks as other pull requests, not the full suite. A maintainer with write access approves it:

```sh
gh run list --repo vite-hub/vitehub --workflow ci.yml --branch release/vX.Y.Z --event pull_request --status action_required --commit "$(gh pr view release/vX.Y.Z --repo vite-hub/vitehub --json headRefOid --jq .headRefOid)"
gh api --method POST repos/vite-hub/vitehub/actions/runs/<run-id>/approve
```

After merge, the release workflow verifies the exact merge commit, including the version's notes, before it creates the tag and dispatches `release.yml`. The existing package workflow builds and tests immutable tarballs, publishes to npm, verifies the registry, and then creates the GitHub release. A manual dispatch on a branch remains a dry run. A manual dispatch on a `v*` tag resumes publication for that tag.

After the GitHub release is created, `release.yml` publishes the Console image from the same tag. The first image push (normally from `main`) creates the Console package in GHCR as private. A package admin must change its visibility to Public in the package settings. The publish job signs out of GHCR before checking the manifest, so it reports a failure until anonymous access works. Verify that `docker pull ghcr.io/vite-hub/console:main` works without credentials before announcing the image.

Before the publish job publishes a package, it checks each package that npm does not yet show at the release version. The package must exist on npm, and npm must accept the identity of `release.yml` in a trusted publisher OIDC exchange. The job discards the token. If a check fails, the job lists each failed package and publishes nothing. The exchange checks identity, not permission to publish directly: a stage-only publisher can pass preflight and fail later, after other packages have published.

If merge verification fails before the tag exists, rerun the failed jobs when the failure is transient. Otherwise, roll back the release:

1. Cancel all queued and running **prepare release** runs that could tag this release, including manual `recover_failed_release` runs. Wait for them to stop. Do not start or rerun verification or legacy recovery for the discarded release once you choose rollback.
2. Confirm the tag still does not exist on GitHub, for example with `git ls-remote --tags origin refs/tags/vX.Y.Z`. If the tag exists, do not revert. Use [Recover a failed npm publication](#recover-a-failed-npm-publication) instead.
3. Delete the old `release/vX.Y.Z` branch to get fresh CI on the reopened PR. Revert the release PR and merge the revert only after the first two steps are complete.

The release PR opens again at the same version, and fixes merge as normal PRs. The tag job checks `main` before creating the tag, but a run that already passed that check can still create it. That's why the rollback must wait for in-flight runs to stop.

The older recovery path still works while no other PR has merged after the failed release merge: merge a correction PR directly after it, then manually run **prepare release** on `main` with `recover_failed_release` enabled and its `recovery_pr` number. Recovery runs the full gate and tags that reviewed correction commit with the original unpublished version.

An organization owner must allow GitHub Actions to create and approve pull requests in the organization Actions settings. Repository administrators must then enable **Settings → Actions → General → Allow GitHub Actions to create and approve pull requests**. Without both settings, uppt pushes the release branch but cannot open the release PR. The `npm-release` environment must restrict deployments to `v*` tags and require the chosen reviewers before the first automated release. Nuxt Better Auth and Vite Doctor use npm staged publishing; ViteHub continues its current direct trusted publication until staged publishing and its approval flow are configured for every public package.

Before releasing, check in npm package settings that each public package trusts `vite-hub/vitehub` with workflow `release.yml`, environment `npm-release`, and **Allow npm publish** enabled. As a package maintainer signed in with `npm login`, you can run `node .github/scripts/claim-npm-packages.mjs <package>` to check and repair the trusted publisher, including its direct-publish permission (`createPackage`). Pass the package name to limit the script to that package; without names it checks all publishable packages. For a missing package it reserves the name as `0.0.0-claim` under the `claim` dist-tag before setting up trust. Never publish the release version by hand to reserve a name.

### Recover a failed npm publication

Do not move, delete, or create again a release tag. The publish job stops when the tag does not point to the verified commit. Recover from the same tag:

- **Preflight or direct-publish permission failure.** Use the package settings or the claim script above to fix each affected package. Use the claim script for missing packages. Confirm **Allow npm publish** on the matching trusted publisher before rerunning the failed jobs of the release run.
- **Failure after some packages were published.** Rerun the failed jobs of the same release run. The job skips each version that npm shows with the same integrity and with provenance from this tag. It publishes the other packages in release order. If the run artifact expired, run `gh workflow run release.yml --ref vX.Y.Z`. That run packs the tag again and must produce the same tarballs.
- **Staged version.** npm returns `E409 Cannot publish over previously staged version` when a version waits for approval in staging. The job stops at that package and prints the dist-tag, provenance source, and tarball integrity that the release expects. A package maintainer checks the staged metadata and tarball:

  ```sh
  npm stage list <package>
  npm stage view <stage-id>
  npm stage download <stage-id>
  node -p "'sha512-' + require('node:crypto').createHash('sha512').update(require('node:fs').readFileSync(process.argv[1])).digest('base64')" <downloaded-file>
  ```

  Run `npm stage approve <stage-id>` only if the staged dist-tag and tarball integrity match and you can verify provenance from `release.yml` at the exact release tag and commit. If you cannot verify all three before approval, run `npm stage reject <stage-id>`. Then rerun the failed jobs. The rerun still verifies npm provenance from this release tag. After a reject, the rerun publishes the version again.
- **A version that does not verify.** npm does not let you replace a published version. If npm shows the version with other contents or without provenance from this tag, do not tag again. Release the fix as the next version through the release PR.

## Pull requests

- A request to fix or build something includes a pushed branch and an open pull request, unless the request says to explore, review, plan, or hold.
- Confirm the destination repository and check for an existing pull request before you open one.
- Rebase onto the latest `main` before opening a pull request.
- Before each push, run `corepack pnpm exec vp check --no-fmt <lintable changed files>` if any changed files can be linted. For each changed package, run the `typecheck` and `test` scripts it defines. For changes those commands do not cover, use the relevant focused checks under [Verify the changed behavior](#verify-the-changed-behavior). CI must not be the first check of your change.
- Push each fix to the branch of the open pull request for that change. Open a new pull request only for a new concern.
- Open a real pull request, not a draft.
- Keep one concern per pull request unless the task asks to combine work.
- When an issue shows app code that copies what a ViteHub built-in does, the fix pull request also adds a `VHUB0037` case to `vitehub/prefer-built-ins` that points to the built-in.
- Use the repository's conventional title style, for example `fix(workspace): preserve source grants`.
- Write the body as [Write the body](#write-the-body) describes.
- Interface pull requests need before and after images. Changes to motion or timing need a short video. Attach this evidence to the pull request, as an upload or a linked page. Do not commit pull-request-only media.
- When monitoring a pull request, inspect checks and comments newer than the last push. Verify bot findings against the source. Fix real issues and explain false positives. Separate code failures from infrastructure failures. Stay quiet when nothing changed. Stop when review bots and required checks are green on the latest commit.
- Merge only when the task gives that authority.
- Force-push only when the task grants it, only to your own task branch, and only with `--force-with-lease`.

Pull request work belongs in a dedicated worktree. Reuse an isolated task worktree, or create one from the refreshed target base. Inspect collisions and preserve other agents' work.

Before you open a pull request that removes public API, commit the change and run `vp run consumers:check`. It finds the package subpaths and exported names that the branch removes compared with `origin/main`, and searches your own projects for them, in the working tree and on the default branch. Add `--name <text>` for what the diff cannot find, such as a config key, a CLI flag, an env var, or a diagnostic code. The list of projects stays on your machine: put one path per line in `~/.config/vitehub/consumer-roots`, or set `VITEHUB_CONSUMER_ROOTS`. The check fails with the project, file, and line of each use. A hit inside `patches/` does not fail, but read the patch: a patch that edits the removed feature is a use. CI does not run this check, because it has no consumer checkouts.

When an entry loses its default export, the check searches its module specifier, since default imports can use any local name. Missing roots or failed searches exit 2. Fix the setup and run the check again.

### Write the body

Keep the body short and plain. The reader is a maintainer who has not seen the task or the code, and after one read they know what the pull request is.

Write normal paragraphs, without headings. The first says what was wrong or missing, as a person using ViteHub saw it. The second says what changes for that person. Most bodies need two short paragraphs and fewer than 100 words:

> On vitehub.dev, `list-pages` with the query `agent` returns 20 pages out of at least 120, and nothing in the answer says so. A JSON array of 20 looks like the complete list, so a model can decide that no better page exists.
>
> When pages remain, the answer now has a second text item, such as `Pages 1 to 20 of 120. Pass offset 20 for the next ones.` The first item is the same JSON array as before, and an answer that holds every page is unchanged.
>
> Claude Fable 5.2 in Claude Code implemented and wrote the body.

Use short sentences and everyday words. Describe behavior, and name a file or a function only when the reviewer needs it to follow the change. The diff shows the code and CI shows the checks, so the body repeats neither. One sentence on something you could not test is enough.

A breaking change or a large feature can take more room. Say what breaks and what an app must do, in a list when there are several things.

End with one line that names every model that worked on the pull request, with its harness and what it did: orchestrated, implemented, reviewed, or wrote the body. For example, `Claude Fable 5.2 in Claude Code orchestrated and implemented. Gemini 4 Neon in Antigravity wrote the body.` It is the only attribution.

A Gemini 4 Neon subagent is the preferred writer of the body when your harness can start one. Give it the request, the diff, and this section. It has not seen your work, so it writes for a reader who has not seen it either. This is optional: without Neon, write the body yourself.

Do not commit temporary plans, raw thread exports, or scratch files. Keep durable, cited research in the issue or pull request that supports a project decision. Remove task-created temporary files and worktrees after their remote state is safe; never remove pre-existing work without authorization.
