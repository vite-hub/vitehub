<script setup lang="ts">
import { computed } from "vue";

import { consoleHintParts } from "../client/documents";

const props = defineProps<{ code?: boolean; text: string }>();

const parts = computed(() => (props.code ? [{ code: true, text: props.text }] : consoleHintParts(props.text)));
</script>

<template>
  <!-- One line of markup, so no space falls between code and the punctuation after it. -->
  <template v-for="(part, index) in parts" :key="index"><code v-if="part.code" class="rounded-md bg-elevated px-1 py-px font-mono text-[max(0.9em,0.75rem)] text-highlighted box-decoration-clone">{{ part.text }}</code><template v-else>{{ part.text }}</template></template>
</template>
