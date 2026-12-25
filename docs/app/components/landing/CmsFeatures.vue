<script setup lang="ts">
import { Icon } from "@vite-hub/ui";
import { Nodes, propsOf } from "markshape/vue";
import { Features } from "./cms-blocks";

defineProps(propsOf(Features));

const icons = ["i-lucide-activity", "i-lucide-bell", "i-lucide-globe", "i-lucide-shield-check"];
</script>

<template>
  <div class="@container">
    <ul class="grid grid-cols-3 gap-2 font-sans">
      <li v-for="(item, index) in items" :key="index" class="rounded-xl border border-default p-3">
        <Icon :name="icons[index % icons.length]!" class="size-5" />
        <p class="mt-3 text-sm/5"><Nodes :of="item" /></p>
      </li>
    </ul>
    <div class="mt-4 rounded-xl bg-muted px-4 py-3 font-sans text-sm"><slot /></div>
  </div>
</template>
