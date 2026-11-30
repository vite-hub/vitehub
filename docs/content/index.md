---
title: "ViteHub: The server layer for Vite apps"
description: Add databases, KV, uploads, queues, auth, and AI Agents to Vite or Nuxt. Deploy to Cloudflare, Vercel, or Node. Netlify and Deno are experimental.
---

# The server layer for Vite apps.

Add databases, KV, uploads, queues, auth, and AI Agents with one API. Deploy Vite or Nuxt to Cloudflare, Vercel, or Node.

Install vite-hub in this app, add one KV route that saves and reads a value, and run it. Follow https://vitehub.dev/docs/getting-started/first-server-primitive

- [Start building](/docs/getting-started/first-server-primitive)
- [Read the docs](/docs)
- [Coming from NuxtHub?](/docs/compare/nuxthub#migrate-from-nuxthub)

The route stays the same on each host, and the host picks the provider. For KV, Cloudflare uses Workers KV, Vercel uses Upstash, and Node uses fs-lite, Redis, or Postgres. Queue is not supported on Netlify or Deno. Netlify and Deno are experimental. Check the [support matrix](/docs/frameworks-hosts/support-matrix).

## Primitives

- Data: [KV](/docs/kv), [Database](/docs/database), [Blob](/docs/blob), [Sync](/docs/sync), [Device](/docs/device), [Workspace](/docs/workspace)
- Background work: [Queue](/docs/queue), [Workflow](/docs/workflows), [Schedule](/docs/schedule), [Webhooks](/docs/webhooks), [Email](/docs/email)
- Users and access: [Auth](/docs/auth), [Connections](/docs/connections), [Rate Limit](/docs/rate-limit), [Forms](/docs/forms)
- Agents: [Agent](/docs/agents), [Channels](/docs/channels), [AI Gateways](/docs/gateways), [Choices](/docs/choices), [MCP server](/docs/mcp), [UI](/docs/ui)
- Content: [Content](/docs/content), [Source](/docs/source), [CMS](/docs/cms), [i18n](/docs/i18n), [Comments](/docs/comments), [Realtime](/docs/realtime)
- Operate: [Env](/docs/env), [Logs](/docs/logs), [Sandbox](/docs/sandbox), [Browser](/docs/browser), [Shell](/docs/shell), [Forge](/docs/forge)

## Define an Agent in one file.

One server file sets what starts the Agent, what runs it, its files, and its tools.

1. A new GitHub pull request starts it.
2. Codex runs it. Claude Code also works.
3. Writable folder. A durable Store keeps it.
4. Tools: a browser and write access to KV.
5. Reads the KV that the Agent writes.

## Start with one route or one Agent.

0.x, APIs can change · Apache-2.0 · [Support matrix](/docs/frameworks-hosts/support-matrix)

- [Save your first KV value](/docs/getting-started/first-server-primitive)
- [Build your first Agent](/docs/getting-started/first-agent)
