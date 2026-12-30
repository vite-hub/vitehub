---
title: Console apps
description: Add Vue pages to a project's Console sidebar and run reads and writes on your own server.
navigation.order: 14
navigation.group: Use the Console
icon: i-lucide-panels-top-left
---

A Console app is one or more Vue pages in your project's `console/` folder. Use it to manage orders, review sign-ups or change settings. The Console supplies the sidebar and the connection to your project. Your server runs the [operations](/docs/console/operations) that read and change data.

## Add a page

Use a ViteHub project with Vue 3 and `@vitejs/plugin-vue`. Nuxt includes both. Create `console/shop/orders.vue` at the project root.

```vue [console/shop/orders.vue]
<script setup lang="ts">
import { useConsole } from 'vite-hub/console/vue'

const { call } = useConsole()
const orders = await call('shop.orders')
</script>

<template>
  <ul>
    <li v-for="order in orders" :key="order.id">{{ order.title }}</li>
  </ul>
</template>
```

Define `shop.orders` on your server. Replace the sample order with a query to your store.

```ts [server/operations/shop/orders.ts]
import * as v from 'valibot'
import { defineOperation } from 'vite-hub/operations'

export default defineOperation({
  description: 'List orders ready to pack.',
  kind: 'read',
  input: v.strictObject({}),
  mcp: { catalog: true },
  run: () => [{ id: '42', title: 'Two boxes of tea' }],
})
```

Run `pnpm vitehub types prepare` after adding or renaming operations. ViteHub infers the input and result of `call` from the default export of `server/operations/<section>/<verb>.ts`. You can also run the same operation with `pnpm vitehub shop orders --json`.

## Open the page

Start your dev server. In the [local Console](/docs/console/development), open **Shop**. You should see **Two boxes of tea**. The local Console loads project code automatically. Refresh it after editing a page.

For a [linked deployment](/docs/console/get-started#link-a-deployed-app), open **Shop** in the hosted Console, select **Enable project code**, verify the project address, and choose **Trust project**. See [Open a viewer](/docs/console/plugin-sections#open-a-viewer) for the security scope and how to disable project code.

## Add more pages

Each app has one entry in the Console sidebar. The folder name gives the entry its label and its section ID, `shop`. Add `console/shop/stock.vue`, and the app opens a second sidebar with **Orders** and **Stock**. An app with one page has no second sidebar.

- The app opens `index.vue`, labeled **Overview**, or the first page in alphabetical order. Add `index.vue` to keep the start page fixed.
- Under the Console root, `/shop` opens the start page and `/shop/-/stock` opens **Stock**.
- A single file such as `console/customers.vue` is an app with one page. Its section ID is `customers`.
- Start names with a lowercase letter. Use lowercase letters, digits and hyphens. Choose a section ID that no built-in section, route or plugin uses.

ViteHub builds each page separately. Import Vue helpers explicitly and use `<style scoped>` for page styles. Each `.vue` file in `console/` or in one of its folders becomes a page. Put shared components one folder deeper, such as `console/shop/parts/order-row.vue`, or outside `console/`. Keep each page's JavaScript and CSS together under 1 MiB.

## Add a logo

The closed sidebar shows only the logo of each app. The open sidebar shows the logo and the name. Save the logo as `console/shop/icon.svg`, or as `console/customers.svg` next to a single file. Without a logo, the Console shows the first letter of the name.

Use a square SVG smaller than 32 KB. A logo that uses `currentColor` takes the text color of the sidebar, so it works in light and dark mode. Any other logo keeps its own colors.

## Allow changes

To let a reader pack an order, define a `write` operation in `server/operations/shop/pack.ts`. Call `await call('shop.pack', { id: order.id })` from a button handler. Keep credentials and checks for who may pack each order in the server operation.

All pages in **Shop** share one [section grant](/docs/console/access). A grant of `shop:read` lets someone open the pages and list orders. A grant of `shop` also allows writes. Each call checks its operation's own section, so a page that calls another section needs that grant too.
