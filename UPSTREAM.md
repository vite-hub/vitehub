# Upstream workarounds

Some code in ViteHub works around a bug or a gap in another project. Each workaround has one row here. A row names the file, the function or symbol that holds the workaround, the upstream link, and the condition that lets us remove it.

- When an upstream fix is released, remove the workaround in its own small pull request. Delete its row in the same pull request.
- When you add a workaround, add a row in the same pull request. Comments in code are deleted by the `vitehub/no-comments` rule, so this file is the only place that says when a workaround can go.
- A row names a symbol, not a line number. Line numbers change.

The tables list the state on 2026-12-04.

## Waiting

The upstream issue or pull request is still open.

### stackblitz/webcontainer-core

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/agent/src/internal/channel-simulation.ts` | `createSimulatedChatAdapter` | [webcontainer-core#1169](https://github.com/stackblitz/webcontainer-core/issues/1169) | A WebContainer keeps `AsyncLocalStorage` after the first `await`. Then the `AsyncLocalStorage.snapshot()` in the `initialize` override is not needed. |

### vercel/chat

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/agent/src/server/chat-delivery.ts` | `postChatStream` (the `chatThread._adapter` Proxy around `stream`) | [chat#1178](https://github.com/vercel/chat/issues/1178) | Chat SDK tells the caller whether native streaming was accepted. |
| `packages/agent/src/server/chat-delivery.ts` | `postChatStream` (the `adapter.postMessage(thread.id, fallback)` placeholder and `clearPlaceholder`) | [chat#1178](https://github.com/vercel/chat/issues/1178) | Chat SDK has a fallback option for each stream. |

### better-auth/better-auth

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/auth/src/access-policy.ts` | `createAccessPolicyPlugin` (the `auth` variable that is read when a check runs) | [better-auth#12711](https://github.com/better-auth/better-auth/issues/12711) | Better Auth keeps `ctx.internalAdapter` stable after `init`. Then the plugin can keep the context from `init`. |
| `packages/auth/src/admin-claim.ts` | `createAdminClaimPlugin` (the `use` function and its `reserveVerificationValue` call) | [better-auth#12710](https://github.com/better-auth/better-auth/issues/12710) | The Better Auth memory adapter rejects a second row with the same id. Then the lookup and the queue in one process are not needed. |

### netlify/primitives

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/blob/src/drivers/netlify-blobs.ts` | `createListPageFetcher` | [primitives#859](https://github.com/netlify/primitives/issues/859) | `store.list()` returns `size` and `last_modified`. Then the driver does not need to read the list endpoint and fetch metadata for each key. |

### vercel/vercel

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/blob/vite.config.ts` | `vercelOidcTokenReader` | [vercel#17770](https://github.com/vercel/vercel/issues/17770) | `@vercel/oidc` loads `jose` lazily. Then the `@vercel/oidc` alias is not needed. |

### benjamincanac/nuxt-agent-discovery

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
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
| `packages/presets/src/babysitter/server.ts` | `markDraftReady` (the `markPullRequestReadyForReview` GraphQL call) | [forges#300](https://github.com/made-in-common/forges/issues/300) | forges has a ready-for-review operation. |
| `packages/presets/src/babysitter/ci-recovery.ts` | `rerunFailedActions` (the `rerun` request for a cancelled run) | [forges#301](https://github.com/made-in-common/forges/issues/301) | forges can rerun a whole CI run. |
| `packages/presets/src/babysitter/server.ts` | `retestMissingRequiredChecks` (the `rerun` request for each run) | [forges#301](https://github.com/made-in-common/forges/issues/301) | forges can rerun a whole CI run. |
| `packages/presets/src/github/auto-merge.ts` | `readBaseCheckEvidence` (the `actions/runs` request with `head_sha`) | [forges#302](https://github.com/made-in-common/forges/issues/302) | forges can filter CI runs by commit. |

### nitrojs/nitro

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/ui/src/nuxt.ts` | `inlineShikiWasm` | [nitro#5150](https://github.com/nitrojs/nitro/issues/5150) | Nitro stops Vite service environments from resolving the `unwasm` condition without unwasm. |
| `packages/vite-hub/src/plugins.ts` | `deploymentNitroModule` (the `nitro.options.commands.deploy` assignment) | [nitro#5147](https://github.com/nitrojs/nitro/issues/5147) | `nitro deploy` works when a parent directory has a Wrangler config. |

### drizzle-team/drizzle-orm

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/vite-hub/src/internal/optional-owners.ts` | `resolvesPackage` (the `import.meta.resolve(packageName)` fallback) | [drizzle-orm#6695](https://github.com/drizzle-team/drizzle-orm/issues/6695) | `drizzle-orm/package.json` resolves to the manifest. |

## Upstream closed, remove after the fix is released

The upstream work is finished or replaced. Remove the workaround when a release with the fix is the minimum that ViteHub supports. A row that says "released" can go now.

### nitrojs/nitro

All four fixes are merged. The latest Nitro release is `v3.0.261103-rc` (2026-11-03). It is older than every merge here, so none of these fixes is released yet. The repository requires `^3.0.261103-rc`.

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/agent/src/vite.ts` | `generatedNetlifyRuntimeHelpers` (`waitUntilFromContext`) | [nitro#5143](https://github.com/nitrojs/nitro/issues/5143), fixed by [nitro#5144](https://github.com/nitrojs/nitro/pull/5144) (merged 2026-11-25) | A Nitro release has #5144. Then the Netlify presets pass `context.waitUntil` and the generated function does not read it from the Netlify context. |
| `packages/database/src/internal/wrangler-output.ts` | `d1EntrySpec` (`identity: "binding"`, the merge by binding name) | [nitro#5145](https://github.com/nitrojs/nitro/issues/5145), fixed by [nitro#5146](https://github.com/nitrojs/nitro/pull/5146) (merged 2026-12-04) | A Nitro release has #5146. The placeholder and migrations rules stay. |
| `packages/docs/src/runnable/steps.ts` | `startFiles` (used by `restartsDevServer`) | [nitro#5038](https://github.com/nitrojs/nitro/issues/5038), fixed by [nitro#5037](https://github.com/nitrojs/nitro/pull/5037) (merged 2026-11-06) | A Nitro release has #5037. Then a Vite restart finds a new `index.html`. |

### crouchcd/pkce-challenge

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/agent/src/vite.ts` | `resolveWorkerPackageAliases` | [pkce-challenge#50](https://github.com/crouchcd/pkce-challenge/pull/50) (merged 2026-07-30) | `@ai-sdk/mcp` allows `pkce-challenge` 6.x. The fix is released in `pkce-challenge` 6.0.1, but `@ai-sdk/mcp` 2.0.110 still depends on `^5.0.1`. |

### nuxt/ui

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/docs/runtime/app/composables/docs-theme.ts` | `withDocsTheme` | [ui#7050](https://github.com/nuxt/ui/pull/7050) (merged 2026-09-29) | ViteHub moves to Nuxt UI v5, where `<UTheme>` merges `ui`. The latest Nuxt UI release is v4.13.1, so v5 is not released. |

### onmax/comark-ui

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/docs/src/markdown.ts` | `docsBlocks` (the `diagrams: false` default) | [comark-ui#446](https://github.com/onmax/comark-ui/issues/446), fixed by [comark-ui#447](https://github.com/onmax/comark-ui/pull/447) (merged 2026-11-17) | Released. comark-ui 0.14.3 and newer leave diagram fences as code unless the app turns drawing on, and the repository requires `^0.14.3`. The Kroki override can go now. |

### rolldown/rolldown

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/vite-hub/src/hook-errors.ts` | `report` (the note that Rolldown drops `url`) | [rolldown#11739](https://github.com/rolldown/rolldown/issues/11739), fixed by [rolldown#11744](https://github.com/rolldown/rolldown/pull/11744) (merged 2026-11-17) | Released in rolldown 1.3.3 (2026-11-18). Remove the `url` handling when the Rolldown that ViteHub supports is 1.3.3 or newer. |

### nuxt-modules/mcp-toolkit

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/vite-hub/src/nuxt.ts` | `viteHubNuxtModule` (the `nitro:config` hook that deletes `alias.h3`) | [mcp-toolkit#416](https://github.com/nuxt-modules/mcp-toolkit/pull/416) was closed as a duplicate, not merged. [mcp-toolkit#418](https://github.com/nuxt-modules/mcp-toolkit/pull/418) fixed the same bug (merged 2026-11-19). | Released in `@nuxtjs/mcp-toolkit` 0.24.4 (2026-11-25). Remove when ViteHub supports only 0.24.4 or newer. |

### cloudflare/workers-sdk

| File | Symbol | Upstream | Remove when |
| --- | --- | --- | --- |
| `packages/internal/src/provider-failure.ts` | `kvCodes` (code `10014` as `conflict`) | [workers-sdk#14284](https://github.com/cloudflare/workers-sdk/issues/14284) | Nothing replaced it. The issue was closed as a duplicate, and its fix pull request [workers-sdk#14286](https://github.com/cloudflare/workers-sdk/pull/14286) was closed without a merge. The mapping is correct for the Cloudflare API, so keep the code and delete this row. |
| `packages/internal/test/provider-failure.test.ts` | `classifies a Cloudflare KV duplicate title as a conflict` | [workers-sdk#14284](https://github.com/cloudflare/workers-sdk/issues/14284) | The test keeps the error shape from that issue. Keep the test and delete this row with the row above. |
