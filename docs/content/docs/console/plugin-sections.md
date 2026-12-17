---
title: Plugin Console sections
description: Add a table, a list of entries or your own component to Console from a Vite plugin.
navigation.title: Plugin sections
navigation.order: 33
navigation.group: Agents and tools
icon: i-vitehub-console
---

A Vite plugin can add its own read-only section to the ViteHub Console. Declare `vitehub.consoleSections` on the same plugin that contributes `vitehub.operations`, and the Console can show the results as a table, a list of entries or a [component from your plugin](#reuse-a-vue-component). A table can open a detail panel for each item.

Plugin sections appear under **More** in the Console sidebar. On the [development server](/docs/console/development), open `/_vitehub/console/<id>`.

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
  mcp: { catalog: true },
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
  mcp: { catalog: true },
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

Install the plugin in the app once. Console needs no extra packages or build settings. To reuse a viewer from your library, publish it as the default export of a browser entry such as `my-reports/console`. Set `component` to that package export and keep the columns so readers can see the same data with viewers disabled.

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

### Package the viewer

Compile the Vue component to ESM before publishing. Leave `vue` external and import any scoped CSS from the entry. Console provides Vue and its theme, even if the app uses another framework. Keep server code and project data out of this entry.

ViteHub resolves the export from the app when you start Vite or build for production. Restart the dev server after changing the plugin. For production, rebuild and deploy the app. Keep the bundled JavaScript and CSS together within 1 MiB.

### Open a viewer

An embedded Console on the app's origin loads viewers automatically. In an account Console, readers see the columns first. Choose **Enable project code**, check the project address and select **Trust project** only if you trust everyone who can deploy to that project.

This allows all current and future Console apps and viewers from the project to run JavaScript in your signed-in Console. They share the page and can access other projects through your session. The browser remembers the choice for your account, team and project link. Changing the project URL or public key requires a new confirmation. **Disable project code** forgets the choice and reloads the page.

Console requests the viewer through `sections.viewer` only when the list has results and viewers are enabled. The server checks the section's read grant and the requested entry. Console imports the module from a blob URL and mounts it in the existing Vue app. If you set an additional Content Security Policy on Console, allow `blob:` in `script-src` to use viewers.

Render project data with Vue interpolation and validate link destinations. For a section that needs only Console's built-in components, omit `component` and use columns or a detail spec.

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

To give someone read access, return `{ sections: ['reports:read'] }` from [`console.authorize`](/docs/console/access). The server checks each call. If people may only see some reports, filter the list and check the requested ID inside `run` using `ctx.app.user`.

## Limits

For a detail spec, Console renders the four components above. Tables and lists of entries cannot add row actions, switches, links, forms or raw HTML. Keep the detail state within 256 KiB and the spec within 128 elements, 20 levels and 512 rendered nodes, including repeats.
