---
title: "ViteHub: The server layer for Vite apps"
description: Add databases, KV, uploads, queues, auth, and AI Agents to Vite or Nuxt. Deploy to Cloudflare, Vercel, or Node. Netlify and Deno are experimental.
---

# The server layer for Vite apps.

Add databases, KV, uploads, queues, auth, and AI Agents with one API. Deploy Vite or Nuxt to Cloudflare, Vercel, or Node.

## Install ViteHub

Give your coding agent this prompt.

> Read https://vitehub.dev, suggest primitives for a new project or migration steps for my existing app, and show me the plan before editing code.

Or run one command in your project folder.

- `pnpm add vite-hub nitro vite`
- `npm install vite-hub nitro vite`
- `bun add vite-hub nitro vite`
- `yarn add vite-hub nitro vite`

## Get started

- [Start with KV](/docs/getting-started/first-server-primitive)
- [Read the docs](/docs)
- [Migrate from NuxtHub](/docs/compare/nuxthub#migrate-from-nuxthub)

## Compare hosts

The route stays the same on each host. Some hosts pick a default provider. Others need app configuration.

- **KV:** Cloudflare defaults to Workers KV, Vercel to Upstash (with credentials), and Deno to Deno KV. Node and Netlify use an existing Postgres Database or fall back to fs-lite. To use Redis or Upstash on Node or Netlify, configure the store or set Upstash credentials.
- **Database:** Cloudflare defaults to D1 and Node to SQLite. On Node you can configure libSQL or Postgres. On Vercel, Netlify, and Deno, configure hosted libSQL, D1, or Postgres.
- **Blob:** Cloudflare defaults to R2, Vercel to Vercel Blob, Node to fs, and Netlify to Netlify Blobs. To use S3 on Node or Deno, configure an S3 store. Deno has no built-in Blob provider.
- **Queue:** Cloudflare defaults to Queues, Vercel to Vercel Queues, and Netlify to Async Workloads. Node uses an existing Postgres Database or falls back to the local driver. Queue is not supported on Deno.

Netlify and Deno are experimental. Check the [support matrix](/docs/hosts/support-matrix).

## Primitives

- Data: [KV](/docs/kv), [Database](/docs/database), [Blob](/docs/blob), [Sync](/docs/sync), [Device](/docs/device), [Workspace](/docs/workspace)
- Background work: [Queue](/docs/queue), [Workflow](/docs/workflow), [Schedule](/docs/schedule), [Daemon](/docs/daemon), [Webhooks](/docs/webhooks)
- Messages: [Email](/docs/email), [Web Push](/docs/web-push), [Channels](/docs/channels), [Realtime](/docs/realtime)
- Users and access: [Auth](/docs/auth), [Connections](/docs/connections), [Rate Limit](/docs/rate-limit), [Compress](/docs/compress)
- Product: [Forms](/docs/forms), [Flags](/docs/flags), [Analytics](/docs/analytics)
- Agents: [Agent](/docs/agents), [AI Gateways](/docs/gateways), [Choices](/docs/choices), [MCP server](/docs/mcp), [UI](/docs/ui)
- Content: [Content](/docs/content), [Source](/docs/source), [CMS](/cms), [i18n](/docs/i18n), [Comments](/docs/comments)
- Operate: [Env](/docs/env), [Logs](/docs/logs), [Sandbox](/docs/sandbox), [Browser](/docs/browser), [Shell](/docs/shell), [Forge](/docs/forge)
- Sell: [Payments](/docs/payments), [Quotas](/docs/quotas)
- Find: [Search](/docs/search)

## Define an Agent in one file.

This Agent reviews pull requests and can save the results in KV.

1. A new GitHub pull request starts the Agent. [Channels](/docs/channels/agent-channels)
2. This example uses Codex on Node.js. [Agent Drivers](/docs/agents/agent-drivers)
3. The Agent can edit files in its workspace. [Workspace](/docs/agents/workspace-context)
4. It can use a browser and write to KV. [Capabilities](/docs/agents/capabilities)
5. A server route lists keys from the same store. [KV Capability](/docs/kv/agent-capability)

## Start with one route or one Agent.

0.x, APIs can change · [Apache-2.0](https://github.com/vite-hub/vitehub/blob/main/LICENSE) · [Support matrix](/docs/hosts/support-matrix)

- [Save your first KV value](/docs/getting-started/first-server-primitive)
- [Build your first Agent](/docs/getting-started/first-agent)
