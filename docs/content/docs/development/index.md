---
title: Local development
description: Run ViteHub locally, inspect generated files, and verify the behavior you changed.
navigation.order: 30
navigation.group: Build
icon: i-lucide-terminal
---

Use this section to run a ViteHub app on your machine and check its behavior before you deploy it. ViteHub uses the same Vite config to discover Definitions, write generated files, and resolve Agent metadata in development and in production builds.

## Choose a local tool

| Tool | Use it for | Output to inspect |
| --- | --- | --- |
| Vite dev server | Definition discovery, server imports, Agent streams, and local providers | Terminal output and responses from your routes |
| [ViteHub CLI](/docs/cli) | Package-owned commands such as `inspect`, `agent dev`, `agent eval`, and `provision` | Exit code, terminal output, and optional JSON |
| [Local Console](/docs/console/development) | Discovered Agents, retained sessions, invocation events, and stored data | The **Console** link in the terminal at `/_vitehub/console/` |
| [Generated files](/docs/development/generated-files) | Registries, generated types, Provision State, and host output | `.vitehub/**` and the host's output folder |
| [Bundle reports](/docs/bundle) | Client and server size, startup code, and why each package is in a production build | `vitehub bundle` and `.vitehub/bundle/` |
| [Application tests](/docs/development/testing) | Server API behavior and app regressions with `vite-hub/test` | Test output |

## Run the local app

Start the app with its normal dev command, then run its tests and a production build. ViteHub integrations run during Vite startup, so discovery and generated files use the app root:

```bash [Terminal]
pnpm dev
pnpm test
pnpm build
```

## Inspect what ViteHub discovered

Run `vitehub inspect definitions` and `vitehub inspect output` while the app is configured; see [Inspect Definitions and Provider Output](/docs/cli/inspect#inspect-definitions-and-provider-output). They list discovered Definitions and generated host files without starting a server or calling a provider.

Use [`vitehub agent dev`](/docs/cli/agents#talk-to-an-agent-during-development) to talk to an Agent through the running dev server. Open the app in the [Console](/docs/console) when you need session search and invocation events in a browser.

## Verify before deploy

Run the narrowest check that covers the behavior you changed: `vitehub agent eval` for Agent behavior, `vitehub provision run --dry-run` for provider resources, and `pnpm build` when generated host output changed. [Verification](/docs/development/verification) explains each check and what it does not cover.

See [Troubleshooting](/docs/development/troubleshooting) when a check fails and [Errors and diagnostics](/docs/reference/errors-diagnostics) for failure families.
