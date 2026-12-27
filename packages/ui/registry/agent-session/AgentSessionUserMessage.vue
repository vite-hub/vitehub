<script setup lang="ts">
import { computed, ref } from "vue";
import { isLongMessage } from "./core.ts";

defineOptions({ name: "AgentSessionUserMessage" });
const { text } = defineProps<{ text: string }>();

const expanded = ref(false);
const long = computed(() => isLongMessage(text));
const folded = computed(() => long.value && !expanded.value);
</script>

<template>
  <div data-slot="agent-session-user">
    <h3 data-slot="agent-session-sr">You</h3>
    <div data-slot="agent-session-bubble" :data-folded="folded ? '' : undefined">
      <div data-slot="agent-session-bubble-text">{{ text }}</div>
      <button
        v-if="long"
        type="button"
        data-slot="agent-session-bubble-more"
        :aria-expanded="expanded ? 'true' : 'false'"
        @click="expanded = !expanded"
      >
        {{ expanded ? "Show less" : "Show more" }}
      </button>
    </div>
  </div>
</template>
