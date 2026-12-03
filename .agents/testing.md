# Fast checks (`packages/*` and the repository)

This doc gives the fastest check of each package, and the repository checks that CI runs but local runs often skip. Read [README.md](README.md) for the rules of the `.agents` docs. Run each command from the repository root.

## Package checks

The `typecheck` script of each package builds the package and its workspace dependencies first, then type-checks the package against the built output. The first run after a pull builds more, so it is slower. The focused test files cover the core of the package. Run the full package `test` script before you push, as [CONTRIBUTING.md](../CONTRIBUTING.md) says.

Each time is one run of typecheck plus tests through `heavy` on the shared machine, with the queue wait included. A row marked "second run" failed on the first run only because a test hit the 5 s Vitest timeout, or because `heavy` ran it on a remote mirror whose `/tmp` path is `/private/tmp`. The second run passed.

| Package | Command | What it proves | Time |
| --- | --- | --- | --- |
| `agent` | `corepack pnpm --dir packages/agent run typecheck && corepack pnpm --dir packages/agent exec vp test run test/agent-invocation.test.ts test/agent-output.test.ts test/agent-layers.test.ts test/published-chat-adapter-types.test.ts` | Invocation records, stream output, layer merge, published chat adapter types | 134 s + 21 s |
| `auth` | `corepack pnpm --dir packages/auth run typecheck && corepack pnpm --dir packages/auth exec vp test run test/definition.test.ts test/runtime-options.test.ts test/access-route-paths.test.ts test/session-cookies.test.ts test/published-types.test.ts` | Definition checks, secret and rate-limit defaults, access route paths, session cookies, published types | 7 s + 28 s |
| `blob` | `corepack pnpm --dir packages/blob run typecheck && corepack pnpm --dir packages/blob exec vp test run test/runtime.test.ts test/client.test.ts test/pathname.test.ts` | Runtime Store calls, browser client, pathname rules | 5 s + 23 s |
| `browser` | `corepack pnpm --dir packages/browser run typecheck && corepack pnpm --dir packages/browser exec vp test run test/runtime.test.ts test/browser.test.ts test/vite.test.ts` | Runtime session, browser API, Vite plugin | 22 s + 36 s |
| `bundle` | `corepack pnpm --dir packages/bundle run typecheck && corepack pnpm --dir packages/bundle exec vp test run test/checks.test.ts test/vite.test.ts` | Bundle checks and Vite plugin | 27 s + 27 s |
| `channels` | `corepack pnpm --dir packages/channels run typecheck && corepack pnpm --dir packages/channels exec vp test run test/definition.test.ts test/trigger.test.ts test/vite.test.ts` | Channel Definition, trigger, Vite plugin | 21 s + 2 s (second run) |
| `choices` | `corepack pnpm --dir packages/choices run typecheck && corepack pnpm --dir packages/choices exec vp test run test/choices.test.ts test/use-choices.test.ts` | Choices API and composable | 12 s + 23 s |
| `cli` | `corepack pnpm --dir packages/cli run typecheck && corepack pnpm --dir packages/cli exec vp test run test/cli.test.ts test/command-spellings.test.ts` | Command parse and command names | 2 s + 8 s |
| `cms` | `corepack pnpm --dir packages/cms run typecheck && corepack pnpm --dir packages/cms exec vp test run test/cms.test.ts test/access.test.ts` | CMS setup and access | 4 s + 6 s |
| `codemods` | `corepack pnpm --dir packages/codemods run typecheck && corepack pnpm --dir packages/codemods exec vp test run test/migrate.test.ts test/cli.test.ts` | Codemod runner and CLI | 36 s + 82 s |
| `comments` | `corepack pnpm --dir packages/comments run typecheck && corepack pnpm --dir packages/comments exec vp test run test/handler.test.ts test/store.test.ts test/vite.test.ts` | Comment routes, store, Vite plugin | 2 s + 8 s |
| `connections` | `corepack pnpm --dir packages/connections run typecheck && corepack pnpm --dir packages/connections exec vp test run test/definition.test.ts test/runtime.test.ts test/http.test.ts` | Connection Definition, runtime, HTTP access | 2 s + 19 s |
| `console` | `corepack pnpm --dir packages/console run typecheck && corepack pnpm --dir packages/console exec vp test run test/page.test.ts test/projects.test.ts` | Console page and projects routes | 105 s + 13 s |
| `content` | `corepack pnpm --dir packages/content run typecheck && corepack pnpm --dir packages/content exec vp test run test/content.test.ts test/operations.test.ts` | Content collections and operations | 3 s + 9 s |
| `create-vitehub` | `corepack pnpm --dir packages/create-vitehub run typecheck` | Typecheck only, the package has no tests | 2 s |
| `database` | `corepack pnpm --dir packages/database run typecheck && corepack pnpm --dir packages/database exec vp test run test/config.test.ts test/migration-sql.test.ts test/local-sqlite-write-queue.test.ts test/d1-limits.test.ts` | Config resolution, migration SQL, local write queue, D1 limits | 2 s + 4 s |
| `device` | `corepack pnpm --dir packages/device run typecheck && corepack pnpm --dir packages/device exec vp test run test/device.test.ts test/vue.test.ts` | Device API and Vue composable | 3 s + 5 s |
| `docs` | `corepack pnpm --dir packages/docs run typecheck && corepack pnpm --dir packages/docs exec vp test run test/navigation.test.ts test/markdown.test.ts` | Docs navigation and Markdown | 13 s + 14 s |
| `email` | `corepack pnpm --dir packages/email run typecheck && corepack pnpm --dir packages/email exec vp test run test/runtime.test.ts test/client.test.ts test/vite.test.ts` | Send runtime, client, Vite plugin | 46 s + 30 s |
| `env` | `corepack pnpm --dir packages/env run typecheck && corepack pnpm --dir packages/env exec vp test run test/registry.test.ts test/vite.test.ts test/published-types.test.ts test/published-runtime.test.ts` | Env registry, Vite plugin, published types and runtime | 10 s + 7 s |
| `forge` | `corepack pnpm --dir packages/forge run typecheck && corepack pnpm --dir packages/forge exec vp test run test/forge.test.ts test/use-forge.test.ts` | Forge API and composable | 2 s + 5 s |
| `forms` | `corepack pnpm --dir packages/forms run typecheck && corepack pnpm --dir packages/forms exec vp test run test/runtime.test.ts test/handler.test.ts` | Form runtime and handler | 20 s + 22 s |
| `gateways` | `corepack pnpm --dir packages/gateways run typecheck && corepack pnpm --dir packages/gateways exec vp test run test/ask.test.ts test/ai-sdk.test.ts` | Ask gateway and AI SDK provider | 19 s + 27 s |
| `i18n` | `corepack pnpm --dir packages/i18n run typecheck && corepack pnpm --dir packages/i18n exec vp test run test/records.test.ts test/vite.test.ts` | Message records and Vite plugin | 24 s + 21 s |
| `icons` | `corepack pnpm --dir packages/icons run typecheck && corepack pnpm --dir packages/icons exec vp test run test/icons.test.ts` | Icon set | 19 s + 20 s |
| `internal` | `corepack pnpm --dir packages/internal run typecheck && corepack pnpm --dir packages/internal exec vp test run test/object.test.ts test/definition-catalog.test.ts test/features.test.ts` | Shared record guards, Definition catalog, features | 4 s + 2 s |
| `kit` | `corepack pnpm --dir packages/kit run typecheck && corepack pnpm --dir packages/kit exec vp test run test/package.test.ts test/tokens.test.ts` | Package exports and design tokens | 2 s + 6 s |
| `kv` | `corepack pnpm --dir packages/kv run typecheck && corepack pnpm --dir packages/kv exec vp test run test/runtime.test.ts test/operations.test.ts test/published-types.test.ts` | KV runtime, operations, published types | 21 s + 4 s (second run) |
| `markdown-template` | `corepack pnpm --dir packages/markdown-template run typecheck && corepack pnpm --dir packages/markdown-template exec vp test run test/parser.test.ts test/render.test.ts` | Template parse and render | 9 s + 21 s |
| `mcp` | `corepack pnpm --dir packages/mcp run typecheck && corepack pnpm --dir packages/mcp exec vp test run test/runtime.test.ts test/vite.test.ts` | MCP runtime and Vite plugin | 105 s + 15 s |
| `presets` | `corepack pnpm --dir packages/presets run typecheck && corepack pnpm --dir packages/presets exec vp test run test/labeller.test.ts test/github-host.test.ts` | Labeller preset and GitHub host | 10 s + 11 s |
| `queue` | `corepack pnpm --dir packages/queue run typecheck && corepack pnpm --dir packages/queue exec vp test run test/definition.test.ts test/runtime.test.ts test/published-types.test.ts test/published-runtime.test.ts` | Queue Definition, runtime, published types and runtime | 3 s + 26 s |
| `rate-limit` | `corepack pnpm --dir packages/rate-limit run typecheck && corepack pnpm --dir packages/rate-limit exec vp test run test/core.test.ts test/runtime.test.ts test/published-types.test.ts` | Limiter core, runtime, published types | 3 s + 17 s |
| `realtime` | `corepack pnpm --dir packages/realtime run typecheck && corepack pnpm --dir packages/realtime exec vp test run test/server.test.ts test/protocol.test.ts test/published-event.test.ts` | Room server, wire protocol, published event types | 5 s + 5 s |
| `runtime` | `corepack pnpm --dir packages/runtime run typecheck && corepack pnpm --dir packages/runtime exec vp test run test/response.test.ts test/runtime-type.test.ts test/published-types.test.ts test/published-runtime.test.ts test/tree-shaking.test.ts` | Response and type guards, published types and runtime, tree shaking | 1 s + 8 s |
| `sandbox` | `corepack pnpm --dir packages/sandbox run typecheck && corepack pnpm --dir packages/sandbox exec vp test run test/session.test.ts test/runtime-selection.test.ts` | Sandbox session and provider selection | 2 s + 2 s |
| `schedule` | `corepack pnpm --dir packages/schedule run typecheck && corepack pnpm --dir packages/schedule exec vp test run test/definition.test.ts test/run.test.ts test/due.test.ts test/published-types.test.ts` | Schedule Definition, run, due times, published types | 22 s + 22 s |
| `shell` | `corepack pnpm --dir packages/shell run typecheck && corepack pnpm --dir packages/shell exec vp test run test/runtime.test.ts test/policy-boundary.test.ts` | Shell runtime and command policy | 19 s + 26 s |
| `source` | `corepack pnpm --dir packages/source run typecheck && corepack pnpm --dir packages/source exec vp test run test/reader.test.ts test/registry.test.ts` | Source reader and registry | 2 s + 2 s |
| `sync` | `corepack pnpm --dir packages/sync run typecheck && corepack pnpm --dir packages/sync exec vp test run test/define.test.ts test/handler.test.ts` | Sync Definition and handler | 2 s + 3 s |
| `ui` | `corepack pnpm --dir packages/ui run typecheck && corepack pnpm --dir packages/ui exec vp test run test/contract.test.ts test/registry.test.ts` | Component contract and registry | 10 s + 12 s |
| `vite-hub` | `corepack pnpm --dir packages/vite-hub run typecheck && corepack pnpm --dir packages/vite-hub exec vp test run test/optional-owners.test.ts test/owner-modules.test.ts test/nitro-order.test.ts test/request-policy.test.ts test/published-types.test.ts` | Optional owner packages, Nitro plugin order, request policy, published types | 9 s + 20 s (second run) |
| `web-container` | `corepack pnpm --dir packages/web-container run typecheck && corepack pnpm --dir packages/web-container exec vp test run test/index.test.ts test/lifecycle.test.ts` | WebContainer API and lifecycle | 4 s + 3 s |
| `webhooks` | `corepack pnpm --dir packages/webhooks run typecheck && corepack pnpm --dir packages/webhooks exec vp test run test/delivery.test.ts test/members.test.ts` | Webhook delivery and members | 3 s + 13 s |
| `workflow` | `corepack pnpm --dir packages/workflow run typecheck && corepack pnpm --dir packages/workflow exec vp test run test/definition.test.ts test/runtime-registry.test.ts test/published-types.test.ts test/published-openworkflow.test.ts` | Workflow Definition, registry, published types | 5 s + 8 s |
| `workspace` | `corepack pnpm --dir packages/workspace run typecheck && corepack pnpm --dir packages/workspace exec vp test run test/path.test.ts test/local-paths.test.ts test/checkout.test.ts test/rules.test.ts test/published-types.test.ts` | Path checks, checkout, rules, published types | 11 s + 50 s |

## CI checks that local runs miss

A package check does not run these. CI runs each of them on every pull request.

| Check | Command | What it proves | Time |
| --- | --- | --- | --- |
| Doctor on changed lines | `VITE_DOCTOR_SINCE=$(git merge-base HEAD origin/main) corepack pnpm exec vp run doctor:typescript --format agent` | No new Doctor finding in the lines that the branch changes. CI sets the base to the pull request base. The result must be 0 findings. Commit first, because Doctor reads committed lines. | 158 s |
| Diagnostics ratchet | `corepack pnpm exec vp test run test/diagnostics-ratchet.test.ts` | No file raises `INTERNAL_INVARIANT_FAILED` more often than `test/fixtures/diagnostics-ratchet/<package>.json` allows. Throw a code from the package catalog instead. | 11 s |
| Lint ratchets | `corepack pnpm exec vp check --no-fmt <changed files>` | The CI lint gate. It runs `scripts/lint/comments.mjs` (`vitehub/no-comments`, `vitehub/catch-reason`) and `scripts/lint/ratchets.mjs` (`vitehub-ratchet/max-file-lines`, `no-local-guards`, `no-realm-probes`) against the baselines in `scripts/lint/`. Run it in the light lane. | 8 s for 3 files |
| Build all packages | `corepack pnpm exec vp run --cache build` | Every package builds. The two contract rows below need this build first. | 73 s, 42 of 48 tasks cached |
| Published exports | `corepack pnpm exec vp test --config vitest.config.ts test/public-package-exports.test.ts test/package-exports-contract.test.ts` | Each package publishes exactly its checked-in subpaths, each contract points at a built file, each optional peer is declared, and no published dist imports a private workspace package. CI runs these files and the diagnostics ratchet in `vp run test:contracts`. | 10 s (second run) |
| Consumer contract | `corepack pnpm exec vp test --config test/consumer/vitest.config.ts test/consumer/public-package-exports.test.ts` | A packed package keeps its declarations and peers resolvable in an outside pnpm app, and each facade feature has an install spec. CI runs all of `vp run test:consumer` against packed tarballs, in shards. | 425 s |

When a ratchet fails because you removed code, lower the baseline with `node scripts/lint/update-baseline.mjs`. Do not raise a baseline with `--allow-raise` or `VITEHUB_UPDATE_DIAGNOSTICS_BASELINE=1` to make a check pass. Fix the code.
