<script setup lang="ts">
import "../core/vitehub.css";
import "./message-parts.css";
import { MessagePartsRenderer } from "@vite-hub/ui/message-parts";
import { Markdown, MarkdownImage } from "../markdown/index.ts";
import { imageOf } from "./image.ts";
import type { MessagePartsProps, MessagePartsSlots } from "./types.ts";

defineOptions({ name: "MessageParts" });
const { parts, streaming = false } = defineProps<MessagePartsProps>();
const slots = defineSlots<MessagePartsSlots>();
const slotNames = () => Object.keys(slots) as (keyof MessagePartsSlots)[];
</script>

<template>
  <MessagePartsRenderer data-slot="message-parts" :parts="parts" :streaming="streaming">
    <template v-if="!$slots.markdown" #markdown="scope">
      <Markdown :value="scope.value" :streaming="scope.streaming" />
    </template>
    <template v-if="!$slots.file" #file="scope">
      <MarkdownImage v-if="imageOf(scope)" :src="imageOf(scope)" :alt="scope.name" />
    </template>
    <template v-for="name in slotNames()" #[name]="scope">
      <slot :name="name as never" v-bind="scope" />
    </template>
  </MessagePartsRenderer>
</template>
