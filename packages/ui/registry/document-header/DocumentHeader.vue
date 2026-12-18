<script setup lang="ts">
import "../core/vitehub.css";
import "./document-header.css";
import { ChevronDown } from "@lucide/vue";
import { computed, ref, useId } from "vue";
import type { DocumentHeaderEmits, DocumentHeaderProps, DocumentHeaderSlots } from "./types.ts";

defineOptions({ name: "DocumentHeader" });

const props = withDefaults(defineProps<DocumentHeaderProps>(), {
  expanded: undefined,
  defaultExpanded: false,
  moreLabel: "See more",
  lessLabel: "See less",
});

const emit = defineEmits<DocumentHeaderEmits>();
defineSlots<DocumentHeaderSlots>();

const moreId = useId();
const localExpanded = ref(props.defaultExpanded);
const isExpanded = computed({
  get: () => props.expanded ?? localExpanded.value,
  set: (value: boolean) => {
    if (value === (props.expanded ?? localExpanded.value)) return;
    if (props.expanded === undefined) localExpanded.value = value;
    emit("update:expanded", value);
  },
});

const defaultWordPair = computed(() => props.moreLabel === "See more" && props.lessLabel === "See less");
</script>

<template>
  <header data-slot="document-header" :data-expanded="isExpanded ? '' : undefined">
    <div v-if="$slots.eyebrow" data-slot="document-header-eyebrow">
      <slot name="eyebrow" />
    </div>

    <div data-slot="document-header-top">
      <div v-if="$slots.title || title" data-slot="document-header-heading">
        <slot name="title">
          <h1 data-slot="document-header-title">{{ title }}</h1>
        </slot>
      </div>
      <div v-if="$slots.actions || $slots.more" data-slot="document-header-actions">
        <button
          v-if="$slots.more"
          type="button"
          data-slot="document-header-toggle"
          :aria-controls="moreId"
          :aria-expanded="isExpanded ? 'true' : 'false'"
          @click="isExpanded = !isExpanded"
        >
          <span v-if="defaultWordPair">
            See
            <span data-slot="document-header-toggle-word">
              <span :aria-hidden="isExpanded ? 'true' : undefined">more</span>
              <span :aria-hidden="!isExpanded ? 'true' : undefined">less</span>
            </span>
          </span>
          <span v-else>{{ isExpanded ? lessLabel : moreLabel }}</span>
          <ChevronDown data-slot="document-header-toggle-icon" aria-hidden="true" />
        </button>
        <slot name="actions" />
      </div>
    </div>

    <dl v-if="$slots.default || $slots.more" data-slot="document-header-meta">
      <div v-if="$slots.default" data-slot="document-header-primary">
        <slot />
      </div>
      <div v-if="$slots.more" :id="moreId" data-slot="document-header-more" :inert="!isExpanded">
        <div data-slot="document-header-more-inner">
          <slot name="more" />
        </div>
      </div>
    </dl>
  </header>
</template>
