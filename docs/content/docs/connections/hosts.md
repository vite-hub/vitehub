---
title: Connections hosts
description: Deploy ViteHub Connections across Cloudflare, Vercel, Netlify, Deno, and Node with encrypted Database storage and proxy origins.
navigation.title: Hosts
navigation.order: 6
icon: i-lucide-cloud-cog
---

Connections runs on every Nitro host (`cloudflare`, `vercel`, `netlify`, `deno`, `node`) and in `vite dev`. Grants are encrypted with AES-GCM and stored in the host's [Database](/docs/database), which also provides atomic leases for rotating refresh tokens.

## Required runtime setup

| Requirement | Development (`vite dev`) | Production (`cloudflare`, `vercel`, `netlify`, `deno`, `node`) |
| --- | --- | --- |
| Database | Local SQLite (enabled automatically) | Host Database (D1, hosted libSQL, or Postgres) with Connections migrations applied. |
| `VITEHUB_CONNECTIONS_KEY` | Auto-generated or read from `.env` | Required secret in runtime env (`CONNECTIONS_NOT_CONFIGURED` if missing). Changing keys sets existing grants to `needs-reconnect`. |
| Management routes | Mounted automatically | Disabled by default (only Console-initiated callbacks mount). Enable explicitly with `connections: { management: true }` or `{ management: { actor } }`. |
| Public origin | `http://localhost` | Behind TLS-terminating proxies, set `vitehub({ publicUrl })` so origin checks (`CONNECTIONS_ORIGIN_REJECTED`) and OAuth callback URLs match the deployed HTTPS origin. |

## Production checks

- Keep `VITEHUB_CONNECTIONS_KEY` in Server Env or host secrets; never commit it or expose it to client code.
- ChatGPT credential export and import require HTTPS outside loopback origins (`CONNECTIONS_FORBIDDEN` over plain HTTP).
- When using a Vite `base` path, all connect, callback, management, and return URLs keep that base automatically.

## Related pages

- [Connections configuration](/docs/connections/configure)
- [Connections limits and errors](/docs/connections/limits-and-errors)
- [Database hosts](/docs/database/hosts)
