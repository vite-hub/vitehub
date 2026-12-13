---
title: Env hosts
description: How Public Env, Define Env, and Server Env load, validate, and deploy across Cloudflare, Vercel, Netlify, Deno, and Node.
navigation.title: Hosts
navigation.order: 6
icon: i-lucide-cloud-cog
---

Env runs on every Nitro host (`cloudflare`, `vercel`, `netlify`, `deno`, `node`) and in `vite dev`. Application imports (`#vitehub/env/public` and `useServerEnv()` from `vite-hub/env`) stay identical across hosts.

## Build-time vs runtime per host

- **`env.public` and `env.define`** resolve at build time and inline into the bundle on every host. Changing host variables after a build does not update them until you rebuild.
- **`env.server`** resolves from the host runtime environment on the server and never enters client bundles.

| Host | Server Env source | Startup validation timing |
| --- | --- | --- |
| `vite dev` | Process env and Vite `.env` files for the current mode | No startup check. `useServerEnv()` validates values when called, or run `vitehub env check` to check without starting the app. |
| Node and Docker | Process environment variables | On server startup; logs one `ENV_SERVER_VALUES_MISSING` warning if required values are absent and keeps serving. |
| Cloudflare Workers | Request Worker bindings (`env` bindings and secrets) | On the first request of each isolate, because bindings arrive per request. |
| Vercel, Netlify, Deno | Host runtime environment variables | On server startup (`ENV_SERVER_VALUES_MISSING` warning on missing required values). |

## Cloudflare deploys and secrets

`vitehub deploy` on Cloudflare always re-supplies the stage's local values, including existing Worker secrets, to prevent inheriting stale secrets from preview uploads. If an existing Worker secret has no local stage value, deploy stops with `SETUP_DEPLOY_ENV_STAGE_UNSAFE`. A generated `VITEHUB_SECRET` is stored in the stage's local env file with mode `600` on Unix.

## Pre-deploy check

Run `vitehub env check --stage production` before deploying to verify every required Server Env declaration is set for the target stage.

## Related pages

- [Env configuration](/docs/env/configure)
- [Env limits and errors](/docs/env/limits-and-errors)
- [App secret](/docs/env/app-secret)
