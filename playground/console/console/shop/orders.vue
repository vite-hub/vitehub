<script setup lang="ts">
import { useConsole } from "../../../../packages/vite-hub/src/console/vue.ts"

const { call } = useConsole()
// SAFETY: `apps-fixture.ts` answers this operation.
const orders = await call("shop.orders") as { id: string, customer: string, total: string }[]
</script>

<template>
  <ul>
    <li v-for="order in orders" :key="order.id">{{ order.id }} · {{ order.customer }} · {{ order.total }}</li>
  </ul>
</template>
