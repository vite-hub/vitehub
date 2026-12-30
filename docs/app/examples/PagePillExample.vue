<script setup lang="ts">
import { PagePill } from "@vite-hub/ui";
import { ref } from "vue";

const design = ref(true);
const step = ref(2);
const latest = ref(step.value);
const sizes = [18, 24, 32, 40];

function enlarge() {
  step.value++;
  latest.value = step.value;
}
</script>

<template>
  <div class="w-full text-center" style="contain: layout; height: 14rem">
    <p class="pt-6 font-semibold" :style="{ fontSize: sizes[step] + 'px' }">Heading</p>
    <PagePill label="Heading tools">
      <button type="button" :aria-pressed="design" @click="design = !design">
        <Icon name="i-lucide-pen-tool" /> Design
      </button>
      <button type="button" :disabled="step === sizes.length - 1" @click="enlarge">
        <Icon name="i-lucide-zoom-in" /> Enlarge
      </button>
      <template v-if="design" #tab>
        <button type="button" aria-label="Undo" title="Undo" :disabled="step === 0" @click="step--">
          <Icon name="i-lucide-undo-2" />
        </button>
        <button type="button" aria-label="Redo" title="Redo" :disabled="step === latest" @click="step++">
          <Icon name="i-lucide-redo-2" />
        </button>
        <button type="button" aria-label="Reset" title="Reset" :disabled="step === 0" @click="step = 0">
          <Icon name="i-lucide-rotate-ccw" />
        </button>
      </template>
    </PagePill>
  </div>
</template>
