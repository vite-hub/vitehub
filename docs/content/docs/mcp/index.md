---
title: MCP server
layout: landing
landingTemplate: v2
navigation.title: Overview
description: Serve your app's own MCP server, so Agents such as Claude Code, Codex, or ChatGPT can call your code. Each file is one tool.
navigation.order: 1
icon: i-lucide-plug-zap
---

::product-hero{install="pnpm add @vite-hub/mcp" headline="Let external Agents call your app tools." tagline="Put `defineMcpTool()` files from `vite-hub/mcp` in `server/mcp/tools/` to serve stateless Streamable HTTP at `/mcp`."}
  :landing-demo{name="mcp"}
::

## How it works

::how-it-works
### [Define a tool](/docs/mcp/server-api#define-a-tool)

The file name is the tool name. Bad arguments never reach the handler.

```ts [server/mcp/tools/add.ts] {3} fragment
export default defineMcpTool({
  description: 'Add two numbers.',
  input: z.object({ a: z.number(), b: z.number() }),
  handler: ({ a, b }) => ({ sum: a + b }),
})
```

| The Agent sends | The Agent gets |
| --- | --- |
| `{ "a": 2, "b": 40 }` | `{ "sum": 42 }` |
| `{ "a": "2", "b": 40 }` | `Invalid arguments for add: a: …` |

### [Ask the person](/docs/mcp/server-api#ask-the-person-for-values)

The form opens in the MCP client, such as Claude or Cursor.

```ts [server/mcp/tools/share_drop.ts] {2} fragment
handler: async ({ drop }, { elicit }) => {
  const [error, answer] = await elicit(Invite, { message: `Who gets access to ${drop}?` })
  if (error) return `The answer is not valid: ${error.issues.map(issue => issue.message).join(' ')}`
  if (answer.action !== 'accept') return `The person did not share ${drop}.`
  return { drop, email: answer.data.email, role: answer.data.role }
},
```

| The person | `action` | The Agent gets |
| --- | --- | --- |
| Fills in the form | `accept` | `{ "drop": "plan", "email": "ben@example.com", "role": "editor" }` |
| Refuses | `decline` | `The person did not share plan.` |
| Does not answer in 10 minutes | `cancel` | `The person did not share plan.` |
::

## Use it when

| You need | Use |
| --- | --- |
| Exposing app tools to Claude Code, Codex, or ChatGPT | MCP server |
| Running an Agent inside your own app | [Agents](/docs/agents) |
| Managing deployed ViteHub apps from the Console | [ViteHub MCP](/docs/console/mcp) |

## Hosts

::support-matrix{rows="mcp"}
::

Runs on all Nitro hosts. [Configure MCP auth](/docs/mcp/configure).

## Limits

- Speaks Streamable HTTP (`2026-07-28`, `2025-11-25`, `2025-06-18`, and `2025-03-26`) over `POST` only. Browser visits redirect to [`serverInfo.websiteUrl`](/docs/mcp/configure) if set. Other methods return `405` after auth.
- Stateless with no MCP SDK, resource subscriptions, or list notifications; unsupported methods return JSON-RPC `-32601`.
- On Cloudflare Workers, Vercel, Netlify, and Deno Deploy, `elicit()` needs `VITEHUB_SECRET` and a client with MCP `2026-07-28`.

See [Limits and errors](/docs/mcp/limits-and-errors).

## Next

- [Give an Agent your first tool](/docs/mcp/get-started)
- [Read the server API](/docs/mcp/server-api)

::agent-only
Use the MCP server when the app must give its own tools to Agents. Install with `pnpm add @vite-hub/mcp`, set `auth` and `mcp: true` in the ViteHub options, add `mcpOAuth()` from `vite-hub/auth/mcp` to `server/auth.ts`, and add one `defineMcpTool()` default export for each file in `server/mcp/tools/`. Import it from `vite-hub/mcp`. Add prompts with `defineMcpPrompt()` in `server/mcp/prompts/` and resources with `defineMcpResource()` in `server/mcp/resources/`. Set `mcp.instructions` and `mcp.serverInfo` to name the server.

`mcp: true` without `auth` fails the build with `VITE_HUB_MCP_AUTH_MISSING`. Set `mcp: { auth: false }` only when anyone may call every tool. Use `defineMcpHooks()` in `server/mcp.ts` to map the caller to the app's own user and to log tool calls.

To ask the person for values during a tool call, call `elicit(form, { message })` from the second argument of the handler and read `[error, answer]`. With MCP `2026-07-28` clients, the handler runs again from the start after each answer, so call `elicit()` before side effects. On Cloudflare Workers or Vercel, set `VITEHUB_SECRET`; older clients work only on the dev server and on one-process Node, Bun, or Deno builds.

This is not the ViteHub MCP of the Console at `https://console.vitehub.dev/mcp`. Do not add an MCP SDK. Throw an error with a 4xx `status` to tell the Agent what to fix. Prove it with `vitehub inspect definitions --kind mcp-tool`, then with a real `tools/list` and `tools/call` request to `/mcp`.
::
