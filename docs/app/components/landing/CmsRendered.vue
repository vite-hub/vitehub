<script setup lang="ts">
import { MarkdownDocument } from "@comark/vue";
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

async function read(text: string) {
  const { nodes } = await parse(text);
  return nodes.map((node) => {
    if (Array.isArray(node) && node[0] !== null && Object.hasOwn(blocks, node[0])) {
      const [schema, component] = blocks[node[0] as keyof typeof blocks];
      const result = safeParse(schema, reader.from(node as ComarkNode));
      if (result.success) {
        const { body = [], ...props } = result.output;
        return { component: component as Component, body, props };
      }
    }
    return { document: { nodes: [node] } };
  });
}

const initial = props.text;
const shown = shallowRef(await read(initial));
let run = 0;
watch(() => props.text, async (text) => {
  const id = ++run;
  const next = await read(text);
  if (id === run) shown.value = next;
}, { immediate: initial !== props.text });
</script>

<template>
  <template v-for="(part, index) in shown" :key="index">
    <MarkdownDocument v-if="part.document" :value="part.document" />
    <component :is="part.component" v-else v-bind="part.props"><Nodes :of="part.body" /></component>
  </template>
</template>
