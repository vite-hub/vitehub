<script setup lang="ts">
import type { UIMessage } from "ai";
import { MessageParts } from "../message-parts/index.ts";

const parts: UIMessage["parts"] = [
  { type: "reasoning", state: "done", text: "Read the build log before answering." },
  { type: "tool-read_file", toolCallId: "call-1", state: "output-available", input: { path: "build.log" }, output: "FATAL ERROR: Reached heap limit" },
  { type: "text", state: "done", text: "The build ran out of memory. Raise the limit with `NODE_OPTIONS=--max-old-space-size=4096`." },
  { type: "source-url", sourceId: "source-1", url: "https://nodejs.org/api/cli.html#--max-old-space-sizesize-in-mib", title: "Node.js CLI options" },
];
</script>

<template>
  <div data-slot="example-message-parts" style="max-width: 36rem">
    <MessageParts :parts="parts" />
  </div>
</template>
