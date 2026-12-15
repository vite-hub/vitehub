---
title: Server Primitives
description: Choose storage, background work, or another server API for your Vite or Nuxt app.
navigation.title: Server Primitives
navigation.order: 5
icon: i-lucide-server-cog
---

Server Primitives are portable APIs for storage, background work, auth, messaging, content, and UI. Call them from routes, handlers, or jobs. Agents are optional.

Start with [Installation](/docs/getting-started/installation) and [your first Server Primitive](/docs/getting-started/first-server-primitive), then pick a primitive by intent below or add one with [`vitehub add`](/docs/cli/project#add-a-feature).

## Pick the right primitive

### Store and sync data

| You need | Start with |
| --- | --- |
| Small values by key, such as settings, flags, cursors, or light state | [KV](/docs/kv) |
| Relational data, constraints, joins, migrations, or queryable history | [Database](/docs/database) |
| Uploads, generated artifacts, binary files, or object metadata | [Blob](/docs/blob) |
| Local-first synced tables with offline writes, reload persistence, and server authority | [Sync](/docs/sync) |
| Stored browser reads for a signed-in account that show the last answer, then refresh | [Device](/docs/device) |

### Run background and isolated work

| You need | Start with |
| --- | --- |
| Background delivery that returns before work finishes | [Queue](/docs/queue) |
| Durable long-running work with provider-tracked run state | [Workflows](/docs/workflow) |
| Static cron output | [Schedule](/docs/schedule) |
| Long-running work, such as a stream reader, run by one server at a time with saved state | [Daemon](/docs/daemon) |
| Isolated provider-managed execution | [Sandbox](/docs/sandbox) |
| Controlled Unix-like command sessions | [Shell](/docs/shell) |
| Provider-backed browser sessions, screenshots, DOM inspection, or live handoff | [Browser](/docs/browser) |

### Manage access, secrets, and traffic

| You need | Start with |
| --- | --- |
| Public, server, build-time, runtime, or secret env values | [Env](/docs/env) |
| Application users, sessions, Better Auth routing, or guarded app routes | [Auth](/docs/auth) |
| Provider accounts the app owns, with OAuth refresh, access rules, and call activity | [Connections](/docs/connections) |
| GitHub App tokens and GitHub, GitLab, or Forgejo access from one set of env names | [Forge](/docs/forge) |
| Request budgets spent before expensive server work starts | [Rate Limit](/docs/rate-limit) |

### Send messages and collaborate

| You need | Start with |
| --- | --- |
| Outbound transactional messages with provider-neutral delivery | [Email](/docs/email) |
| Named outbound destinations, such as Telegram or Teams, behind selected connectors | [Channels](/docs/channels) |
| Outbound app events to outside URLs with HMAC signatures, retries, and debouncing on [supported hosts](/docs/webhooks/hosts) | [Webhooks](/docs/webhooks) |
| Collaborative Markdown editing, presence, and Workspace checkpoints | [Realtime](/docs/realtime) |

### Manage content and files

| You need | Start with |
| --- | --- |
| Persistent file-tree state, snapshots, diffs, rules, or sessions | [Workspace](/docs/workspace) |
| Read-only retrieval from files, globs, GitHub, markdown, MCP, or custom loaders | [Source](/docs/source) |
| Parse, query, search, and serve content from Sources | [Content](/docs/content) |
| Editable Markdown, JSON, and YAML documents published from the Console to the site or pull requests | [CMS](/docs/cms) |

### Build app interfaces and forms

| You need | Start with |
| --- | --- |
| UI for people and Agents, with ui-sdk parts, Agent-sent specs, and live pages | [UI](/docs/ui) |
| User input matched to declared options for filters, search facets, and command palettes | [Choices](/docs/choices) |
| Contact, feedback, or problem-report forms with spam guard, validation, inbox, and email | [Forms](/docs/forms) |
| Pinned team comments on live pages, with replies, resolution, and in-place Content edits | [Comments](/docs/comments) |
| App translation with no message keys, collected for translators and served per locale | [i18n](/docs/i18n) |

### Route AI models, tools, and logs

| You need | Start with |
| --- | --- |
| AI model routing through Vercel AI Gateway, Cloudflare AI Gateway, OpenRouter, or Ollama | [AI Gateways](/docs/gateways) |
| App MCP server for tools, prompts, or resources in `server/mcp/`, with MCP OAuth | [MCP server](/docs/mcp) |
| Structured events with Evlog, and inspection of an existing log backend | [Logs](/docs/logs) |

## Call a feature from a route

Most primitives use the same `vite-hub/*` import on every host. The build connects it to your chosen provider.

This route runs in the Vite or Nuxt app from Installation with KV enabled, serving `PUT /api/settings`. Keep the explicit `vite-hub/server` imports.

```ts [server/api/settings.put.ts]
import { defineEventHandler, readBody } from 'vite-hub/server'
import { kv } from 'vite-hub/kv'

export default defineEventHandler(async (event) => {
  const [error] = await kv.set('settings', await readBody(event))
  if (error) throw error
  return { ok: true }
})
```

The route uses the configured KV driver. The [KV tutorial](/docs/kv/get-started) adds configuration, a read route, and a request to run.

## Add a Definition when the feature needs one

A Queue needs a handler Definition, and a Database needs a schema Definition. Each tutorial shows the file to create, and ViteHub discovers it automatically.

See [Definition discovery](/docs/development/definition-discovery) for names, [File conventions](/docs/reference/file-conventions) for paths, and [Configuration](/docs/reference/config-options) for options.

## Give an Agent a selected operation

Your routes call each feature directly. An Agent needs a Capability for one selected operation, such as the [KV capability](/docs/kv/agent-capability) for stored values or the [Workspace capability](/docs/workspace/agent-capability) for files.

Grant only what the Agent needs, with explicit scope, write mode, and approval policy. See [Capabilities](/docs/agents/capabilities) for options and [How ViteHub works](/docs/getting-started/how-vitehub-works) for how primitives and Agents share one app.

## Choose a host

Your host sets the default providers and limits behind each API. Pick a host in [Build and deploy](/docs/getting-started/build-and-deploy), read the feature's Hosts page, and check generated bindings before connecting production data.
