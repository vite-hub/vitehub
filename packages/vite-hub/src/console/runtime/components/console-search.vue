<script setup lang="ts">
import { useShortcut } from "@ui-sdk/vue/shortcuts";
import { defineAsyncComponent, ref, watch } from "vue";

import { closeConsoleSidebarDrawer, consoleSearchRequests } from "../client/sidebar";
import type { ConsoleCommand, ConsoleCommandGroup } from "../client/command-search";
import ConsoleDialog from "./console-dialog.vue";
import ConsoleCommandList from "./console-command-list.vue";

export type ConsoleCatalogGroup = ConsoleCommandGroup<ConsoleCommand & { id: string }>;
const props = defineProps<{ catalogOnly?: ConsoleCatalogGroup[] }>();

const ConsoleSearchPalette = defineAsyncComponent(() => import("./console-search-palette.vue"));

const open = ref(false);
const requested = ref(false);

function show(): void {
  requested.value = true;
  open.value = true;
}

function select([id]: string[]): void {
  open.value = false;
  closeConsoleSidebarDrawer();
  props.catalogOnly?.flatMap(group => group.items).find(item => item.id === id)?.onSelect?.();
}

watch(consoleSearchRequests, show);
useShortcut("/", show, { description: "Search the Console" });
useShortcut("mod+k", show, { allowInInput: true, description: "Search the Console" });
</script>

<template>
  <ConsoleDialog v-if="catalogOnly && open" v-model:open="open" title="Search the Console">
    <template #content>
      <ConsoleCommandList :groups="catalogOnly" label="Search the Console" placeholder="Search tools, prompts, skills and resources…" content-class="max-h-96" @update:model-value="select" />
    </template>
  </ConsoleDialog>
  <ConsoleSearchPalette v-else-if="!catalogOnly && requested" v-model:open="open" />
</template>
