# vite-hub (`packages/vite-hub`)

Read [README.md](README.md) for the purpose of this doc and its rules. Paths are relative to `packages/vite-hub/`.

## Invariants

**An owner package loads only when the app turns its feature on.** Each `@vite-hub/*` owner package is an optional peer (`package.json:1254`, `:1363`), never a dependency. Load it through `importOptionalOwner`, which checks that the package is installed first (`src/internal/optional-owners.ts:135`, `src/internal/owner-modules.ts:65`). A top-level import of an owner package crashes `vitehub()` in an app that did not install it. A hard dependency made a Blob and Queue app install about 985 packages (#3197, `test/package.test.ts:350`).

**A `vite-hub/<feature>` import names the package to install.** `optionalOwnerImportsPlugin` matches the facade subpaths of `ownerFacadeFeatures` and fails with the `pnpm add` command (`src/internal/owner-modules.ts:178`, `:221`, #3273). When you add a facade subpath, add its feature to that table in the same change, or the app gets a bare resolve error (`test/owner-modules.test.ts:137`).

**Server files turn features on, and the build checks only enabled features.** `server/comments.ts` and `server/content.ts` turn their features on. Forms, Sync, and Webhooks need a Definition file directly in their server folder. Empty folders and test files do not require a package (`src/internal/owner-modules.ts:144-152`). `comments: false` next to `server/comments.ts` fails the build (`src/plugins.ts:2147`, `test/storage-defaults.test.ts:425`).

**Package checks run once per process and reset at each start.** `vitehub()` and the Nuxt module call `startPackageChecks()` (`src/index.ts:58`, `src/nuxt.ts:1748`), which clears the cache of the last start (`src/internal/optional-owners.ts:100-101`). Without the reset, a restart keeps reporting a package that the app installed since. Without the cache, each failed lookup walks every `node_modules` folder (#4045, `test/optional-owners.test.ts:337`, `:384`).

**A `@vite-hub/*` package of another release stops the build.** Other peers only warn, except `drizzle-orm`, which also stops the build (`src/internal/optional-owners.ts:70`, `:317-337`). pnpm overrides can install an older owner package, and a warning let a Worker deploy old code (#4650, #5064, `test/optional-owners.test.ts:216`, `:275`).

**ViteHub Vue composables lose a name clash.** Register them with `addNuxtVueImports` (`src/nuxt.ts:1651`), an `imports:context` addon with fallback priority (`packages/internal/src/build/nuxt-vue-imports.ts:17`, `:27`). An app or layer composable of the same name wins, with one warning (#5242, `test/nuxt-vue-imports.test.ts:6`). Do not push to `nuxt.options.imports.imports`.

**`trustProxy` reads only the last `X-Forwarded-For` value, and only on the Node host.** The proxy appends that value. Earlier values come from the client (`src/_internal/runtime/request-policy.ts:50`, `src/request-policy-vite.ts:53`, #4690, `test/request-policy.test.ts:38`). Auth and the rate limiter read the address that this policy sets.

**Nitro's config plugins run after ViteHub's**, whether `nitro()` comes before or after `vitehub()`. Nitro reads `config.nitro` one time, so ViteHub's Console routes and Workflow bindings are lost when Nitro reads first. Keep `nitroOrderPlugins()` last (`src/plugins.ts:2191`, `src/nitro-order.ts:13`, #3519, `test/nitro-order.test.ts:9`, `test/plugin-order-build.test.ts:54`).

**The Nuxt module replays only the plugins of the current command.** It skips a plugin whose string `apply` is another command, and passes `vitehubCliDiscovery` to the replayed config (`src/nuxt.ts:773`, `:787`). A replayed serve-only Console plugin wrote a second Workflow registry preamble (#3231, `test/nuxt-agent.test.ts:172`). Without the flag, a `vitehub` command rewrote the Nitro plugins of the running dev server (#3641, `test/nuxt.test.ts:2085`).

**Add ViteHub to Nitro `noExternals` only as the anchored `viteHubPackages` pattern** (`src/nuxt.ts:722`, `:734`). Nitro reads a string entry as an unanchored path pattern, so a project folder such as `~/vite-hub-shop` bundled every dependency and libSQL did not load (#5513, `test/nuxt.test.ts:1025`).

**Cloudflare development runs on Nitro's Node runner.** Nuxt sets `devServer.runner` to `node-worker` unless the app sets it (`src/nuxt.ts:1088`). The `cloudflare:workers` shims apply only when the runner is not `miniflare` (`src/cloudflare-node-dev.ts:28`). On workerd the shims for bindings never run (#3170, #5023, `test/nuxt.test.ts:3813`).

**A Cloudflare build has a fixed compatibility date.** The default is `defaultCloudflareCompatibilityDate` (`packages/internal/src/build/cloudflare.ts:12`), not the build day (`src/plugins.ts:956`). `NITRO_COMPATIBILITY_DATE` and an app date win, and `applyCloudflareNodeCompatOptOut` keeps an app's `no_nodejs_compat` (`src/plugins.ts:961`, #5030, `test/cloudflare-compatibility-date.test.ts:36`).

**A Cloudflare deploy uses the generated Wrangler config.** The deploy command passes `--config <output>/server/wrangler.json` (`src/plugins.ts:1005`, #3204), and `collapseWranglerConfigFile` keeps one entry per binding after Nitro merges the project config (`src/plugins.ts:1034`, #3175).

**One host decision for the whole build.** `resolveBuildHost` reads `VITEHUB_HOST`, then the `host` option, then the detected provider, then `node` (`packages/internal/src/deployment.ts:226`). In Nuxt, a missing `host` comes from `nitro.preset` (`src/nuxt.ts:1776`, #4672). A provider variable that names another host fails a production build (`src/plugins.ts:1335`, `test/vite.test.ts:1613`), and so does a Nuxt preset that disagrees (`test/nuxt.test.ts:602`, #5631).

**`vitehub()` is the only Database owner.** A `hubDatabase()` plugin next to it fails with `VITE_HUB_DATABASE_PLUGIN_CONFLICT` (`src/internal/cms-store-features.ts:258`, `:270`, #5851, `test/database-disabled.test.ts:161`, `:173`). Pass the options as `vitehub({ database })`.

**Generated code imports ViteHub by path or by a `vite-hub/*` subpath.** Under strict pnpm, the app does not list `@vite-hub/*`, so a bare import in a generated file does not resolve (`src/plugins.ts:2158`, #4887, `../../test/generated-imports.test.ts:38`). Import H3 values from `nitro/h3`, not from `h3`, because an `h3` value import turns on the Nitro v2 compatibility layer of Nuxt 5 (`src/cache.ts:2`, #4449, `../../test/nitro-h3-imports.test.ts:25`).

## Easy to break

- **The dev watcher.** ViteHub writes into `.vitehub/` while the dev server runs, so `generatedFilesWatchPlugin` ignores `.vitehub/**` (`src/plugins.ts:308-310`, #5059, `test/generated-files-watch.test.ts:12`).
- **`nitro/kv` in `vite-hub/cache`.** Load it lazily (`src/cache.ts:216`). A static import pulls in `unstorage`, which only apps with a KV store install.
- **The Forge check.** It runs only when server code selects `github()`, not for a shared runtime import (`src/plugins.ts:1754`, #5028, `test/forge-build-check.test.ts:70`).
- **Workers types in Nuxt.** Nuxt excludes `node_modules` in each tsconfig, so the module adds the types as `prepare:types` references, not as `include` entries (`src/nuxt.ts:1222`, #5090, `test/nuxt.test.ts:4390`).
- **`/_vitehub` on other hostnames.** A build serves the page tools and `/_vitehub` only on `publicUrl` origins and loopback (`src/console/runtime/server/site-entry.ts:149`, #5160, `test/console-site.test.ts:407`).

## Rejected designs

- **Owner packages as dependencies of `vite-hub`.** Each app installed every feature and its native build scripts (#3197).
- **Throw on a composable name clash.** An app composable such as `useChat` made the Nuxt module fail (#5242).
- **Bare `vite-hub` strings in `noExternals`.** Nitro matched them inside project folder names (#5513).
- **Nitro's default `wrangler deploy --cwd ./`.** It needs a `.wrangler/deploy` redirect that a copied output does not have (#3204).
- **A second Database owner next to `vitehub()`.** The Console, `vitehub database`, and the integrations each saw a different owner (#5851).

## Fast check

| Command (from the repository root) | Time |
| --- | --- |
| `corepack pnpm --dir packages/vite-hub run typecheck && corepack pnpm --dir packages/vite-hub exec vp test run test/optional-owners.test.ts test/owner-modules.test.ts test/nitro-order.test.ts test/request-policy.test.ts test/published-types.test.ts` | About 30 s with a cached build (9 s + 20 s) |

Before you push, also run the package `test` script, as [CONTRIBUTING.md](../CONTRIBUTING.md) says.
