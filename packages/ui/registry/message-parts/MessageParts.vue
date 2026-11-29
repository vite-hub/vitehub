<script setup lang="ts" generic="Part extends UIMessage['parts'][number]">
import "../core/vitehub.css";
import "./message-parts.css";
import type { UIMessage } from "ai";
import { MessagePartsRenderer } from "@vite-hub/ui/message-parts";
import { Markdown, MarkdownImage } from "../markdown/index.ts";
import type { MessagePartsProps, MessagePartsSlots } from "./types.ts";

defineOptions({ name: "MessageParts" });
const { parts, streaming = false } = defineProps<MessagePartsProps<Part>>();
const slots = defineSlots<MessagePartsSlots<Part>>();
const slotNames = () => Object.keys(slots) as (keyof MessagePartsSlots<Part>)[];

function imageOf({ image, mediaType, part }: Parameters<NonNullable<MessagePartsSlots<Part>["file"]>>[0]): string | undefined {
  if (image) return image;
  const url = "url" in part ? part.url : undefined;
  if (typeof url === "string" && url && !URL.canParse(url) && (mediaType === "image" || mediaType.startsWith("image/"))) return url;
  return undefined;
}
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
