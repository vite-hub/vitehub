<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref } from "vue";
import { CommentLayer } from "../../../src/components/comment-layer.ts";
import { useComments } from "../../../src/headless/comments.ts";
import { CommentSelectionBar } from "../../../registry/comments/index.ts";
import "../../../registry/core/vitehub.css";
import "../../../comment-marks.css";
import "../../../registry/comments/comments.css";
import { observePage, options } from "./model.ts";

const comments = useComments(options());
const selected = ref(false);
const quote = ref("");
let stop: () => void;
onMounted(() => { stop = observePage(comments.client, active => selected.value = active, text => quote.value = text); });
onBeforeUnmount(() => stop());
</script>

<template>
  <div data-slot="example-comments-layer" style="height: 180vh">
    <p id="passage" style="margin: 0 auto; width: 60%; padding: 160px 0">Check this price.</p>
    <output>{{ quote }}</output>
    <CommentSelectionBar v-if="selected" @comment="comments.enter()" />
    <CommentLayer :comments="comments" />
  </div>
</template>
