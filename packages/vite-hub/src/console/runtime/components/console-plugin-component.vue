<script setup lang="ts">
import * as Vue from "vue";
import { parseConsoleViewer } from "../definitions";
import { consoleProject } from "../client/project";
import { requestConsoleOperation } from "../client/request";
import ConsoleState from "./console-state.vue";

const props = defineProps<{ entry: string; section: string; items?: Record<string, unknown>[]; query?: string }>();
const viewer = Vue.shallowRef<Vue.Component>();
const failed = Vue.ref(false);
const controller = new AbortController();
const style = document.createElement("style");
const project = consoleProject();

if (!props.items) {
  Vue.provide(Symbol.for("vitehub.console.app"), {
    async call(operation: string, input: Record<string, unknown> = {}) {
      if (project !== consoleProject()) controller.abort();
      controller.signal.throwIfAborted();
      return requestConsoleOperation(operation, input, { signal: controller.signal });
    },
  });
}

Vue.onBeforeUnmount(() => {
  controller.abort();
  style.remove();
});
Vue.onErrorCaptured(() => {
  failed.value = true;
  style.remove();
  return false;
});

async function load() {
  failed.value = false;
  viewer.value = undefined;
  const { entry, section } = props;
  const { signal } = controller;
  try {
    const result = await requestConsoleOperation("sections.viewer", { entry, section }, { signal });
    const data = parseConsoleViewer(result, section, entry);
    if (!data || signal.aborted || project !== consoleProject()) {
      failed.value = true;
      return;
    }
    const url = URL.createObjectURL(new Blob([data.code], { type: "text/javascript" }));
    try {
      const factory: { default: (runtime: typeof Vue) => Vue.Component } = await import(/* @vite-ignore */ url);
      if (signal.aborted) return;
      if (project !== consoleProject()) {
        failed.value = true;
        return;
      }
      viewer.value = factory.default(Vue);
      if (!viewer.value) {
        failed.value = true;
        return;
      }
      style.textContent = data.css;
      document.head.append(style);
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    failed.value = true;
  }
}

void load();
</script>

<template>
  <ConsoleState v-if="failed" title="Couldn't load this view" :actions="[{ label: 'Try again', onClick: load }]" />
  <component v-else-if="viewer && items" :is="viewer" :items="items" :query="query" />
  <Suspense v-else-if="viewer">
    <component :is="viewer" />
    <template #fallback><p role="status" class="text-sm text-muted">Loading page…</p></template>
  </Suspense>
  <p v-else role="status" class="text-sm text-muted">Loading view…</p>
</template>
