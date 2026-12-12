<script setup lang="ts">
import { JSONUIProvider, Renderer } from "@json-render/vue";
import { isRecord } from "@vite-hub/internal/object";
import { ref, shallowRef, watch } from "vue";

import { requestConsoleOperation } from "../client/request";
import type { ConsoleSpecDetail } from "../definitions";
import ConsoleDialog from "./console-dialog.vue";
import ConsoleState from "./console-state.vue";
import { consoleViewRegistry, fitsConsoleView } from "./console-view-spec";

const props = defineProps<{ detail: ConsoleSpecDetail; id: string; title: string }>();
const emit = defineEmits<{ close: [] }>();
const revision = ref(0);
const result = shallowRef<
  | { kind: "loading" | "unavailable" | "empty" | "invalid" }
  | { kind: "error"; error: unknown }
  | { kind: "ready"; state: Record<string, unknown> }
>({ kind: "loading" });

function refresh(): void {
  revision.value++;
}
defineExpose({ refresh });

watch([() => props.id, () => props.detail, revision], async ([id, detail], _, onCleanup) => {
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  result.value = { kind: "loading" };
  try {
    const state = await requestConsoleOperation(detail.operation, { id }, { signal: controller.signal });
    if (controller.signal.aborted) return;
    if (state == null) result.value = { kind: "unavailable" };
    else if (!isRecord(state) || new TextEncoder().encode(JSON.stringify(state)).length > 256 * 1024 || !fitsConsoleView(detail.spec, state)) result.value = { kind: "invalid" };
    else if (!Object.keys(state).length) result.value = { kind: "empty" };
    else result.value = { kind: "ready", state };
  } catch (error) {
    if (!controller.signal.aborted) result.value = { kind: "error", error };
  }
}, { immediate: true });
</script>

<template>
  <ConsoleDialog open sheet :title="title || 'Details'" @update:open="!$event && emit('close')">
    <template #body>
      <p v-if="result.kind === 'loading'" role="status" class="text-sm text-muted">Loading details…</p>
      <ConsoleState v-else-if="result.kind === 'error'" :error="result.error" title="Couldn't load details" :retry="refresh" />
      <ConsoleState v-else-if="result.kind === 'unavailable'" title="Item unavailable" description="This item was removed, or you may not read it." />
      <ConsoleState v-else-if="result.kind === 'invalid'" title="Detail view unavailable" />
      <ConsoleState v-else-if="result.kind === 'empty'" title="No details" description="This item has nothing to show." />
      <JSONUIProvider v-else-if="result.kind === 'ready'" :registry="consoleViewRegistry" :initial-state="result.state">
        <Renderer :spec="detail.spec" :registry="consoleViewRegistry" />
      </JSONUIProvider>
    </template>
  </ConsoleDialog>
</template>
