<script setup lang="ts">
import { ref, toRaw, watch } from "vue";
import { requestConsoleOperation } from "../client/request";
import ConsoleState from "./console-state.vue";
import { pluginDocument } from "./plugin-document";

const props = defineProps<{ operation: string; items: Record<string, unknown>[]; query: string; title: string }>();
const frame = ref<HTMLIFrameElement>();
const source = ref("");
const height = ref(0);
const failed = ref(false);
const revision = ref(0);
let port: MessagePort | undefined;

watch(() => props.query, query => port?.postMessage({ query }));
watch(() => props.items, items => port?.postMessage({ items: toRaw(items) }));

watch([() => props.operation, revision], async ([operation], _, onCleanup) => {
  const controller = new AbortController();
  const nonce = crypto.getRandomValues(new Uint32Array(4)).join("-");
  failed.value = false;
  height.value = 0;
  source.value = "";
  let timer: ReturnType<typeof setTimeout>;
  function close() {
    clearTimeout(timer);
    controller.abort();
    port?.close();
    port = undefined;
  }
  function fail() {
    close();
    failed.value = true;
  }
  onCleanup(close);
  try {
    const script = await requestConsoleOperation(operation, {}, { signal: controller.signal });
    if (controller.signal.aborted) return;
    if (typeof script !== "string" || !script || new TextEncoder().encode(script).length > 1024 * 1024) return fail();
    timer = setTimeout(fail, 15000);
    window.addEventListener("message", event => {
      if (port || event.source !== frame.value?.contentWindow || event.origin !== "null" || event.data !== nonce || !event.ports[0]) return;
      port = event.ports[0];
      port.onmessage = ({ data }) => {
        if (typeof data !== "number" || !Number.isFinite(data) || data < 0) return fail();
        clearTimeout(timer);
        height.value = Math.max(1, Math.min(100000, data));
      };
      port.postMessage({ script, items: toRaw(props.items), query: props.query });
    }, { signal: controller.signal });
    source.value = pluginDocument(nonce);
  } catch {
    if (!controller.signal.aborted) fail();
  }
}, { immediate: true });
</script>

<template>
  <ConsoleState v-if="failed" title="Couldn't load this view" :retry="() => revision++" />
  <template v-else>
    <p v-if="!height" role="status" class="text-sm text-muted">Loading view…</p>
    <iframe v-if="source" ref="frame" sandbox="allow-scripts" referrerpolicy="no-referrer" :srcdoc="source" :title="title" class="block w-full shrink-0 border-0" :style="{ height: height + 'px' }" />
  </template>
</template>
