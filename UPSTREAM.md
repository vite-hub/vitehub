# Upstream workarounds

Some code in ViteHub works around a bug or a gap in another project. Each workaround has one row here. A row names the file, the function or symbol that holds the workaround, the upstream link, and the condition that lets us remove it.

- Remove a workaround only when the lowest version that ViteHub supports has the fix. The supported range is in the `dependencies` or `peerDependencies` of the package that owns the code. A fix that is released but not in the lowest supported version does not allow removal. Raise the range and remove the workaround in the same small pull request, then delete the row.
- When you add a workaround, add a row in the same pull request. Comments in code are deleted by the `vitehub/no-comments` rule, so this file is the only place that says when a workaround can go.
- A row names a symbol, not a line number. Line numbers change.
- Before you remove code, read what it does. An upstream fix can leave the code needed. The third section lists such code.

The tables list the state on 2026-12-10.

## Waiting

The upstream issue or pull request is still open.

### SQLite

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/search/src/database.ts` | `sqliteMatch` | [SQLite unary +](https://www.sqlite.org/optoverview.html#disqualifying_where_clause_terms_using_unary_) | Remove unary `+` from the index name when supported SQLite engines start with FTS5 and use primary keys for both the mapping and app rows without the hint. |

### Node.js

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/agent/vitest.config.ts` | `test.execArgv` | [V8 WebAssembly compilation](https://v8.dev/docs/wasm-compilation-pipeline) | Supported Node.js versions can lazily compile and tier up PGlite without the `jit_page.has_value()` crash in the Invocation claim fencing tests. |
| `packages/queue/vitest.config.ts` | `test.execArgv` | [V8 WebAssembly compilation](https://v8.dev/docs/wasm-compilation-pipeline) | Supported Node.js versions can lazily compile and tier up PGlite without the `jit_page.has_value()` crash in the Cloudflare idempotency tests. |

### vite-doctor

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `patches/vite-doctor@0.9.4.patch` | `VITEHUB_GENERATED` | [vite-doctor](https://github.com/words-with-agents/vite-doctor) | Doctor recognizes unwritten plugins under `.vitehub/nuxt-build/nitro` after `nuxt prepare`. |

### Vite+

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/browser/vite.config.ts` | `browser` | Not reported. | A combined `vp pack` build emits `drivers/cdp.d.ts` even when `internal/host-driver` imports the driver before its entry resolves. |
| `packages/i18n/vite.config.ts` | `i18n` | Not reported. | A combined `vp pack` build emits `runtime.d.ts` even when `index` imports the runtime before its entry resolves. |
| `patches/@voidzero-dev__vite-plus-core@8.4.2000.patch` | `createGeneratePlugin` (`isEntry`) | Not reported. | The dts plugin of `vp pack` emits the declaration file of every entry, also when another entry imports it before Rolldown resolves the entry. |

### babel/babel

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `test/consumer/packed-app.ts` | `workspaceConfig` | [Babel Core 7.29.20](https://www.npmjs.com/package/@babel/core/v/7.29.20) requires `@babel/helpers@^7.29.20`. | Both packed Nuxt apps can install the matching helpers without the Babel 7 pin. |

### Vue Router

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/compress/src/vue.ts` | `replaceEncodedRoute` | [Vue Router's navigation implementation](https://github.com/vuejs/router/blob/v5.5.1/packages/router/src/router.ts) | `router.replace(string)` keeps the encoded fragment in `fullPath` and browser history, as `router.push(string)` does. |

### stackblitz/webcontainer-core

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/agent/src/internal/channel-simulation.ts` | `createSimulatedChatAdapter` | [webcontainer-core#1169](https://github.com/stackblitz/webcontainer-core/issues/1169) | A WebContainer keeps `AsyncLocalStorage` after the first `await`. Then the `AsyncLocalStorage.snapshot()` in the `initialize` override is not needed. |
| `packages/auth/src/web-container-cookies.ts` | `withWebContainerCookies` | Not reported. | The WebContainer preview proxy keeps `HttpOnly` `Set-Cookie` headers. Then Auth does not need to clear `HttpOnly`. |
| `packages/realtime/src/vite.ts` | `hubRealtime.configureServer` | Not reported. | The WebContainer preview proxy omits `Sec-WebSocket-Protocol` when the browser requests no subprotocol. An empty value makes the WebSocket server reject the upgrade. |

### Vivari

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/web-container/src/vivari-patch.ts` | `processTagPatches` | Not reported yet. | `Object.prototype.toString.call(process)` is `[object process]` in Vivari, as in Node. |
| `packages/web-container/src/vivari-patch.ts`, `packages/web-container/src/vivari.ts` | `cookiePatches`, `cookieShim` | Not reported yet. | A `document.cookie` write in a Vivari preview page reaches the cookie jar of the in-VM server, so the next request carries it, with its path, expiry, and deletion. |

### vercel/chat

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/agent/src/server/chat-delivery.ts` | `postChatStream` (the `adapter.postMessage(thread.id, fallback)` placeholder and `clearPlaceholder`) | [chat#1178](https://github.com/vercel/chat/issues/1178) (closed `not_planned` 2026-12-09; upstream invited a separate issue or pull request for per-post `fallbackStreamingPlaceholderText`) | Chat SDK adds a per-post fallback placeholder option on `StreamingPlanOptions`. |

### better-auth/better-auth

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/auth/src/access-policy.ts` | `createAccessPolicyPlugin` (the `auth` variable that is read when a check runs) | [better-auth#12711](https://github.com/better-auth/better-auth/issues/12711) | Better Auth keeps `ctx.internalAdapter` stable after `init`. Then the plugin can keep the context from `init`. |
| `packages/auth/src/admin-claim.ts` | `createAdminClaimPlugin` (the `use` function and its `reserveVerificationValue` call) | [better-auth#12710](https://github.com/better-auth/better-auth/issues/12710) | The Better Auth memory adapter rejects a second row with the same id. Then the lookup and the queue in one process are not needed. |

### netlify/primitives

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/blob/src/drivers/netlify-blobs.ts` | `createListPageFetcher` | [primitives#859](https://github.com/netlify/primitives/issues/859) | `store.list()` returns `size` and `last_modified`. Then the driver does not need to read the list endpoint and fetch metadata for each key. |
| `packages/blob/src/drivers/netlify-blobs.ts` | `createDriver` (`responseTypes`) | SDK stream results expose the body and object metadata, but not the HTTP content type. | `store.getWithMetadata()` exposes the response content type in stream mode. |

### netlify/async-workloads

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/queue/src/vite.ts` | `queueNetlifyModule` (the Node 24 message) | Not reported. `@netlify/async-workloads` 0.0.106 has no public tracker. | The Async Workloads build step finds workloads on Node 24. It reads `Dirent.path`, which Node 24 removed, so it finds no file. |

### vercel/vercel

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/blob/vite.config.ts` | `vercelOidcTokenReader` | [vercel#17770](https://github.com/vercel/vercel/issues/17770) | `@vercel/oidc` loads `jose` lazily. Then the `@vercel/oidc` alias is not needed. |

### benjamincanac/nuxt-agent-discovery

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `patches/nuxt-agent-discovery@0.9.0.patch` | `setupCloudflarePreset` | [nuxt-agent-discovery#65](https://github.com/benjamincanac/nuxt-agent-discovery/pull/65) | Agent Discovery lets ViteHub manage Worker routing for Markdown pages and keeps app rules. |
| `packages/docs/playground/nuxt.config.ts` | `run_worker_first` | [nuxt-agent-discovery#65](https://github.com/benjamincanac/nuxt-agent-discovery/pull/65) | `nuxt-agent-discovery` releases the pull request. Then the module sets these rules, and the `run_worker_first` list is not needed. |

### nodejs/performance

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/docs/src/runtime/files.ts` | `unpack` (the `node:zlib` branch) | [performance#134](https://github.com/nodejs/performance/issues/134) | `DecompressionStream` decodes as fast as `node:zlib`. Then `unpack` can use `DecompressionStream` only. |

### unjs/env-runner

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/internal/src/dev-peer.ts` | `viteHubDevPeerDevHandler` (and the module that signs a development request) | [env-runner#113](https://github.com/unjs/env-runner/issues/113) | The env-runner proxy passes the client address to the worker. Then the worker does not need the signed header. |

### made-in-common/forges

The forges project moved from `danielroe/forges`. The old links redirect to the new ones.

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/presets/src/github/auto-merge.ts` | `requestAutoMerge` (the `enablePullRequestAutoMerge` GraphQL call) | [forges#298](https://github.com/made-in-common/forges/issues/298) | forges can enable native auto-merge on GitHub. |
| `packages/presets/src/babysitter/github-rest.ts` | `readPulls` (the pull requests query by head or base branch) | [forges#299](https://github.com/made-in-common/forges/issues/299) | forges can filter pull requests by head and base branch. |
| `packages/presets/src/babysitter/server.ts` | `markDraftReady` (the `markPullRequestReadyForReview` GraphQL call) | [forges#300](https://github.com/made-in-common/forges/issues/300) | forges has a ready-for-review operation. |
| `packages/presets/src/babysitter/ci-recovery.ts` | `rerunFailedActions` (the `rerun` request for a cancelled run) | [forges#301](https://github.com/made-in-common/forges/issues/301) | forges can rerun a whole CI run. |
| `packages/presets/src/babysitter/server.ts` | `retestMissingRequiredChecks` (the `rerun` request for each run) | [forges#301](https://github.com/made-in-common/forges/issues/301) | forges can rerun a whole CI run. |
| `packages/presets/src/github/auto-merge.ts` | `readBaseCheckEvidence` (the `actions/runs` request with `head_sha`) | [forges#302](https://github.com/made-in-common/forges/issues/302) | forges can filter CI runs by commit. |

### nitrojs/nitro

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/content/src/preview.ts` | `defineContentPreviewPlugin` (the H3 fetch wrapper) | Nitro can capture its fetch handler before asynchronous plugins finish in development. | Nitro dispatches preview requests through the final fetch handler installed by plugins on all hosts. |
| `packages/vite-hub/src/cloudflare-assets-middleware.ts` | `workerRulesOverride` | Not reported. | Nitro replaces the project `run_worker_first` array with the inline array instead of joining them. |
| `packages/ui/src/nuxt.ts` | `inlineShikiWasm` | [nitro#5150](https://github.com/nitrojs/nitro/issues/5150) | Nitro stops Vite service environments from resolving the `unwasm` condition without unwasm. |
| `packages/vite-hub/src/internal/shared-runtime.ts` | `sharedRuntimePlugin` (the `__VITE_ENVIRONMENT_RUNNER_IMPORT__` call in the dev proxy) | Not reported. | Nitro has a public option that makes its service environments import chosen modules from the `nitro` environment in dev. |
| `packages/vite-hub/src/internal/framework-entry.ts` | `frameworkEntries` (the `react-router` entry) | Not reported. | Nitro serves the server build of React Router with no entry file from the app, or React Router has a Nitro adapter. |
| `packages/vite-hub/src/plugins.ts` | `deploymentNitroModule` (the `nitro.options.commands.deploy` assignment) | [nitro#5147](https://github.com/nitrojs/nitro/issues/5147) | `nitro deploy` works when a parent directory has a Wrangler config. |
| `packages/daemon/src/vite.ts` | `finalizeDaemonWrangler` | Nitro merges inline migrations before migrations from the Wrangler file. | Nitro can append a generated migration after the existing history in the default and named environments. |
| `packages/vite-hub/src/cloudflare-resources.ts` | `writeEachCronOnce` | Not reported. `writeWranglerConfig` merges the Nitro config and the project Wrangler config with `defu`, which joins the two `triggers.crons` arrays. | Nitro writes each cron of `triggers.crons` once when the Nitro config and the project Wrangler config list the same cron, in the default and named environments. |
| `packages/console/vite.config.ts` | Node public asset `routeRules` | Nitro sets `Vary: Accept-Encoding` only if the request accepts a supported compression format. | Nitro sets `Vary: Accept-Encoding` for all representations of a precompressed asset, including identity and 304 responses. |

### drizzle-team/drizzle-orm

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/vite-hub/src/internal/optional-owners.ts` | `resolvesPackage` (the `import.meta.resolve(packageName)` fallback) | [drizzle-orm#6695](https://github.com/drizzle-team/drizzle-orm/issues/6695) | `drizzle-orm/package.json` resolves to the manifest. |
| `packages/auth/src/schema.ts` | `postgresLiteralDefault` | Drizzle Kit 1.0.0-rc.6 | Drizzle Kit preserves strings such as `NULL` and whitespace when it writes PostgreSQL array defaults. |

### rolldown/rolldown

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/vite-hub/src/nuxt.ts` | `installNitroBuildPlugins` (the `createFileUrlPlugin()` entry, from `packages/internal/src/build/rolldown.ts`) | Not reported. | The WASI binding of Rolldown (`@rolldown/binding-wasm32-wasi`, used in WebContainers) resolves `file://` import specifiers. It keeps them as external imports now, with no warning, so a Nitro dev server loads the app file with Node and fails on an extensionless import. |
| `packages/docs/src/nuxt.ts` | `docsNuxtModule` (the `nitro.rolldownConfig` default in the `nitro:config` hook) | [rolldown#12386](https://github.com/rolldown/rolldown/pull/12386) (open) reserves the public export names first, and the reproduction builds on its branch. [Reproduction](https://github.com/onmax/repros/tree/repro/rolldown-duplicated-export/rolldown-duplicated-export): with `output.minifyInternalExports: false`, which Nitro sets, Rolldown 1.5.1 writes a chunk that exports two values under one name. In a docs site it is the `comark-ui` chart chunk, and the prerender build stops on `Duplicated export`. | The Rolldown of the lowest supported Nuxt and Nitro includes rolldown#12386 and builds the reproduction with `minifyInternalExports: false`. Then Nitro's own default can apply again. |

### nuxt/test-utils

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/database/src/nuxt.ts` | `hubDatabase` | [`defineVitestProject` config discovery](https://github.com/nuxt/test-utils/blob/v4.4.0/src/config.ts) | Nuxt Test Utils stops calling `nitro:config` for config discovery, or provides a public flag to tell discovery from a build. |

### onmax/comark-ui

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/docs/src/nuxt.ts` | `optionalKatexPlugin` | Not reported (`comark-mathml` 0.14.6 minifies `const KATEX = "katex"` into `` import(/* @vite-ignore */ `katex`) ``, so Rolldown fails when `katex` is not installed). | The lowest supported `comark-ui` depends on a `comark-mathml` release that keeps the optional `katex` import opaque to Rolldown. |
| `pnpm-workspace.yaml` | `overrides` for `comark-ui` and `comark-zoom` | [comark-ui#564](https://github.com/onmax/comark-ui/pull/564) | When a release includes `comark-ui/chat/vue` and `comark-ui/chat/style.css`, remove both overrides and update the `markdown-ui` catalog ranges and the `comark-ui` peer range of `@vite-hub/docs`. |
| `packages/content/vite.config.ts` | Bundle `comark-ui/editor` so Rich edits cannot replace shared link definitions with inline links. | [comark-ui#569](https://github.com/onmax/comark-ui/pull/569) | Externalize the editor when the lowest supported `comark-ui` marks reference links read-only. |

### comarkdown/comark

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/content/src/content-source.ts` | `markdownFrontmatter` (the `parseFrontmatter` call in `read`) | Not reported. Comark 0.10 ignores invalid YAML frontmatter and logs a warning. | The Comark frontmatter plugin can fail on invalid YAML. Then Content does not need to parse the frontmatter a second time. |
| `packages/content/src/source-paths.ts` | `restoreSlugSegments` | Not reported. `comark-content` 0.7 keeps accents and `&` in derived paths. | `comark-content` derives the same ASCII path segments as `slugify`. |
| `packages/content/src/content-hub.ts` | `contentHub` (the type assertion) | Not reported. `comark-content` 0.7 types `search`, `query`, and `media` only through plugin markers. | `contentHub` types the methods of the plugins that the instances use. |

### harlan-zw/nuxt-link-checker

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `patches/nuxt-link-checker@6.0.1.patch` | `extractPayload` and `prerender` | Not reported. `nuxt-link-checker` 6.0.1 stores sliced substrings of full prerendered HTML pages in `linkMap`, reads `ctx.contents` on non-HTML routes, and keeps `linkMap` alive after `prerender:done`. | `nuxt-link-checker` stops retaining full HTML strings in `linkMap` and clears `linkMap` after `prerender:done`. |

### vitest-dev/vitest

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `vitest.shared.ts` | `keepConfigWorkerLimit` | Not reported (Vitest 5.1.2 applies `VITEST_MAX_WORKERS` after the config, so a higher value overrides `fileParallelism: false` and a lower `maxWorkers`, and suites that must run serial run in parallel). | `VITEST_MAX_WORKERS` no longer overrides `fileParallelism: false` or a lower `maxWorkers` in the config. |

### vercel-labs/ui

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/vite-hub/src/console/runtime/components/console-rail.vue` | `goToPending`, `endGoTo`, `cancelGoTo` | [ui#2259](https://github.com/vercel-labs/ui/pull/2259) adds key sequences such as `g then i`. | The lowest supported `@ui-sdk/vue` runs key sequences. Then register each "Go to" chord as one shortcut. |

## Upstream closed, remove after the fix is in the lowest supported version

The upstream work is finished or replaced. Check the lowest supported version of the dependency, as the rules above say.

### nitrojs/nitro

`v3.0.261211-rc` and later include these fixes, while `nitro-compat` still allows `3.0.261102-rc` and `^3.0.261103-rc`.

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/database/src/internal/wrangler-output.ts` | `d1EntrySpec` (`identity: "binding"`, the merge by binding name) | [nitro#5145](https://github.com/nitrojs/nitro/issues/5145), fixed by [nitro#5146](https://github.com/nitrojs/nitro/pull/5146) (merged 2026-12-04) | The lowest supported Nitro has #5146. Remove only the merge by binding name. The placeholder and migrations rules stay. |
| `packages/docs/src/runnable/steps.ts` | `startFiles` (used by `restartsDevServer` and `DocsLearn.vue`) | [nitro#5038](https://github.com/nitrojs/nitro/issues/5038), fixed by [nitro#5037](https://github.com/nitrojs/nitro/pull/5037) (merged 2026-11-06) | The lowest supported Nitro has #5037. The fix only makes a Vite restart in the same process find a new `index.html`. It does not restart Vite. Keep a restart when a step adds or removes `index.html`, and change it from a full process restart to an in-process Vite restart. Do not delete `restartsDevServer` without that restart. |

### crouchcd/pkce-challenge

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/agent/src/vite.ts` | `resolveWorkerPackageAliases` | [pkce-challenge#50](https://github.com/crouchcd/pkce-challenge/pull/50) (merged 2026-07-30) | The lowest supported `@ai-sdk/mcp` depends on `pkce-challenge` 6.0.1 or newer, which has a `workerd` export. `pkce-challenge` 6.0.1 is released, but `@ai-sdk/mcp` 2.0.114 still depends on `^5.0.1`, and ViteHub pins `@ai-sdk/mcp` `2.0.114`. |

### nuxt/nuxt

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `test/registry-install/install.mjs` | `nuxtFiles` (the `unimport` override) | [nuxt#37601](https://github.com/nuxt/nuxt/pull/37601) | The fixture uses a Nuxt build that waits for component registration before it resolves `LazyIcon` with unimport 7.2. |

### nuxt/ui

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |

### onmax/comark-ui

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/docs/src/markdown.ts` | `docsBlocks` (the `diagrams: false` to `{ draw: false }` mapping) | [comark-ui#446](https://github.com/onmax/comark-ui/issues/446), fixed by [comark-ui#447](https://github.com/onmax/comark-ui/pull/447) (merged 2026-11-17, released in 0.14.3) | comark-ui keeps the authored `::diagram` SVG check when `diagrams: false` is set. In 0.14.3, `diagrams: false` drops the plugin, so the SVG renders unchecked. The default is fixed and the docs default no longer sets `diagrams`. |

### nuxt-modules/mcp-toolkit

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/vite-hub/src/nuxt.ts` | `viteHubNuxtModule` (the `nitro:config` hook that deletes `alias.h3`) | [mcp-toolkit#416](https://github.com/nuxt-modules/mcp-toolkit/pull/416) was closed as a duplicate, not merged. [mcp-toolkit#418](https://github.com/nuxt-modules/mcp-toolkit/pull/418) fixed the same bug (merged 2026-11-19). | The lowest supported `@nuxtjs/mcp-toolkit` is 0.24.4 (2026-11-25) or newer. ViteHub declares no range for this module, so older versions can still be installed. Set a range first, or keep the hook. |

### electric-sql/pglite

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/kv/src/runtime/database.ts` | `queryText` | `@electric-sql/pglite` 0.6.3 (fixes `TextDecoder("utf-8")` stripping leading UTF-8 BOMs in PGlite 0.5) | The lowest supported `@electric-sql/pglite` is 0.6.3 or newer. Staying on `^0.5.17` keeps existing file-backed PGlite 0.5 databases readable. |

## Kept on purpose

An upstream change exists, but it does not replace this code. Do not remove the code for it. Delete the row only when the code goes for another reason.

| File | Symbol | Upstream | Why the code stays |
| --- | --- | --- | --- |
| `packages/agent/src/server/chat-delivery.ts` | `postChatStream` (the `chatThread._adapter` Proxy around `stream`) | [chat#1178](https://github.com/vercel/chat/issues/1178) (closed `not_planned` 2026-12-09) | Chat SDK closed the request because adapters such as Slack and Telegram can switch to post-and-edit fallback after streaming starts, or buffer the full stream, so the SDK cannot expose native streaming upfront. Keep the proxy around `stream`. |
| `packages/agent/src/vite.ts` | `generatedNetlifyRuntimeHelpers` (`waitUntilFromContext`) | [nitro#5143](https://github.com/nitrojs/nitro/issues/5143), fixed by [nitro#5144](https://github.com/nitrojs/nitro/pull/5144) (merged 2026-11-25) | #5144 sets `req.waitUntil` in Nitro's own Netlify entries. `writeNetlifyAgentProviderOutput` bundles a separate entry, `viteHubAgentNetlifyFunction(request, context)`, that does not use them. It reads `context.waitUntil` itself. Keep that read unless the function moves to an entry that sets `request.waitUntil`. |
| `packages/vite-hub/src/hook-errors.ts` | `report` | [rolldown#11739](https://github.com/rolldown/rolldown/issues/11739), fixed by [rolldown#11744](https://github.com/rolldown/rolldown/pull/11744) (merged 2026-11-17) | The code has no handling of `url`. It prints a ViteHub diagnostic with its `fix`, which no bundler prints. #11744 makes Rolldown print the `url` of a plugin error, not `fix` or `docs`. The row records only that Rolldown dropped `url`. |
| `packages/internal/src/provider-failure.ts` | `kvCodes` (code `10014` as `conflict`) | [workers-sdk#14284](https://github.com/cloudflare/workers-sdk/issues/14284) | The issue was closed as a duplicate, and its fix pull request [workers-sdk#14286](https://github.com/cloudflare/workers-sdk/pull/14286) was closed without a merge. Code `10014` is a Cloudflare API error code, so the mapping is correct. |
| `packages/internal/test/provider-failure.test.ts` | `classifies a Cloudflare KV duplicate title as a conflict` | [workers-sdk#14284](https://github.com/cloudflare/workers-sdk/issues/14284) | The test keeps the error shape from that issue. It stays with the mapping above. |
| `packages/blob/src/drivers/files-sdk.ts` | `createFilesSdkDriver` (`sign`) | [Google Auth Library](https://github.com/googleapis/google-auth-library-nodejs) | The GCS SDK returns an error message, not a code, when credentials have no signing identity. Keep the mapping until the adapter reports this case as unsupported. |
