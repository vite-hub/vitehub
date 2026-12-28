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

## Use it when

| You need | Use |
| --- | --- |
| Exposing app tools to Claude Code, Codex, or ChatGPT | MCP server |
| Running an Agent inside your own app | [Agents](/docs/agents) |
| Managing deployed ViteHub apps from the Console | [ViteHub MCP](/docs/console/mcp) |

## Hosts

::support-matrix{rows="mcp"}
::

Runs in generated Nitro output on every host. [Configure MCP auth](/docs/mcp/configure).

## What you get

- [One file per tool](/docs/mcp/server-api#define-a-tool): add tools, prompts, and resources under `server/mcp/`. Standard Schema validates `input` before handlers run.
- [MCP OAuth by default](/docs/mcp/configure#sign-in-with-mcp-oauth): set up app `auth` and `mcpOAuth()` unless `mcp.auth` is `false`. Optional sign-in lets anyone call public tools only.
- [In-call elicitation](/docs/mcp/server-api#ask-the-person-for-values): call `elicit()` during a tool run to ask the user for missing values.
- [Hooks and API keys](/docs/mcp/server-api#resolve-the-caller-and-log-tool-calls): map callers and log tool calls in `server/mcp.ts`.
- [Tool evals](/docs/mcp/evals): run scripted cases and track tool list size in CI.

## Limits

- Speaks Streamable HTTP (`2026-07-28`, `2025-11-25`, `2025-06-18`, and `2025-03-26`) over `POST` only. After auth checks, other methods return `405`. A browser `GET` goes to [`serverInfo.websiteUrl`](/docs/mcp/configure) when it is set.
- Stateless with no MCP SDK, resource subscriptions, list notifications, or pagination; unsupported methods return JSON-RPC `-32601`.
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
