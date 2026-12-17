---
title: Console apps
description: Add Vue pages to a project's Console sidebar and run reads and writes on your own server.
navigation.order: 14
navigation.group: Use the Console
icon: i-lucide-panels-top-left
---

A Console app is a Vue page or a group of pages in your project's `console/` folder. Use it to manage orders, review sign-ups or change settings. The Console supplies the sidebar and the connection to your project. Your server runs the [operations](/docs/console/operations) that read and change data.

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

Start your dev server. In the [local Console](/docs/console/development), open **Shop → Orders**. You should see **Two boxes of tea**. The local Console loads project code automatically. Refresh it after editing a page.

For a [linked deployment](/docs/console/get-started#link-a-deployed-app), open **Shop → Orders** in the hosted Console. Choose **Enable project code**. Check the project address before you select **Trust project**.

> [!NOTE]
> Trust lets all current and future apps and [viewers](/docs/console/plugin-sections#open-a-viewer) from this project run JavaScript in your signed-in Console. They can access your other projects. Only trust a project if you trust everyone who can deploy it. **Disable project code** clears the choice in this browser and reloads the Console.

## Group pages

Add `console/shop/stock.vue` to put **Stock** next to **Orders**. The folder name gives the group its label and its section ID, `shop`. You can add more groups in other folders.

- The group opens `index.vue`, labeled **Overview**, or the first page in alphabetical order. Add `index.vue` to keep the start page fixed.
- Under the Console root, `/shop` opens the start page and `/shop/-/stock` opens **Stock**.
- A single file such as `console/customers.vue` appears under **Apps**. Its section ID is `customers`.
- Start names with a lowercase letter. Use lowercase letters, digits and hyphens. Choose a section ID that no built-in section, route or plugin uses.

ViteHub builds each page separately. Import Vue helpers explicitly and use `<style scoped>` for page styles. Each `.vue` file in `console/` or in one of its folders becomes a page. Put shared components one folder deeper, such as `console/shop/parts/order-row.vue`, or outside `console/`. Keep each page's JavaScript and CSS together under 1 MiB.

## Allow changes

To let a reader pack an order, define a `write` operation in `server/operations/shop/pack.ts`. Call `await call('shop.pack', { id: order.id })` from a button handler. Keep credentials and checks for who may pack each order in the server operation.

All pages in **Shop** share one [section grant](/docs/console/access). A grant of `shop:read` lets someone open the pages and list orders. A grant of `shop` also allows writes. Each call checks its operation's own section, so a page that calls another section needs that grant too.
