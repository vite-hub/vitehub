---
title: How ViteHub works
description: Understand the few parts that connect application code, server features, and Agents.
navigation.title: How ViteHub works
navigation.order: 6
icon: i-lucide-map
---

ViteHub connects your server routes to your host's resources through one config. Enable features in `vite.config.ts` or `nuxt.config.ts`, import their `vite-hub/*` APIs, and the build prepares the routes, types, and host bindings.

| Layer | Role | Tutorial |
| --- | --- | --- |
| Config and host | Select the features and where they run | [Installation](/docs/getting-started/installation) |
| Server Primitives | Give your routes APIs for work such as saving a setting | [First Server Primitive](/docs/getting-started/first-server-primitive) |
| Agents and Capabilities | Run a function or model with the tools you allow | [First Agent](/docs/getting-started/first-agent) |

## Server features belong to your application

A Server Primitive is a portable API for one server feature, such as KV. Call it directly from any route without an Agent.

In [First Server Primitive](/docs/getting-started/first-server-primitive), the route imports `kv` from `vite-hub/kv` and checks `[error, value]`. On Node, KV writes local files under `.vitehub/data/kv`. On Cloudflare, the same route can target a Workers KV binding. Configuration changes the provider while the import stays fixed. Provider limits still apply and live on each feature's host and error pages.

Pick features by intent in [Server Primitives](/docs/getting-started/server-primitives).

## Definitions give state and work a name

Some features need a Definition file. `server/agents/greeting.ts` declares an Agent named `greeting`, and `server/queues/` files declare background handlers. ViteHub discovers these files by path, enables their features, and writes their types to `.vitehub`.

Your routes call the named feature instead of generated provider files. Read [Definition discovery](/docs/development/definition-discovery) to check naming rules.

## Agents use the same server features

An Agent runs a function, a model, or a coding tool. An Invocation is one run of that Agent.

In [First Agent](/docs/getting-started/first-agent), a route calls `greeting` and checks `[error, result]`. The Agent runs a local function, so you can test the route without an API key. To use a model later, change the Driver in the Agent file.

Agents do not inherit server access automatically. A Capability grants one selected operation. The [KV capability](/docs/kv/agent-capability) lets an Agent read settings while your routes still call `kv` directly. Grant only what the Agent needs. Your server decides who can invoke it and what resources it can reach.

Follow [your first Agent](/docs/getting-started/first-agent), then read [Capabilities](/docs/agents/capabilities) and [Invocations](/docs/agents/invocations).

## Choose the next page by your task

Each feature owns its tutorial, task guides, host notes, and API reference.

- [Server Primitives](/docs/getting-started/server-primitives) maps every primitive by user intent.
- [Build and deploy](/docs/getting-started/build-and-deploy) connects local setup to deployment.
- [Workspaces and Sources](/docs/workspace/concepts) cover writable files and read-only mounts.
- [Invoker identity](/docs/agents/invokers) covers the trusted caller of an Agent run.
- [Runtime policy](/docs/agents/runtime-policy) covers approval decisions and recorded events.
- [Frameworks](/docs/frameworks) and [Hosts](/docs/hosts) cover setup and deployment configuration.

Browse [Learn](/learn) to pick a result to build, or open the [documentation catalog](/docs) to find an API.
