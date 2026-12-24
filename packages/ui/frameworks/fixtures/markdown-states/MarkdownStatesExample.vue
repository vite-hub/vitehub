<script setup lang="ts">
import { defineComponent, h, onErrorCaptured, ref } from "vue";
import { Markdown } from "../../../registry/markdown/index.ts";
import { document, missing, text } from "./document.ts";

const html = ref(false);
const broken = ref(false);
const message = ref<string>();
const plugins = [{ name: "html" }];
const CallerPre = defineComponent({
  inheritAttrs: false,
  props: { language: String },
  setup: (props, { slots }) => () => h("figure", { "data-slot": "caller-pre" }, [h("figcaption", props.language), slots.default?.()]),
});
const components = { pre: CallerPre };

onErrorCaptured((error) => {
  message.value = String(error);
  return false;
});
</script>

<template>
  <div data-slot="example-states">
    <div data-slot="example-document"><Markdown :value="document" /></div>
    <div data-slot="example-caller"><Markdown :value="text" :components="components" /></div>
    <div data-slot="example-still" data-motion="none"><Markdown :value="document" /></div>
    <button data-slot="example-missing-button" type="button" @click="broken = true">Add a missing image</button>
    <div v-if="broken" data-slot="example-missing"><Markdown :value="missing" /></div>
    <button data-slot="example-html-button" type="button" @click="html = true">Add the html plugin</button>
    <div v-if="html" data-slot="example-html">
      <p v-if="message !== undefined" data-slot="example-error">{{ message }}</p>
      <Markdown v-else :value="text" :plugins="plugins" />
    </div>
  </div>
</template>
