---
title: Logs hosts
navigation.title: Hosts
navigation.order: 5
description: "Where ViteHub Logs captures events: Nitro 3 local capture, Cloudflare Worker observability, and an existing backend on Vercel and other hosts."
icon: i-lucide-logs
---

Local Evlog capture supports Nitro 3, in Vite, in Nuxt 4.7 with the `nitro` package, and in Nuxt 5, and registers `evlog/nitro/v3`. Import the request logger from `evlog/nitro/v3`.

## Cloudflare

ViteHub turns on native Worker observability in the generated Cloudflare config. Your own observability settings win. Native capture gives the Console no query adapter.

## Vercel and other hosts

Keep the host's logging and Evlog export, and connect a `LogSource` to its query API for Console and CLI access (that backend sets retention, permissions, and queryable fields). Production builds reject local `logs: true` capture; use a source module or disable Logs for the build. See [Read an existing backend](/docs/logs/configure#read-an-existing-backend).
