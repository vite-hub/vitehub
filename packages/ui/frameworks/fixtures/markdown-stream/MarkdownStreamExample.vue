<script setup lang="ts">
import { computed, ref } from "vue";
import { Markdown } from "../../../registry/markdown/index.ts";
import { chunks, whole } from "./chunks.ts";

const count = ref(0);
const elsewhere = ref(false);
const value = computed(() => chunks.slice(0, count.value).join(""));
</script>

<template>
  <div data-slot="example-stream">
    <button data-slot="example-next" type="button" :disabled="count >= chunks.length" @click="count += 1">Next chunk</button>
    <button data-slot="example-whole" type="button" @click="elsewhere = true">Whole text</button>
    <p data-slot="example-count">{{ `Chunk ${count} of ${chunks.length}` }}</p>
    <div data-slot="example-streamed"><Markdown :value="value" :streaming="count < chunks.length" /></div>
    <div v-if="elsewhere" data-slot="example-final"><Markdown :value="whole" /></div>
  </div>
</template>
