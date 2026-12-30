---
title: Record your first event
description: Turn on Analytics, create its Database tables, open a page for an automatic page view, record a server event, and query both from the CLI.
layout: tutorial
codePanel: true
navigation.title: Get started
navigation.order: 2
icon: i-lucide-rocket
---

Analytics records events from the browser and the server, then lets you query counts, time series, rankings, and funnels. By default, events stay in your app's own [Database](/docs/database), and every page load records a `pageview` event.

In this tutorial, you turn on Analytics, create its tables, open a page in the browser, record an `order_paid` event from a server route, and read both back with the CLI.

> [!NOTE] Before you start
> Start with an app from [Installation](/docs/getting-started/installation) and run every command from the app root. You need no account or API key. Events go into the local SQLite database at `.vitehub/data/database/sqlite.db`.

::tutorial-step{title="Install and enable Analytics"}
## Install and enable Analytics

:::copy-prompt
Install ViteHub Analytics and its Database dependencies in this app and set `analytics: true` without changing existing ViteHub plugins or options. Follow https://vitehub.dev/docs/analytics/get-started#install-and-enable-analytics
:::

Install Analytics with the Database packages that store its tables and run migrations:

```bash pm [commands/install]
pnpm add @vite-hub/analytics @vite-hub/database drizzle-orm@1.0.0-rc.6
pnpm add -D drizzle-kit@1.0.0-rc.6
```

Set `analytics: true` in your ViteHub options. Keep your other plugins and options.

:::tabs{sync="framework"}
::::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: { analytics: true },
})
```
::::

::::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'

export default defineConfig({
  plugins: [vitehub({ analytics: true })],
})
```
::::
:::

- `analytics: true` uses the `database` driver by default and turns on `database` when it is unset.
- Automatic page views are on by default in Nuxt apps and in Vite apps with an `index.html`.

::

::tutorial-step{title="Create the Analytics tables"}
## Create the Analytics tables

The `database` driver adds two tables to your default Database: `vitehub_analytics_events` for events and `vitehub_analytics_salts` for daily visitor hashing secrets.

Generate the migration and apply it to your local database:

```bash [commands/migrate]
pnpm vitehub database generate
pnpm vitehub database migrate
```

- `vitehub database generate` adds the Analytics tables to your migration files.
- `vitehub database migrate` creates the tables in your local SQLite file.

Make sure both commands succeed before you start the server. Without these tables, Analytics returns [`ANALYTICS_TABLES_MISSING`](/docs/analytics/diagnostics/analytics_tables_missing).

::

::tutorial-step{title="Record a server event"}
## Record a server event

Create `server/api/orders.post.ts` to record an `order_paid` event when a checkout completes:

```ts [server/api/orders.post.ts]
import { analytics } from 'vite-hub/analytics'
import { defineEventHandler } from 'vite-hub/server'

export default defineEventHandler(async (event) => {
  const [error] = await analytics.track('order_paid', { plan: 'pro', total: 42 }, { event })
  if (error) console.error(error)
  return { ok: true }
})
```

- `analytics.track()` returns `[error, data]`. It does not throw on a storage error, so a tracking failure never breaks checkout.
- The second argument holds flat event properties: strings, finite numbers, booleans, or `null`.
- Passing `{ event }` lets ViteHub fill request fields such as path, country, device, and daily visitor hash, and registers the write with `waitUntil` when the host provides it.

::

::tutorial-step{title="Open a page and trigger the route"}
## Open a page and trigger the route

Start the dev server:

```bash [commands/start]
pnpm dev
```

1. Open your app in a browser (for example `http://localhost:3000/`). ViteHub records a `pageview` automatically.
2. In a second terminal in the same folder, call the order route:

```bash [commands/order]
curl -X POST http://localhost:3000/api/orders
```

::

::tutorial-step{title="Read the events in the CLI"}
## Read the events in the CLI

Run `pnpm vitehub analytics` to count all events from the last 30 days:

```bash [commands/query]
pnpm vitehub analytics
```

```txt [output/total.txt]
VALUE
2
```

Group the count by event name with `--by name`:

```bash [commands/by-name]
pnpm vitehub analytics --by name
```

```txt [output/by-name.txt]
GROUP       VALUE
order_paid  1
pageview    1
```

Read a funnel with `pnpm vitehub analytics funnel --steps pageview --steps order_paid`. The same operations appear in the [Console](/docs/console) and over MCP.

::

## What happens when you deploy

- With the default `database` driver, [apply your migrations to the deployed database](/docs/database/migrations#migrate-when-you-deploy) before serving traffic, or writes fail with [`ANALYTICS_TABLES_MISSING`](/docs/analytics/diagnostics/analytics_tables_missing).
- On the first event of each UTC day, the `database` driver rotates the visitor salt and excludes expired events from reads. It deletes expired rows in batches as events arrive. The default `retention` is 365 days.
- To store events in KV or send them to Cloudflare, Plausible, PostHog, or Umami instead, change `driver` in [Configure](/docs/analytics/configure).

## Next steps

::card-group
:::card{title="Configure" icon="i-lucide-sliders-horizontal" to="/docs/analytics/configure"}
Choose Database, KV, Cloudflare, Plausible, PostHog, Umami, or your own driver, and set retention or page view options.
:::

:::card{title="Server API" icon="i-lucide-code-2" to="/docs/analytics/server-api"}
Query single numbers, time series, rankings, grouped series, funnels, and event names.
:::

:::card{title="Client" icon="i-lucide-globe" to="/docs/analytics/client"}
Track custom browser events, see what the browser route refuses, and wire other frameworks.
:::

:::card{title="Hosts" icon="i-lucide-cloud-cog" to="/docs/analytics/hosts"}
Check country headers, waitUntil, driver capabilities, and hosted driver setup.
:::

:::card{title="Console, Agents and dashboards" icon="i-lucide-chart-line" to="/docs/analytics/console"}
Read reports in the Console, build a Console app dashboard, and query events from Agents, CLI, or MCP.
:::
::
