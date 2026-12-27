---
title: Console, Agents and dashboards
description: Inspect Analytics in the ViteHub Console, build a custom Vue dashboard as a Console app, and expose Analytics reads to Agents, the CLI, and MCP.
navigation.title: Console
navigation.order: 9
icon: i-lucide-chart-line
---

After you record events with `analytics: true`, you can read them in the [ViteHub Console](/docs/console) (the web interface that inspects your app's primitives), build your own dashboard inside it, or let Agents, the CLI, and external coding tools run the same read queries.

All four surfaces call the same two read **operations** (named server actions with one input schema): `analytics.query` and `analytics.funnel`.

## See your numbers in the Console

When `analytics` is enabled, the Console adds an **Analytics** section under **Site** in the sidebar. The section is read-only and changes no data.

It shows:

- **Period selector**: switch between `24h` (hourly steps), `7d`, `30d` (default), and `90d` (daily steps), with a refresh button.
- **Headline totals**: **Visitors**, **Page views** (or **Events** when filtered to a custom event), and **Sessions**. All three count page views, or the event you filter on. Each shows its percent change against the matching period right before it. The change stays hidden until the store has events older than that period, because a new site or a short `retention` would show growth that did not happen.
- **Time series chart**: plots the selected metric over time in UTC, with the current incomplete hour or day drawn as a dashed line.
- **Four ranking panels**: **Pages** (`path`), **Sources** (`referrer`, `source`, and `campaign`), **Events** (`name`), and **Visitors** (`country`, `device`, `browser`, and `os`). Each panel lists the top 8 rows and expands to 100 with **Show more**.

Select any ranking row to filter the whole page by that value. The **Events** panel keeps listing every event, so you can switch to another one. Active filters appear as removable chips at the top and stay in the URL query string. Visitors are counted per UTC day without cookies, so a person who returns on another day counts again.

### Access

Without [`console.authorize`](/docs/console/access), every signed Console caller can open every section. When you restrict access with `defineConsoleAuthorize()`, grant `analytics:read` to allow the Analytics section and its read operations:

```ts [server/console-authorize.ts]
import { defineConsoleAuthorize } from 'vite-hub/console/auth'

export default defineConsoleAuthorize((context) => {
  if (context.via === 'agent' || context.via === 'cli') {
    return { sections: ['analytics:read'] }
  }
  if (context.via === 'console' && context.team?.role === 'owner') {
    return true
  }
  return { sections: ['analytics:read'] }
})
```

## Build your own dashboard

A **Console app** is a Vue 3 single-file component in the `console/` folder at your project root. The Console mounts each page in the sidebar and gives it `useConsole()` from `vite-hub/console/vue` to call your app's operations. See [Console apps](/docs/console/console-apps) for folder naming, grouping, and deployment trust rules.

Console apps require Vue 3 and `@vitejs/plugin-vue` (Nuxt includes both). To draw charts with [`LineChart`](/docs/ui/line-chart), install `@vite-hub/ui` and import `LineChart` from `vite-hub/ui`. ViteHub bundles each page separately with only `vue` external, so import Vue helpers explicitly, use `<style scoped>`, and keep each page's bundled JavaScript and CSS together under 1 MiB.

Create `console/signups.vue` to chart daily `signup` events over the last 30 days alongside the top five referrers:

```vue [console/signups.vue]
<script setup lang="ts">
import type { AnalyticsRow } from 'vite-hub/analytics'
import { useConsole } from 'vite-hub/console/vue'
import { LineChart } from 'vite-hub/ui'

const { call } = useConsole()
const [daily, referrers] = await Promise.all([
  call('analytics.query', { event: 'signup', every: 'day', since: '30d' }) as Promise<AnalyticsRow[]>,
  call('analytics.query', { event: 'signup', by: 'referrer', since: '30d', limit: 5 }) as Promise<AnalyticsRow[]>,
])

const day = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', timeZone: 'UTC' })
const points = daily.flatMap(row => row.time ? [{ x: Date.parse(row.time), y: row.value }] : [])
const first = points[0]
const last = points.at(-1)
const ticks = first && last && first !== last
  ? [{ x: first.x, label: day.format(first.x) }, { x: last.x, label: day.format(last.x) }]
  : []
const total = daily.reduce((sum, row) => sum + row.value, 0)
</script>

<template>
  <section class="dashboard">
    <h2>Signups (last 30 days)</h2>
    <p v-if="!total" class="empty">No signups recorded in the last 30 days.</p>
    <template v-else>
      <LineChart
        label="Signups per day"
        :series="[{ id: 'signups', label: 'Signups', points, area: true }]"
        :ticks="ticks"
        :format-x="x => day.format(x)"
      />
      <table v-if="referrers.length">
        <thead>
          <tr><th>Referrer</th><th class="num">Signups</th></tr>
        </thead>
        <tbody>
          <tr v-for="row in referrers" :key="row.group ?? 'direct'">
            <td>{{ row.group ?? 'Direct' }}</td>
            <td class="num">{{ row.value }}</td>
          </tr>
        </tbody>
      </table>
    </template>
  </section>
</template>

<style scoped>
.dashboard { display: grid; gap: 1.5rem; }
.empty { color: var(--ui-text-muted); }
table { width: 100%; border-collapse: collapse; }
th, td { padding: 0.5rem 0; border-bottom: 1px solid var(--ui-border); text-align: left; }
.num { text-align: right; font-variant-numeric: tabular-nums; }
</style>
```

A single file at `console/signups.vue` appears under **Apps** in the Console sidebar with section ID `signups`. While top-level `await` runs, the Console shows a loading fallback through `<Suspense>`; if a call throws, the Console catches the error and offers a **Try again** action.

Each `call()` checks the target operation's own section. When `console.authorize` is set, a viewer needs both `signups:read` (to open the page) and `analytics:read` (to call `analytics.query`).

## Let an Agent read them

An **Agent** is a server-side AI worker defined with `defineAgent()`. To let an Agent query your Analytics data, pass the `operations()` capability from `vite-hub/agent/capabilities` with `include: ['analytics.*']`:

```ts [server/agents/analyst.ts]
import { defineAgent } from 'vite-hub/agent'
import { operations } from 'vite-hub/agent/capabilities'

export default defineAgent({
  driver: { model: 'openai/gpt-5.1-mini' },
  capabilities: [operations({ include: ['analytics.*'] })],
})
```

ViteHub exposes each matched operation as a tool with underscores in place of dots: `analytics_query` and `analytics_funnel`. Because both are read operations and `operations()` defaults `approve` to `'write'`, neither pauses for approval.

When `console.authorize` is set, the capability checks it for `context.via === 'agent'` using the Invoker's Auth user and offers Analytics tools only when `analytics:read` (or `analytics`) is granted. Without `console.authorize`, `include` is the only gate. See [Operations](/docs/console/operations#call-it) for all capability options.

## CLI and MCP

You can run the same Analytics operations from your terminal or from a coding agent connected over **MCP** (Model Context Protocol).

### CLI

Run `vitehub analytics query` against your local dev server, or pass `--url` for a deployed app. Flags match the input fields of [`analytics.query()`](/docs/analytics/server-api#query-options): `--metric`, `--event`, `--since`, `--until`, `--every`, `--by`, `--where` (as JSON), and `--limit`, plus `--json` for machine-readable output:

```bash [Terminal]
pnpm vitehub analytics query --event signup --every day --since 7d
```

`analytics.query` is the default command under `vitehub analytics`, so `pnpm vitehub analytics --event signup --every day --since 7d` runs the same query. Use `pnpm vitehub analytics --by name` to list the event names and `pnpm vitehub analytics funnel --steps pageview --steps signup --steps order_paid` for a funnel, and see [Run any operation](/docs/cli/inspect#run-any-operation) for `--url` and `--json`.

### ViteHub MCP

Connect your coding agent to the account ViteHub MCP at `https://console.vitehub.dev/mcp/account` as shown in [ViteHub MCP](/docs/console/mcp). Because `analytics.query` and `analytics.funnel` are cataloged read operations, your agent can inspect their input schemas with `list_operations` and run them with `read_operation` without write confirmation:

```json [read_operation input]
{
  "id": "app_123",
  "operation": "analytics.query",
  "input": {
    "event": "signup",
    "every": "day",
    "since": "7d"
  }
}
```

Pass the app `id` from `list_apps`. `read_operation` sends the signed call through the Console and enforces the same `console.authorize` grant (`analytics:read`) as the Console UI.
