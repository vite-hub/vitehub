<script setup lang="ts">
import { TabList } from "@vite-hub/ui"
import type { VNode } from "vue"

const slots = useSlots()
const items = computed(() => (slots.default?.() ?? []).filter((node: VNode) => typeof node.type === "object"))
const labels = computed(() => items.value.map((node, at) => String(node.props?.label ?? `Example ${at + 1}`)))
const active = ref(0)
const opened = ref(new Set([0]))
const view = ref<"preview" | "code">("preview")
const tabs = computed(() => labels.value.map((label, at) => ({ label, value: at })))

watch(active, (at) => opened.value.add(at))
</script>

<template>
  <div class="vh-examples">
    <TabList v-model="active" :items="tabs" class="vh-examples-tabs" aria-label="Examples" />
    <div
      v-for="(item, at) in items"
      v-show="at === active"
      :key="at"
      role="tabpanel"
      :aria-label="labels[at]"
      class="vh-examples-panel"
    >
      <component :is="item" v-if="opened.has(at)" v-model:view="view" />
    </div>
  </div>
</template>

<style scoped>
.vh-examples {
  position: relative;
  margin: 2.5rem 0 1.5rem;
}

/* The theme's underline tabs. Room is kept at the end for the controls of the open example. */
.vh-examples-tabs {
  margin: 0 15.5rem 0.75rem 0;
  overflow-x: auto;
  scrollbar-width: none;
}

.vh-examples-panel > :deep(.vh-example) {
  margin-block: 0;
}

.vh-examples-panel :deep(.vh-example-bar) {
  position: absolute;
  top: 0.3rem;
  right: 0;
  margin: 0;
}

/* On a narrow page the controls take their own row under the tabs. */
@media (width < 40rem) {
  .vh-examples-tabs {
    margin-right: 0;
  }

  .vh-examples-panel :deep(.vh-example-bar) {
    position: static;
    margin-bottom: 0.5rem;
  }
}

</style>
