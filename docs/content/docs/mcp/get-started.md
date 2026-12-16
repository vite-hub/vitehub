---
title: Give an Agent your first tool
description: Turn on your app's MCP server, write one tool, and call it from Claude Code.
layout: tutorial
navigation.title: Get started
navigation.order: 2
icon: i-lucide-rocket
---

[MCP](https://modelcontextprotocol.io), the Model Context Protocol, is how Agents such as Claude Code, Codex, or ChatGPT call tools. Your app can serve its own MCP server at `/mcp`. Each file in `server/mcp/tools/` is one tool.

In this tutorial, you write a tool that adds two numbers and call it from Claude Code.

> [!NOTE] Before you start
> Start from the app in [Installation](/docs/getting-started/installation) and run commands from its root directory. To connect an Agent, you need [Claude Code](https://code.claude.com) or another MCP client.

This is not the Console's [ViteHub MCP](/docs/console/mcp). That one gives the people of your Console team the operations of your apps.

::tutorial-step{title="Turn it on"}
## Turn it on

:::copy-prompt
Add a ViteHub MCP server to this app with one tool in `server/mcp/tools/`, and keep its other ViteHub options. Follow https://vitehub.dev/docs/mcp/get-started#turn-it-on
:::

Install `@vite-hub/mcp`:

```bash pm [commands/install]
pnpm add @vite-hub/mcp
```

Turn on `mcp` in your ViteHub options. The MCP server needs sign-in by default. For this tutorial, `auth: false` turns sign-in off so you can connect without an account:

:::tabs{sync="framework"}
::::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: { mcp: { auth: false } },
})
```
::::

::::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [vitehub({ mcp: { auth: false } })],
})
```
::::
:::

> [!WARNING]
> With `auth: false`, anyone who knows the URL can call every tool. Before you deploy, remove `auth: false` and [sign MCP clients in](/docs/mcp/configure#sign-in-with-mcp-oauth).

::

::tutorial-step{title="Write a tool"}
## Write a tool

Create `server/mcp/tools/add.ts`:

```ts [server/mcp/tools/add.ts]
import { defineMcpTool } from 'vite-hub/mcp'
import { z } from 'zod'

export default defineMcpTool({
  description: 'Add two numbers.',
  annotations: { readOnlyHint: true },
  input: z.object({ a: z.number(), b: z.number() }),
  handler: ({ a, b }) => ({ sum: a + b }),
})
```

- The file name is the tool name, so this tool is called `add`.
- `description` tells the Agent what the tool does and when to use it.
- `readOnlyHint: true` tells clients that `add` changes no data. Use it only for read-only tools.
- `input` is a Standard Schema that also gives its JSON Schema, such as a Zod 4 object. The server checks the arguments before your handler runs.
- Returning an object sends the result to the Agent as both JSON text and `structuredContent`.

::

::tutorial-step{title="Inspect the tools"}
## Inspect the tools

List the tools that the build found:

```bash [commands/inspect]
vitehub inspect definitions --kind mcp-tool
```

In a Vite app, Vite DevTools lets you inspect every tool the server lists. **Run** is available only for tools with `annotations.readOnlyHint: true`, such as `add`.

If you already use Vite DevTools, skip the setup.

```bash pm [commands/install-devtools]
pnpm add -D @vitejs/devtools
```

In `vite.config.ts`, add `import { DevTools } from '@vitejs/devtools'`. Add `DevTools()` next to `vitehub(...)` in `plugins`.

Start the dev server with `pnpm dev`. Open **MCP client** in the Vite DevTools dock. Under **Tools**, select **add**. Enter `2` for `a` and `3` for `b`. Select **Run** to get `{ "sum": 5 }`. Open **Doctor** to check the tool definitions.

::

::tutorial-step{title="Connect an Agent"}
## Connect an Agent

If the dev server is not running, start it with `pnpm dev`. Add the server to Claude Code.

```bash [commands/connect]
claude mcp add --transport http my-app http://localhost:3000/mcp
```

Ask Claude Code to add 2 and 3 using the `my-app` tools. It calls `add` and gets `{ "sum": 5 }`.

::

## In production

In production, your server answers at `/mcp` on your app's domain, such as `https://app.example.com/mcp`. With `auth: false`, anyone who knows the URL can call every tool. Before you go to production, remove `auth: false`, set `auth` in your ViteHub options, and add `mcpOAuth()` so every caller needs an access token. See [Sign in with MCP OAuth](/docs/mcp/configure#sign-in-with-mcp-oauth).

::card-group
:::card{title="Configure" icon="i-lucide-sliders-horizontal" to="/docs/mcp/configure"}
Change the endpoint path and require OAuth sign-in for MCP clients.
:::

:::card{title="Server API" icon="i-lucide-code-2" to="/docs/mcp/server-api"}
See all `defineMcpTool()` options and handler return types.
:::

:::card{title="Limits and errors" icon="i-lucide-circle-alert" to="/docs/mcp/limits-and-errors"}
Check protocol support and fix build errors.
:::
::
