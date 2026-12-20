---
title: MCP server hosts
description: Deploy a ViteHub MCP server on Cloudflare, Vercel, Netlify, Deno, and Node, including OAuth discovery and elicitation limits.
navigation.title: Hosts
navigation.order: 6
icon: i-lucide-cloud-cog
---

A ViteHub MCP server mounts as a generated Nitro Streamable HTTP route (`POST /mcp` by default, honoring app base paths) on every host: Cloudflare Workers, Vercel, Netlify, Deno, Node/Docker, and `vite dev`.

## Host support

| Host or Nitro preset | Tools, prompts, and resources | Form elicitation (`elicit()`) |
| --- | --- | --- |
| `vite dev` | Supported | Supported (single dev process). |
| `node-server`, `node`, `node-middleware`, `bun`, `deno-server` | Supported | Supported. With clients older than `2026-07-28`, follow-up requests must reach the same server process. `host: 'deno'` uses `deno-server` by default. |
| Cloudflare Workers, Vercel, Netlify, Deno Deploy, `node-cluster` | Supported | Supported with `VITEHUB_SECRET`, for clients with MCP `2026-07-28`. Unsupported for older clients, also with sticky routing. |

For `2026-07-28`, set the same `VITEHUB_SECRET` on each instance so any instance can verify the signed elicitation state. On older revisions, route follow-up requests to the process that started the call.

## Authentication and origins per host

- With `mcp: true` (default `auth: true`), configure [Auth](/docs/auth/hosts) with `mcpOAuth()` from `vite-hub/auth/mcp`. Use `requestOrigin` in `defineAuth()` so `/.well-known/` OAuth discovery and `WWW-Authenticate` metadata return the deployed host origin.
- Relative `serverInfo.websiteUrl` and icon `src` paths starting with `/` resolve against the incoming request origin, so one build works across preview and production domains.
- If a host sits behind a TLS-terminating proxy, enable `advanced.trustedProxyHeaders` in Auth or set `vitehub({ publicUrl })` so discovery URLs use `https://`.

See [MCP server configuration](/docs/mcp/configure), [MCP server limits and errors](/docs/mcp/limits-and-errors), and [Auth hosts](/docs/auth/hosts).
