<script setup lang="ts">
import { computed, ref } from "vue";
import ConsoleEmpty from "./console-empty.vue";

const props = defineProps<{
  outline: readonly { id: string; level: number; pos: number; text: string }[];
}>();

const emit = defineEmits<{ select: [pos: number] }>();

const selected = ref<number>();
const rows = computed(() => {
  const parents: number[] = [];
  return props.outline.map(heading => {
    while (parents.length && parents[parents.length - 1]! >= heading.level) parents.pop();
    parents.push(heading.level);
    return { ...heading, depth: parents.length - 1 };
  });
});

function select(pos: number): void {
  selected.value = pos;
  emit("select", pos);
}
</script>

<template>
  <div class="min-h-0 flex-1 overflow-y-auto p-4">
    <nav aria-label="Outline">
      <ConsoleEmpty
        v-if="!outline.length"
        variant="naked"
        size="sm"
        icon="i-lucide-list-tree"
        title="No headings yet"
        description="Headings in the body show here."
      />
      <ol v-else class="grid text-sm/5">
        <li v-for="row in rows" :key="row.pos" :style="{ '--vitehub-outline-depth': row.depth }" class="vitehub-outline-item">
          <button
            type="button"
            class="vitehub-outline-link block w-full px-3 py-1.5 text-start break-words hover:bg-elevated"
            :class="row.depth ? 'text-muted' : 'font-medium text-highlighted'"
            :aria-current="row.pos === selected ? 'location' : undefined"
            @click="select(row.pos)"
          >
            {{ row.text }}
          </button>
        </li>
      </ol>
    </nav>
  </div>
</template>

<style>
.vitehub-outline-item {
  margin-inline-start: calc(var(--vitehub-outline-depth) * 1.125rem);
}
.vitehub-outline-link {
  border-inline-start: 2px solid var(--ui-border);
}
.vitehub-outline-link:hover {
  border-color: var(--ui-text-dimmed);
}
.vitehub-outline-link[aria-current] {
  border-color: var(--ui-primary);
  color: var(--ui-primary);
}
</style>
