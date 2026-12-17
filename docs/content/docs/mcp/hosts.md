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

On MCP `2026-07-28`, the client sends the state of the tool call back with the answer, so any instance can continue. The instances check the signature of that state with `VITEHUB_SECRET`. Set the same secret on each instance.

On older revisions, a pending elicitation stays in the memory of the process that requested it. If you run multiple instances with a supported preset, route the client's follow-up to that same process.

## Authentication and origins per host

- With `mcp: true` (default `auth: true`), configure [Auth](/docs/auth/hosts) with `mcpOAuth()` from `vite-hub/auth/mcp`. Use `requestOrigin` in `defineAuth()` so `/.well-known/` OAuth discovery and `WWW-Authenticate` metadata return the deployed host origin.
- Relative `serverInfo.websiteUrl` and icon `src` paths starting with `/` resolve against the incoming request origin, so one build works across preview and production domains.
- If a host sits behind a TLS-terminating proxy, enable `advanced.trustedProxyHeaders` in Auth or set `vitehub({ publicUrl })` so discovery URLs use `https://`.

## Related pages

- [MCP server configuration](/docs/mcp/configure)
- [MCP server limits and errors](/docs/mcp/limits-and-errors)
- [Auth hosts](/docs/auth/hosts)
