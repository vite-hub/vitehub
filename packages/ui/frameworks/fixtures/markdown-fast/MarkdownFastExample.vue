<script setup lang="ts">
import { defineComponent, h, onBeforeUnmount, onMounted, ref } from "vue";
import { Markdown } from "../../../registry/markdown/index.ts";
import { whole } from "../markdown-stream/chunks.ts";
import { again, count, counting } from "./counts.ts";
import { slow } from "./slow.ts";

const Probe = defineComponent({ setup: () => {
  onMounted(() => count("mounts"));
  return () => h("i", { "data-slot": "probe" }, "probe");
} });
const renders = ref(0);
const fresh = () => ({ probe: Probe });
const length = ref(0);
const feeding = ref(false);
let timer: ReturnType<typeof setInterval> | undefined;

function start() {
  feeding.value = true;
  timer = setInterval(() => {
    length.value = Math.min(whole.length, length.value + 8);
    if (length.value < whole.length) return;
    clearInterval(timer);
    feeding.value = false;
  }, 4);
}

onBeforeUnmount(() => clearInterval(timer));
</script>

<template>
  <div data-slot="example-fast" :data-feeding="feeding ? 'true' : 'false'">
    <button data-slot="example-start" type="button" @click="start">Start</button>
    <div data-slot="example-fast-out"><Markdown :value="whole.slice(0, length)" :streaming="feeding" :plugins="slow" /></div>
    <button data-slot="example-again" type="button" @click="renders += 1">{{ `Render ${renders}` }}</button>
    <div data-slot="example-again-out"><Markdown :value="again" :components="fresh()" :plugins="counting" /></div>
  </div>
</template>
