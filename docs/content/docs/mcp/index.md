---
title: MCP server
layout: landing
navigation.title: Overview
description: Serve your app's own MCP server, so Agents such as Claude Code, Codex, or ChatGPT can call your code. Each file is one tool.
navigation.order: 1
icon: i-lucide-plug-zap
---

::product-hero{headline="Let Claude Code, Codex, or ChatGPT call your app." tagline="Put `defineMcpTool()` files in `server/mcp/tools/` to serve stateless Streamable HTTP at `/mcp`."}
  :landing-demo{name="mcp"}
::

::code-tree
```ts [server/mcp/tools/add.ts]
import { defineMcpTool } from 'vite-hub/mcp'
import { z } from 'zod'

// The file name is the tool name: add
export default defineMcpTool({
  description: 'Add two numbers.',
  input: z.object({ a: z.number(), b: z.number() }),
  handler: ({ a, b }) => ({ sum: a + b }),
})
```

```bash [terminal]
# Connect Claude Code to the server of your app
claude mcp add --transport http my-app https://app.example.com/mcp

# List the tools that the build found
vitehub inspect definitions --kind mcp-tool
```
::

## Pick it when

Pick MCP server to expose tools to outside Agents. Pick Agents to run one inside your app.

::product-features
  :::product-feature-item{title="One file per tool" icon="i-lucide-file-code" to="/docs/mcp/server-api#define-a-tool"}
  Add tools, prompts, and resources under `server/mcp/`. Zod 4 or Valibot schemas check `input` before handlers run.
  :::

  :::product-feature-item{title="Require MCP OAuth by default" icon="i-lucide-key-round" to="/docs/mcp/configure#sign-in-with-mcp-oauth"}
  Needs `auth` on, and `mcpOAuth()` in `server/auth.ts`. Set `mcp: { auth: false }` only when every tool is public.
  :::

  :::product-feature-item{title="Stateless HTTP, no MCP SDK" icon="i-lucide-feather" to="/docs/mcp/limits-and-errors#protocol"}
  Stateless Streamable HTTP with no SDK, resource subscriptions, or pagination. Change `mcp.route` if Content serves `/mcp`.
  :::

  :::product-feature-item{title="Ask users during tool calls" icon="i-lucide-message-circle-question" to="/docs/mcp/server-api#ask-the-person-for-values"}
  Call `elicit()` in dev or one server process: Node, Bun, or `deno-server`. Not Workers, Vercel, Netlify, or Deno Deploy.
  :::
::

## Next

- [Set up MCP](/docs/mcp/get-started)
- [Configure MCP auth](/docs/mcp/configure)
- [Read MCP limits](/docs/mcp/limits-and-errors)

::agent-only
Use the MCP server when the app must give its own tools to Agents. Install `@vite-hub/mcp`, set `auth` and `mcp: true` in the ViteHub options, add `mcpOAuth()` from `vite-hub/auth/mcp` to `server/auth.ts`, and add one `defineMcpTool()` default export for each file in `server/mcp/tools/`. Import it from `vite-hub/mcp`. Add prompts with `defineMcpPrompt()` in `server/mcp/prompts/` and resources with `defineMcpResource()` in `server/mcp/resources/`. Set `mcp.instructions` and `mcp.serverInfo` to name the server.

`mcp: true` without `auth` fails the build with `VITE_HUB_MCP_AUTH_MISSING`. Set `mcp: { auth: false }` only when anyone may call every tool.

Use `defineMcpHooks()` in `server/mcp.ts` to map the caller to the app's own user and to log tool calls.

To ask the person for values during a tool call, call `elicit(form, { message })` from the second argument of the handler and read `[error, answer]`. It works on the dev server and on one-process Node, Bun, or Deno builds, not on Cloudflare Workers or Vercel.

This is not the ViteHub MCP of the Console at `https://console.vitehub.dev/mcp`. Do not add an MCP SDK. Throw an error with a 4xx `status` to tell the Agent what to fix.

Prove it with `vitehub inspect definitions --kind mcp-tool`, then with a real `tools/list` and `tools/call` request to `/mcp`.
::
