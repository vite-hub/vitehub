<script lang="ts">
import { defineAsyncComponent } from "vue";

const MarkdownRenderer = defineAsyncComponent(() => import("@vite-hub/ui/markdown").then(module => module.MarkdownRenderer));
const MarkdownCodeBlock = defineAsyncComponent(() => import("./MarkdownCodeBlock.vue"));
const MarkdownImage = defineAsyncComponent(() => import("./MarkdownImage.vue"));
</script>

<script setup lang="ts">
import "../core/vitehub.css";
import "./markdown.css";
import { computed, getCurrentInstance, type Component, type PropType } from "vue";
import type { MarkdownOptions, MarkdownPlugins, MarkdownValue } from "./types.ts";

defineOptions({ name: "Markdown", inheritAttrs: false });
const props = defineProps({
  value: { type: [String, Object] as PropType<MarkdownValue>, default: "" },
  components: Object as PropType<Record<string, Component>>,
  plugins: Array as PropType<MarkdownPlugins>,
  options: Object as PropType<MarkdownOptions>,
  streaming: Boolean,
});

const instance = getCurrentInstance();
const hasParentSuspense = Boolean(instance && "suspense" in instance && instance.suspense);
const parts = computed<Record<string, Component>>(() => ({ pre: MarkdownCodeBlock, img: MarkdownImage, ...props.components }));
const text = computed(() => (typeof props.value === "string" ? props.value : ""));
</script>

<template>
  <MarkdownRenderer v-if="hasParentSuspense" v-bind="$attrs" data-slot="markdown" class="vh-typeset vh-typeset-chat" :value="value" :components="parts" :plugins="plugins" :options="options" :streaming="streaming" />
  <Suspense v-else>
    <MarkdownRenderer v-bind="$attrs" data-slot="markdown" class="vh-typeset vh-typeset-chat" :value="value" :components="parts" :plugins="plugins" :options="options" :streaming="streaming" />
    <template #fallback>
      <div v-bind="$attrs" data-slot="markdown" class="vh-typeset vh-typeset-chat">{{ text }}</div>
    </template>
  </Suspense>
</template>
