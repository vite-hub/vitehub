---
title: Content hosts
description: Choose the right Database and Blob storage combination for ViteHub Content on Cloudflare, Vercel, Netlify, Deno, and Node.
navigation.title: Hosts
navigation.order: 5.5
icon: i-lucide-cloud-cog
---

Your `server/content.ts` Definition and `useContent()` calls stay the same across hosts. Only the backing storage changes per host.

## Host storage matrix

Editable Content keeps document refs and metadata in a SQLite-compatible [Database](/docs/database) and stores file payloads in [Blob](/docs/blob) (or in a GitHub store, which replaces Blob while still using the Database).

| Host | Support | Storage pairing |
| --- | --- | --- |
| `vite dev` | Native | Local SQLite in `.vitehub/data/database/` and local filesystem Blob, with live file watching for local Sources. |
| Cloudflare | Native | Cloudflare D1 for refs and Cloudflare R2 for files. |
| Node and Docker | Native | Local SQLite (single host; mount `.vitehub/data`) or hosted libSQL, paired with a Blob store. |
| Vercel | Explicit | Hosted libSQL or authenticated D1 HTTP, paired with Vercel Blob. |
| Netlify | Explicit | Hosted libSQL or authenticated D1 HTTP, paired with Netlify Blobs. |
| Deno | Explicit | Hosted libSQL or authenticated D1 HTTP, paired with an S3-compatible Blob store. |

## Production checks

- Apply Content Database migrations on the deployed database before traffic hits production (`vitehub database generate` and `vitehub database migrate`).
- On Cloudflare Workers, Vercel, Netlify, and Deno, never rely on local filesystem storage for editable Content because serverless filesystems are read-only or ephemeral.
- When serving a [Content MCP server](/docs/content/seo#page-mcp-server) (`seo: { mcp: true }`), ensure its route does not collide with an app MCP server (`SOURCE_B0010`).

## Related pages

- [Content configuration](/docs/content/configure)
- [Content limits and errors](/docs/content/limits-and-errors)
- [Database hosts](/docs/database/hosts)
- [Blob hosts](/docs/blob/hosts)
