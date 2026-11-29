<script setup lang="ts" generic="Part extends UIMessage['parts'][number]">
import "../core/vitehub.css";
import "./message-parts.css";
import type { UIMessage } from "ai";
import { MessagePartsRenderer } from "@vite-hub/ui/message-parts";
import { Markdown, MarkdownImage } from "../markdown/index.ts";
import type { MessagePartsProps, MessagePartsSlots } from "./types.ts";

defineOptions({ name: "MessageParts" });
const { parts, streaming = false } = defineProps<MessagePartsProps<Part>>();
defineSlots<MessagePartsSlots<Part>>();

function imageOf(image: string | undefined, mediaType: string, url: unknown): string | undefined {
  if (image) return image;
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
      <MarkdownImage v-if="imageOf(scope.image, scope.mediaType, scope.part.url)" :src="imageOf(scope.image, scope.mediaType, scope.part.url)" :alt="scope.name" />
    </template>
    <template v-for="(_, name) in $slots" #[name]="scope">
      <slot :name="name" v-bind="scope" />
    </template>
  </MessagePartsRenderer>
</template>
