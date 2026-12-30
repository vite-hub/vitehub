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

## How it works

::how-it-works
### [Add fields to the event](/docs/logs/server-api#fields-that-vitehub-adds)

Each request has one event. Other primitives add their fields to it too.

```ts [server/api/status.get.ts] {2} fragment
export default defineHandler((event) => {
  useLogger(event).set({ message: 'Status checked', deployment: { environment: 'development' } })
  return { ok: true }
})
```

| Field | Added by |
| --- | --- |
| `message`, `deployment` | Your route |
| `user` | `requireAuth()`, when it finds a signed-in user |
| `database` | A request that calls a database |
| `rateLimit` | A request that a Rate Limit refuses |

### [Report a caught error](/docs/logs/configure#report-a-caught-error)

Turn on `observability.browserErrors`, and errors from the browser reach your server logs.

```ts [app/utils/save-order.ts] {2} fragment
catch (error) {
  reportBrowserError(error, { action: 'save-order', fields: { orderId } })
  return false
}
```

```json
{
  "browserError": {
    "kind": "handled", "path": "/orders", "level": "error",
    "action": "save-order", "fields": { "orderId": "ord_42" }
  }
}
```

### [Read your production logs](/docs/logs/configure#read-an-existing-backend)

In production, your backend keeps the events. The CLI and the Console query it.

```ts [vite.config.ts] {2} fragment
vitehub({
  logs: command === 'serve' ? true : { source: './server/logs.ts' },
}),
```

| Where | Events come from | Kept |
| --- | --- | --- |
| Dev server | Memory | The last 256, until a restart |
| Production | `server/logs.ts` | As long as your backend keeps them |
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
