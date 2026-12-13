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
| Encryption key | Set `VITEHUB_CONNECTIONS_KEY` in `.env` or the process environment. | Set `VITEHUB_CONNECTIONS_KEY` as a runtime secret, or set `VITEHUB_CONNECTIONS_KEYS` for rotation. |
| Management routes | Mounted automatically | Disabled by default (only Console-initiated callbacks mount). Enable explicitly with `connections: { management: true }` or `{ management: { actor } }`. |
| Public origin | `http://localhost` | Behind TLS-terminating proxies, set `vitehub({ publicUrl })` so origin checks (`CONNECTIONS_ORIGIN_REJECTED`) and OAuth callback URLs match the deployed HTTPS origin. |

## Production checks

- Keep `VITEHUB_CONNECTIONS_KEY` in Server Env or host secrets; never commit it or expose it to client code.
- The Database store requires a key in development and production. Without one, Connections reports `CONNECTIONS_NOT_CONFIGURED`.
- To rotate without breaking existing grants, deploy with `VITEHUB_CONNECTIONS_KEYS` set to the new key followed by a comma and the old key. Run `vitehub connections rotate-key --url <app>` to re-encrypt stored tokens before removing the old key. Removing it too early makes tokens sealed with it unreadable until you restore the key.
- ChatGPT credential export and import require HTTPS outside loopback origins (`CONNECTIONS_FORBIDDEN` over plain HTTP).
- When using a Vite `base` path, all connect, callback, management, and return URLs keep that base automatically.

## Related pages

- [Connections configuration](/docs/connections/configure)
- [Connections limits and errors](/docs/connections/limits-and-errors)
- [Database hosts](/docs/database/hosts)
