---
title: i18n hosts
description: Deploy ViteHub i18n on Nitro 3 hosts across Cloudflare, Vercel, Netlify, Deno, and Node with build-time or Workspace translations.
navigation.title: Hosts
navigation.order: 6
icon: i-lucide-cloud-cog
---

i18n runs on every Nitro 3 host: Cloudflare Workers, Vercel, Netlify, Deno, and Node/Docker. It requires Nitro 3 request async context (`experimental.asyncContext`, enabled automatically by ViteHub).

## Framework and host requirements

| Runtime | Support | Notes |
| --- | --- | --- |
| Vite + Nitro 3 | Full | Supports build-time `locales/` catalogs and live `i18n.workspace` translations. |
| Nuxt 5 | Full | Supports build-time catalogs and live `i18n.workspace` translations. |
| Nuxt 4.7+ with `nitro` | Build-time catalogs | Use `i18n` without `i18n.workspace`. |

Unsupported hosts without Nitro 3 fail the build with [`I18N_UNSUPPORTED_HOST`](/docs/i18n/limits-and-errors#i18n_unsupported_host).

## Build-time vs live Workspace translations

- **Build-time catalogs (`locales/<locale>/segments/`):** Compiled into the server bundle on every host and loaded into memory at startup. Adding translations requires a rebuild in production; dev reflects saved records on reload.
- **Live translations (`i18n.workspace`):** Requires a Workspace store with retained history (Blob + Database or GitHub store, not the local store) so `draft` and `published` refs exist across server instances. Each server instance polls `published` at most once every 5 seconds.
- **Browser catalog route:** Browsers always fetch `/_vitehub/i18n/<locale>.json` from the origin root, ignoring any app base URL.

## Related pages

- [i18n configuration](/docs/i18n/configure)
- [i18n limits and errors](/docs/i18n/limits-and-errors)
- [Workspace hosts](/docs/workspace/hosts)
