---
title: Plugin Console sections
description: Add a table, a list of entries or your own component to Console from a Vite plugin.
navigation.title: Plugin sections
navigation.order: 33
navigation.group: Agents and tools
icon: i-vitehub-console
---

A Vite plugin can add its own read-only section to the ViteHub Console. Declare `vitehub.consoleSections` on the same plugin that contributes `vitehub.operations`, and the Console can show the results as a table, a list of entries or a [component from your plugin](#reuse-a-vue-component). A table can open a detail panel for each item.

Plugin sections appear in the Console sidebar under **More** at `/_vitehub/<id>`.

## Define the operations

Define two `read` [operations](/docs/console/operations) for your section. The list operation returns an array of objects with a unique string `id`. The detail operation takes `{ id }` and returns the JSON state for the detail view. Omit the detail operation and `view.detail` for a list of entries or a table without a panel.

```ts [server/reports-operations.ts]
import * as v from 'valibot'
import { defineOperation } from 'vite-hub/operations'

const reports = [
  {
    id: 'rep_weekly_sales',
    title: 'Weekly sales',
    status: 'ready',
    owner: 'North Team',
    updatedAt: 1763114400000,
    summary: 'Orders and revenue totals for the last seven days.',
    metrics: [
      { id: 'orders', label: 'Orders', value: '412' },
      { id: 'revenue', label: 'Revenue', value: '$18,940' },
    ],
  },
]

const listReports = defineOperation({
  name: 'reports.list',
  section: 'reports',
  description: 'List team reports, newest first.',
  kind: 'read',
  input: v.object({}),
  run: async () => reports.map(({ id, title, status, owner, updatedAt }) => ({
    id,
    title,
    status,
    owner,
    updatedAt,
  })),
})

const getReport = defineOperation({
  name: 'reports.get',
  section: 'reports',
  description: 'Read one team report by id.',
  kind: 'read',
  input: v.object({ id: v.string() }),
  run: ({ id }) => reports.find(report => report.id === id) ?? null,
})

export const reportOperations = [listReports, getReport]
```

## Add a section from a plugin

Contribute both `operations` and `consoleSections` from one Vite plugin. `consoleSections` takes an array of section descriptors or a function that returns one. The function can be async.

```ts [reports.ts]
import { resolve } from 'node:path'
import type { OperationContributingPlugin } from 'vite-hub/operations'

export const reportsPlugin = {
  name: 'reports',
  vitehub: {
    operations: [{ module: resolve(import.meta.dirname, 'server/reports-operations.ts'), export: 'reportOperations' }],
    consoleSections: () => [
      {
        id: 'reports',
        label: 'Reports',
        description: 'Review team reports and their metrics.',
        icon: 'i-vitehub-bundle',
        view: {
          kind: 'operation-view',
          operation: 'reports.list',
          columns: [
            { key: 'title', label: 'Report' },
            { key: 'status', label: 'Status', format: 'status', tones: { ready: 'success', draft: 'neutral' } },
            { key: 'owner', label: 'Owner' },
            { key: 'updatedAt', label: 'Updated', format: 'datetime' },
          ],
          notice: 'Reports come from `reports.list`.',
          detail: {
            kind: 'spec',
            version: 1,
            operation: 'reports.get',
            spec: {
              root: 'report',
              elements: {
                report: { type: 'Stack', props: {}, children: ['summary', 'details', 'metrics'] },
                summary: { type: 'Text', props: { text: { $state: '/summary' } } },
                details: { type: 'Section', props: { title: 'Details' }, children: ['owner', 'status'] },
                owner: { type: 'KeyValue', props: { label: 'Owner', value: { $state: '/owner' } } },
                status: { type: 'KeyValue', props: { label: 'Status', value: { $state: '/status' } } },
                metrics: { type: 'Section', props: { title: 'Metrics' }, children: ['metricList'] },
                metricList: { type: 'Stack', props: {}, repeat: { statePath: '/metrics', key: 'id' }, children: ['metric'] },
                metric: { type: 'KeyValue', props: { label: { $item: '/label' }, value: { $item: '/value' } } },
              },
            },
          },
        },
      },
    ],
  },
} satisfies OperationContributingPlugin
```

Install the plugin in your app. A package can use a module specifier such as `my-reports/operations` in place of the absolute file path and import `defineOperation` from `@vite-hub/runtime/operations`.

::tabs{sync="framework"}
:::tabs-item{label="Nuxt"}
```ts [nuxt.config.ts]
import { reportsPlugin } from './reports'

export default defineNuxtConfig({
  modules: ['vite-hub/nuxt'],
  vitehub: { console: true },
  vite: { plugins: [reportsPlugin] },
})
```
:::

:::tabs-item{label="Vite"}
```ts [vite.config.ts]
import { defineConfig } from 'vite'
import { vitehub } from 'vite-hub'
import { reportsPlugin } from './reports'

export default defineConfig({
  plugins: [vitehub({ console: true }), reportsPlugin],
})
```
:::
::

Open **Reports** and select **Weekly sales** to see the summary, orders and revenue. Selecting a row updates the URL to `?item=<id>` and calls `detail.operation` with `{ id }`. A Console that does not support the detail version still shows the table.

## Show all fields on the page

Choose `layout: 'entries'` when readers need to compare several items without opening each one. The first column gives each entry its heading. The other columns appear as label and value pairs below it. Console skips empty fields, keeps line breaks and searches all columns. Wide pages fit two columns of entries. On a phone the label sits above the value.

Use plain text columns and omit `detail`. The plugin only needs a list operation. For example, replace the `view` in the reports plugin with this one.

```ts
const view = {
  kind: 'operation-view',
  layout: 'entries',
  operation: 'reports.list',
  columns: [
    { key: 'title', label: 'Report' },
    { key: 'owner', label: 'Owner' },
    { key: 'status', label: 'Status' },
  ],
  notice: 'Reports come from `reports.list`.',
} as const
```

## Reuse a Vue component

To use an existing viewer, export it as the default Vue component of a browser entry such as `my-reports/console`. The app plugin names that entry and describes the same data with columns. Hosts without the viewer can still show the report.

```ts
const view = {
  kind: 'operation-view',
  operation: 'reports.list',
  component: 'my-reports/console',
  layout: 'entries',
  columns: [
    { key: 'title', label: 'Report' },
    { key: 'status', label: 'Status' },
  ],
  notice: 'Reports come from the last build.',
} as const
```

The component receives the complete list the user can read in `items` and the current search text in `query`. Typing updates the prop locally. Refresh replaces the list. The viewer owns the list layout, so omit `detail`.

```vue [ReportList.vue]
<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{
  items: { id: string, title: string, status: string }[]
  query: string
}>()
const reports = computed(() => props.items.filter(report =>
  report.title.toLowerCase().includes(props.query.trim().toLowerCase()),
))
</script>

<template>
  <ul v-if="reports.length">
    <li v-for="report in reports" :key="report.id">
      <strong>{{ report.title }}</strong> · {{ report.status }}
    </li>
  </ul>
  <p v-else role="status">No reports match “{{ query }}”.</p>
</template>
```

### Install the viewer in a Console build

The app and Console have separate dependency graphs. Publish the viewer as ESM, leave `vue` external as a peer dependency and import any scoped CSS from the entry. Keep server code and project data out of the browser package. Install the package in the workspace that builds Console, where `vite-hub` can resolve it.

From the ViteHub repository root, map the section id to that exact export when building the Console page.

```sh
VITEHUB_CONSOLE_COMPONENTS='{"reports":"my-reports/console"}' pnpm --filter vite-hub build:console-account
```

Then [build the Console server](https://github.com/vite-hub/vitehub/tree/main/packages/console) with that page. The Console playground reads the same setting on startup. Rebuild the page when you change the map or update a viewer. A missing package fails the configured build.

Vite generates a lazy import for each registered entry. Once the authorized list has items, Console loads the matching module and its styles into the existing Vue app. If either the section id or the package entry differs, Console uses the columns instead. Omit `layout` for a table. This also works on hosted Console builds that have no viewer installed.

Only register packages you trust with the entire Console page. Their code can use the DOM and the signed-in browser session. Treat the items as untrusted project data, render text with Vue interpolation and validate link destinations. A remote app can supply data and request a registered view. It cannot add packages or choose an import URL. Server operations still enforce the user's grants on every call.

## Table columns

Use a dot path such as `owner.name` for `key`. A column can show plain text, a `datetime` in milliseconds since the epoch, an `excerpt` of long text or a `status` with a color for each value. Use a ViteHub or Lucide icon, such as `i-vitehub-bundle` or `i-lucide-file-text`.

## Detail view

The Console owns the Vue components for `detail.spec`. Plugin code imports neither Vue nor Console packages.

| Component | Props | Purpose |
| --- | --- | --- |
| `Stack` | None (`{}`) | Arrange `children` vertically. |
| `Section` | `title` | Group `children` under a heading. |
| `Text` | `text` | Display plain text. |
| `KeyValue` | `label`, `value` | Display a named value, including structured JSON. |

- `{ $state: '/path' }` reads a JSON Pointer path from the state object returned by `detail.operation`.
- `repeat: { statePath: '/items', key: 'id' }` on a container repeats its `children` once per item in that array.
- `{ $item: '/field' }` reads a field from the current repeated item.
- `children` lists child element ids from `elements`.

## Ownership and access

Give the plugin a unique name. Use a unique lowercase route segment for the section ID. All section operations must come from the same plugin, have `kind: 'read'`, use the section ID as a fixed `section` and start with `<id>.`. Leave `invoke` off. A section that conflicts with an existing route or calls another plugin's operation fails validation with `INTERNAL_CONSOLE_SECTION_INVALID`.

To give someone read access, return `{ sections: ['reports:read'] }` from [`console.authorize`](/docs/console/access). The server checks each call. If people may only see some reports, filter the list and check the requested ID inside `run` using `context.user`.

## Limits

For a detail spec, Console renders the four components above. Tables and lists of entries cannot add row actions, switches, links, forms or raw HTML. Keep the detail state within 256 KiB and the spec within 128 elements, 20 levels and 512 rendered nodes, including repeats.
