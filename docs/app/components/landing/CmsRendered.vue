<script setup lang="ts">
import { Markdown } from "@comark/vue";
import { createMarkdownParser } from "comark";
import { safeParse } from "markshape";
import { comark, type ComarkNode } from "markshape/comark";
import { Nodes } from "markshape/vue";
import type { Component } from "vue";
import { Changelog, Features, Pricing } from "./cms-blocks";
import CmsChangelog from "./CmsChangelog.vue";
import CmsFeatures from "./CmsFeatures.vue";
import CmsPricing from "./CmsPricing.vue";

const props = defineProps<{ text: string }>();

const parse = createMarkdownParser({ autoUnwrap: false, headingIds: false, autoClose: false });
const reader = comark();
const blocks = {
  pricing: [Pricing, CmsPricing],
  changelog: [Changelog, CmsChangelog],
  features: [Features, CmsFeatures],
} as const;

const split = (text: string) => {
  const at = text.search(/^::[a-z]/m);
  return at < 0 ? { before: text, fence: "" } : { before: text.slice(0, at), fence: text.slice(at) };
};

async function read(text: string) {
  for (const node of (await parse(split(text).fence)).nodes) {
    if (!Array.isArray(node) || node[0] === null) continue;
    const entry = blocks[node[0] as keyof typeof blocks];
    if (!entry) continue;
    const result = safeParse(entry[0], reader.from(node as ComarkNode));
    if (result.success) return { component: entry[1] as Component, output: result.output as Record<string, unknown> };
  }
}

const shown = shallowRef(await read(props.text));
let run = 0;
watch(() => props.text, async (text) => {
  const id = ++run;
  const next = await read(text);
  if (id === run && next) shown.value = next;
});
const content = computed(() => {
  const { body = [], ...rest } = shown.value?.output ?? {};
  return { body: body as never, props: rest };
});
</script>

<template>
  <Markdown v-if="split(text).before.trim()" :value="split(text).before" />
  <component :is="shown.component" v-if="shown" v-bind="content.props"><Nodes :of="content.body" /></component>
  <Markdown v-else-if="split(text).fence" :value="split(text).fence" />
</template>
