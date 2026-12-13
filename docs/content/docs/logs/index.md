---
title: Logs
layout: landing
landingTemplate: v2
navigation.title: Overview
navigation.order: 1
description: "Structured request logs for Vite apps with Evlog. Capture events locally, read an existing backend, and inspect them in the Console and the CLI."
icon: i-lucide-logs
---

::product-hero{install="pnpm add evlog" headline="Inspect dev logs and query production backends." tagline="Add fields with `useLogger()` from `evlog/nitro/v3`, report client errors via `vite-hub/logs/client`, and query in Console or CLI."}
  :landing-demo{name="logs"}
::

## Use it when

| You need | Use |
| --- | --- |
| Structured request logs locally or from your backend | Logs |
| Durable application rows and queries | [Database](/docs/database) |
| Live inspection of deployments, routes, and runs | [Console](/docs/console) |

## Hosts

::support-matrix{rows="observability"}
::

[Compare Logs hosts](/docs/logs/hosts).

## What you get

- [Local dev capture](/docs/logs/get-started): set `logs: true` on Nitro 3 to buffer request events in memory.
- [Production log sources](/docs/logs/configure#read-an-existing-backend): use a `LogSource` module to query your existing backend.
- [Native Evlog options](/docs/logs/configure#evlog-options): set `redact` and `exclude` under `observability.evlog`. Register drains with Nitro's [`evlog:drain` hook](/docs/logs/server-api#local-buffer).
- [Browser error reports](/docs/logs/configure#log-browser-errors): enable `observability.browserErrors` for automatic reports. Then use `reportBrowserError()` for caught errors.
- [Console and CLI queries](/docs/logs/server-api#inspection): query with `vitehub logs list`, or follow events in Console Stream.

## Limits

- Local capture defaults to 256 entries of up to 16 KiB, configurable via `logs.maxEntries` and `logs.maxEntryBytes`. The buffer clears on restart. Production builds reject `logs: true`.
- Queries return 200 entries by default, 500 at most, with 512-character search and 4 MiB responses. Console holds 1,000 events; Stream polls every 2 seconds in follow mode.
- Browser error reports cap at 16 KiB bodies and 20 reports per minute per address per process.

See [Limits and errors](/docs/logs/limits-and-errors).

## Next

- [Capture your first log event](/docs/logs/get-started)
- [Read the server API](/docs/logs/server-api)

::agent-only
Use Logs for structured Evlog request events in development and for querying an existing production log backend through the Console and CLI.

Install `evlog` and enable `logs: true` only in development (`command === 'serve'` in Vite, `$development` in Nuxt). Production builds reject `logs: true`; configure `logs: { source: './server/logs.ts' }` exporting a `LogSource` module for production queries. Pass Evlog options under `observability.evlog`.

Add fields inside a Nitro 3 handler with `useLogger(event).set(...)` from `evlog/nitro/v3`. Attach Nostics diagnostics via `logger.set({ diagnostic: diagnostic.toJSON() })` so `name`, `why`, `fix`, and `docs` stay intact. For client-side reporting, set `observability.browserErrors: true` and call `reportBrowserError()` from `vite-hub/logs/client` for caught errors.

API error statuses: 400 invalid query, 409 expired cursor, 502 source failure. Browser error endpoint returns 204 accepted, 403 bad origin, 413 over 16 KiB, and 429 rate limited. Prove local capture by hitting a route that calls `useLogger(event).set(...)` and running `vitehub logs list --json`.
::
