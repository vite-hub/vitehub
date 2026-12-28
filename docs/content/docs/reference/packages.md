---
title: Feature packages
description: Find the package that each ViteHub feature needs, keep the versions in line, and add host and provider SDKs.
navigation.order: 50.5
navigation.group: Learn
icon: i-lucide-boxes
---

`vite-hub` includes Env, Source, Logs, and the Console endpoint. Every other feature has its own package, so your app installs and loads only the features that it uses. This is the same for Nuxt and Vite. To set up an app first, read [Installation](/docs/getting-started/installation).

## Add feature packages

If you enable a feature and its package is missing, the build stops and prints one install command for every package the feature needs, including packages already brought in by another dependency:

```text [output/missing-package.txt]
[vitehub] The agent feature needs @vite-hub/agent. The workflow feature needs @vite-hub/workflow. Install them in your app with: pnpm add @vite-hub/agent @vite-hub/workflow
```

If an installed `@vite-hub/*` package version does not match `vite-hub`, the build stops with [`VITE_HUB_PACKAGE_VERSION_UNSUPPORTED`](/docs/development/diagnostics/vite_hub_package_version_unsupported). Keep all ViteHub packages on the same release, and change pnpm `overrides` that pin them too.

If `drizzle-orm` is outside the range of `vite-hub`, such as Drizzle 0.x, the Database feature and builds that load the Drizzle query adapter for Agent Invocations stop with [`VITE_HUB_PEER_VERSION_UNSUPPORTED`](/docs/development/diagnostics/vite_hub_peer_version_unsupported). Agent builds that do not load the adapter can keep an unrelated Drizzle version. pnpm can keep a version that the lockfile or another dependency already has, such as the 0.44 that `@nuxt/ui` brings in, and only warn. If the build needs Drizzle, add a supported version to your app:

```text [output/unsupported-drizzle.txt]
[VITE_HUB_PEER_VERSION_UNSUPPORTED] drizzle-orm 0.44.7 is installed, but vite-hub 0.3.1 supports drizzle-orm@1.0.0-rc.6 || 1.0.0-rc.6 || ^1.0.0. ViteHub imports modules that other versions do not have, so the build fails with a resolve error, such as `drizzle-orm/libsql/codecs` not exported.
```

If another third-party dependency version falls outside the range supported by your `vite-hub` release, the build continues and prints a warning with the supported range and install command:

```text [output/unsupported-package.txt]
[vitehub] @libsql/client 0.14.0 is installed, but vite-hub 0.3.1 supports @libsql/client@^0.18.0. Other versions can fail at runtime with errors that do not name the version. Update vite-hub to a release that supports these versions, or install supported versions in your app with: pnpm add '@libsql/client@^0.18.0'
```

## Packages of each feature

The CLI supports the features listed by `pnpm vitehub catalog`. To turn on one of those features, run [`vitehub add`](/docs/cli/project#add-a-feature). It shows the plan, installs the packages, and edits the config or creates a starter file.

```sh
pnpm vitehub add <feature>
```

<!-- install-table:start -->
For example, `pnpm vitehub add forms` creates a starter file in `server/forms/` and installs the packages for Forms and Database.

For features outside the CLI catalog, such as Presets, install the packages by hand. The table lists the packages for each feature.

| Feature | Add these packages |
| --- | --- |
| `agent` | `@vite-hub/agent` |
| `analytics` | `@vite-hub/analytics` |
| `auth` | `@vite-hub/auth better-auth @better-auth/drizzle-adapter drizzle-orm@1.0.0-rc.6` |
| `blob` | `@vite-hub/blob` |
| `browser` | `@vite-hub/browser` |
| `channels` | `@vite-hub/channels`, and `@vite-hub/agent` for built-in adapters from `vite-hub/channels/adapters` |
| `server/comments.ts` | `@vite-hub/comments` |
| `compress` | `@vite-hub/compress` |
| `connections` | `@vite-hub/connections @vite-hub/database drizzle-orm@1.0.0-rc.6` |
| Console with Agents | `@libsql/client drizzle-orm@1.0.0-rc.6` |
| `vite-hub/console/ui` | `@vite-hub/ui @json-render/core @json-render/vue @vueuse/core` |
| `server/content.ts` | `@vite-hub/content`, and `@vite-hub/cms` for the store of `collections`. Content uses the app's `comark`, `@comark/html`, and `comark-ui`, which pnpm and npm install with it |
| `daemon` | `@vite-hub/daemon` |
| `database`, and a Database Definition, Connections, or Comments, which turn Database on | `@vite-hub/database drizzle-orm@1.0.0-rc.6` |
| `vite-hub/choices` | `@vite-hub/choices` |
| `vite-hub/device` | `@vite-hub/device` |
| `email` | `@vite-hub/email` |
| `vite-hub/forge` | `@vite-hub/forge` |
| `server/flags.ts` | `@vite-hub/flags @vite-hub/database drizzle-orm@1.0.0-rc.6` |
| Forms | `@vite-hub/forms @vite-hub/database drizzle-orm@1.0.0-rc.6 valibot` |
| `server/quotas.ts` | `@vite-hub/quotas @vite-hub/database drizzle-orm@1.0.0-rc.6` |
| `vite-hub/gateways` | `@vite-hub/gateways` |
| `i18n` | `@vite-hub/i18n` |
| `kv`, and `cache: { driver: "kv" }` | `@vite-hub/kv` |
| `.template.md` imports | `@vite-hub/markdown-template` |
| `mcp` | `@vite-hub/mcp`, and with `auth` also `@better-auth/oauth-provider` |
| `server/payments.ts` | `@vite-hub/payments @vite-hub/database drizzle-orm@1.0.0-rc.6` |
| `vite-hub/presets/*` | `@vite-hub/presets @vite-hub/agent` |
| `webPush` | `@vite-hub/web-push` |
| `queue` | `@vite-hub/queue` |
| `rateLimit` | `@vite-hub/rate-limit` |
| `realtime` | `@vite-hub/realtime` |
| `sandbox` | `@vite-hub/sandbox` |
| `schedule` | `@vite-hub/schedule` |
| `server/search/` | `@vite-hub/search @vite-hub/database drizzle-orm@1.0.0-rc.6` |
| Sync | `@vite-hub/sync @vite-hub/database drizzle-orm@1.0.0-rc.6` |
| `vite-hub/ui` | `@vite-hub/ui` |
| `vite-hub/web-container` | `@vite-hub/web-container` |
| Webhooks | `@vite-hub/webhooks @vite-hub/database drizzle-orm@1.0.0-rc.6 @vite-hub/queue` |
| `workflow` | `@vite-hub/workflow` |
| `workspace` | `@vite-hub/workspace`, and `@vite-hub/shell` for shell commands |
| `vite-hub/docs/*` | `@vite-hub/docs` |

If you use Database, including for Connections, Comments, Forms, Sync, or Webhooks, run `pnpm add -D drizzle-kit@1.0.0-rc.6` to generate migrations. With npm, pass `--save-exact` for pinned Drizzle RC packages so `package.json` keeps the exact version instead of a `^` range. For example, run `npm install --save-exact drizzle-orm@1.0.0-rc.6` and `npm install -D --save-exact drizzle-kit@1.0.0-rc.6`.
<!-- install-table:end -->

Env is on by default. If the host cannot run a feature you turned on, the build fails. See [Hosts](/docs/hosts).

Some hosts and providers add an SDK, and the build names it in the same error. On Vercel, [Workflow](/docs/workflow/hosts) needs `@vercel/functions`, and Queue needs `@vercel/queue` and `@vercel/functions`. A Sandbox Task needs `@vercel/sandbox` on Vercel or `@cloudflare/sandbox` on Cloudflare, and also `typescript`. `queue: { driver: "postgres" }` needs `postgres`. A [native Vercel Workflow](/docs/workflow/configure#configure-the-host), such as a Workflow folder, also needs `workflow` and `@workflow/builders`. When they are missing, the build stops with `WORKFLOW_R0006` and prints the install command.

## Update ViteHub

Run `pnpm vitehub update` to move `vite-hub` and every `@vite-hub/*` package to the same release or a pkg.pr.new preview. See [Update ViteHub packages](/docs/cli/project#update-vitehub-packages).

## Install one package without `vite-hub`

To build a library or wire the server yourself, install individual `@vite-hub/*` packages. You then own the server entry and host setup. The tutorials do not use this path. Read the package README for it.

This install is smaller. For a Blob and Queue app with Nitro, H3, and Vite, using pnpm 12 on Linux:

| Install | Packages | `node_modules/.pnpm` |
| --- | --- | --- |
| `vite-hub` | 186 | 171 MB |
| `@vite-hub/blob @vite-hub/queue @vite-hub/env` | 87 | 80 MB |

`vite-hub` adds the CLI, the Console, `vitehub()` with its hosts, and its built-in features.

## Model and coding providers

Install a provider package only when you use it. Model Drivers need `ai` and the credentials in [Agent Drivers](/docs/agents/agent-drivers). The built-in coding Drivers use `@openai/codex@0.169.0` or `@anthropic-ai/claude-agent-sdk@0.3.326`. ViteHub bundles their runtime, so pnpm settings do not change.

A Node.js build copies native coding-provider packages for the OS, CPU, and Linux libc of the build machine. Build on the same type of machine that you deploy to.
