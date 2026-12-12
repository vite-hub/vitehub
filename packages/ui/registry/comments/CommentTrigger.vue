<script setup lang="ts">
import "../core/vitehub.css";
import "./comments.css";
import { computed, useTemplateRef } from "vue";
import { CommentIcon } from "./comment-icon.ts";
import type { CommentTriggerProps, CommentTriggerSlots } from "./types.ts";

defineOptions({ name: "CommentTrigger" });
const props = withDefaults(defineProps<CommentTriggerProps>(), { active: undefined });
defineSlots<CommentTriggerSlots>();
const control = useTemplateRef<HTMLElement>("control");
defineExpose({ focus: (options?: FocusOptions) => control.value?.focus(options) });
const fresh = computed(() => props.active ? 0 : props.unseen);
const name = computed(() => [
  "Comments",
  props.count && `${props.count} open`,
  fresh.value && `${fresh.value} new since you last looked`,
].filter(Boolean).join(", "));
</script>

<template>
  <component
    :is="href ? 'a' : 'button'"
    ref="control"
    :type="href ? undefined : 'button'"
    :href="href"
    data-slot="comment-trigger"
    data-comment-trigger=""
    :data-chosen="active ? '' : undefined"
    :aria-label="name"
    :aria-pressed="href || $attrs['aria-expanded'] !== undefined ? undefined : active"
  >
    <slot name="icon"><CommentIcon :active="active" :leading="!!href" /></slot>
    <slot v-if="!iconOnly"><span data-slot="label">Comments</span></slot>
    <slot v-if="count" name="count" :count="count">
      <span data-slot="comment-count" class="count">{{ count }}</span>
    </slot>
    <span v-if="fresh" data-slot="comment-count" data-unseen="">{{ fresh }} new</span>
  </component>
</template>
