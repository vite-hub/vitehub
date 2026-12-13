<script setup lang="ts">
import { onErrorCaptured, ref, shallowRef, type Component } from "vue";
import type { ConsolePluginView } from "../client/account-views";
import ConsoleState from "./console-state.vue";

const props = defineProps<{ plugin: ConsolePluginView; items: Record<string, unknown>[]; query: string }>();
const viewer = shallowRef<Component>();
const failed = ref(false);

onErrorCaptured(() => {
  failed.value = true;
  return false;
});

async function load() {
  failed.value = false;
  viewer.value = undefined;
  try {
    viewer.value = (await props.plugin.load()).default;
    failed.value = !viewer.value;
  } catch {
    failed.value = true;
  }
}

void load();
</script>

<template>
  <ConsoleState v-if="failed" title="Couldn't load this view" :actions="[{ label: 'Try again', onClick: load }]" />
  <component v-else-if="viewer" :is="viewer" :items="items" :query="query" />
  <p v-else role="status" class="text-sm text-muted">Loading view…</p>
</template>
