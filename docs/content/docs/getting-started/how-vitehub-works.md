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

A Server Primitive is a portable API for one server feature, such as KV. Call it directly from any route without an Agent. Configuration changes the provider (for example, local `.vitehub/data/kv` files on Node or a Workers KV binding on Cloudflare) while the `vite-hub/*` import stays fixed. Provider limits live on each feature's Hosts and error pages. Pick features by intent in [Server Primitives](/docs/getting-started/server-primitives).

## Definitions give state and work a name

Some features need a Definition file. `server/agents/greeting.ts` declares an Agent named `greeting`, and `server/queues/` files declare background handlers. ViteHub discovers these files by path, enables their features, and writes their types to `.vitehub`.

Your routes call the named feature instead of generated provider files. Read [Definition discovery](/docs/development/definition-discovery) to check naming rules.

## Agents use the same server features

An Agent runs a function, a model, or a coding tool, and an Invocation is one run of that Agent. Start with a local function Driver to test without an API key, then change the Driver in the Agent file to use a model.

Agents do not inherit server access automatically. A [Capability](/docs/agents/capabilities) grants one selected operation, such as the [KV capability](/docs/kv/agent-capability), while your routes still call `kv` directly. Grant only what the Agent needs. Your server decides who can invoke an Agent and what resources it can reach. See [Invocations](/docs/agents/invocations) for run lifecycle details.

Each feature owns its tutorial, task guides, host notes, and API reference. Continue with [Build and deploy](/docs/getting-started/build-and-deploy), [Frameworks](/docs/frameworks), [Hosts](/docs/hosts), [Workspaces and Sources](/docs/workspace/concepts), [Invoker identity](/docs/agents/invokers), or [Runtime policy](/docs/agents/runtime-policy), or browse [Learn](/learn) and the [documentation catalog](/docs).
