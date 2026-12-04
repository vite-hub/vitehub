<script setup lang="ts">
import { useShortcut } from "@ui-sdk/vue/shortcuts";
import { defineAsyncComponent, ref, watch } from "vue";

import { consoleSearchRequests } from "../client/sidebar";

const ConsoleSearchPalette = defineAsyncComponent(() => import("./console-search-palette.vue"));

const open = ref(false);
const requested = ref(false);

function show(): void {
  requested.value = true;
  open.value = true;
}

watch(consoleSearchRequests, show);
useShortcut("/", show, { description: "Search the Console" });
useShortcut("mod+k", show, { allowInInput: true, description: "Search the Console" });
</script>

<template>
  <ConsoleSearchPalette v-if="requested" v-model:open="open" />
</template>
