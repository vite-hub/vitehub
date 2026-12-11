---
title: MCP server hosts
description: Deploy a ViteHub MCP server on Cloudflare, Vercel, Netlify, Deno, and Node, including OAuth discovery and elicitation limits.
navigation.title: Hosts
navigation.order: 6
icon: i-lucide-cloud-cog
---

A ViteHub MCP server mounts as a generated Nitro Streamable HTTP route (`POST /mcp` by default, honoring app base paths) on every host: Cloudflare Workers, Vercel, Netlify, Deno, Node/Docker, and `vite dev`.

## Host support

| Host | Tools, prompts, and resources | Form elicitation (`elicit()`) |
| --- | --- | --- |
| `vite dev` | Supported | Supported (single dev process). |
| Node and Docker (single process) | Supported | Supported (pending elicitations live in process memory). |
| Node (multi-instance) | Supported | Unsupported unless sticky routing sends follow-up requests to the same process. |
| Cloudflare Workers, Vercel, Netlify, Deno | Supported (stateless JSON responses) | Unsupported: elicitation waits in one process's memory and cannot cross serverless instances. |

## Authentication and origins per host

- With `mcp: true` (default `auth: true`), configure [Auth](/docs/auth/hosts) with `mcpOAuth()` from `vite-hub/auth/mcp`. Use `requestOrigin` in `defineAuth()` so `/.well-known/` OAuth discovery and `WWW-Authenticate` metadata return the deployed host origin.
- Relative `serverInfo.websiteUrl` and icon `src` paths starting with `/` resolve against the incoming request origin, so one build works across preview and production domains.
- If a host sits behind a TLS-terminating proxy, enable `advanced.trustedProxyHeaders` in Auth or set `vitehub({ publicUrl })` so discovery URLs use `https://`.

## Related pages

- [MCP server configuration](/docs/mcp/configure)
- [MCP server limits and errors](/docs/mcp/limits-and-errors)
- [Auth hosts](/docs/auth/hosts)
