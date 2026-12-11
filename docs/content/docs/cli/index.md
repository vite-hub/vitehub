---
title: ViteHub CLI
description: Run package-owned development workflows through the local Vite config with the vitehub command.
navigation.title: Overview
navigation.order: 1
navigation.group: Learn
icon: i-lucide-terminal-square
---

The `vitehub` CLI is one entry point for developers and coding agents. It loads your Vite config and collects the commands and Provision Steps that each active ViteHub package contributes. The [`vite-hub` npm package](https://www.npmjs.com/package/vite-hub) ships one binary, `vitehub`, powered by `@vite-hub/cli`.

```bash [Terminal]
pnpm add vite-hub
pnpm vitehub --help
```

## Pages in this section

- [Command index](/docs/cli/commands): install help, available namespaces, and the complete table of every `vitehub` command.
- [Project commands](/docs/cli/project): create, add or remove features, link, deploy, manage Console accounts, and [update ViteHub packages](/docs/cli/project#update-vitehub-packages).
- [Server Primitive commands](/docs/cli/primitives): read and write Database, KV, Blob, Content, Env, Queue, Rate Limit, Schedule, Workflow, and Workspace data.
- [Agent commands](/docs/cli/agents): inspect Agent Definitions, talk to an Agent in dev, run Evals, and sync or replay Channel history.
- [Inspect, operate, and provision](/docs/cli/inspect): inspect final config, discovered Definitions, Provider Output, routes, and provision resources.
- [CLI troubleshooting](/docs/cli/troubleshooting): fix common command failures.
- [Diagnostics](/docs/cli/diagnostics): error codes for setup and CLI commands.

## Next steps

- [Provisioning](/docs/development/provisioning): provider resource ids.
- [Config options](/docs/reference/config-options): package integration switches.
- [Workspace](/docs/workspace): Workspace Sessions and write access.
