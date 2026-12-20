<script setup lang="ts">
import { Icon } from "@vite-hub/ui";
import { propsOf } from "markshape/vue";
import { Pricing } from "./cms-blocks";

defineProps(propsOf(Pricing));

function price(text: string) {
  const [amount = "", period] = text.split("/");
  return { amount, period };
}

const limits = (text: string) => text.split(",").map(part => part.trim()).filter(Boolean);
</script>

<template>
  <div class="@container">
    <ul class="grid grid-cols-3 gap-2 font-sans">
      <li
        v-for="row in plans" :key="row.plan"
        class="rounded-xl border p-3"
        :class="row.plan === featured ? 'border-inverted bg-elevated ring-1 ring-inverted' : 'border-default'"
      >
        <p class="text-sm font-medium">{{ row.plan }}</p>
        <p class="mt-2 font-serif text-2xl tracking-tight">
          {{ price(row.price).amount }}<span v-if="price(row.price).period" class="font-sans text-sm text-muted">/{{ price(row.price).period }}</span>
        </p>
        <ul class="mt-3 space-y-1.5 text-sm">
          <li v-for="limit in limits(row.limits)" :key="limit" class="flex items-start gap-2">
            <Icon name="i-lucide-check" class="mt-0.5 size-4 shrink-0 text-muted" /> {{ limit }}
          </li>
        </ul>
      </li>
    </ul>
    <div class="mt-4 font-sans text-sm text-muted"><slot /></div>
  </div>
</template>
