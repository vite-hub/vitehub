<script setup lang="ts">
import type { DocumentHeaderRowProps, DocumentHeaderRowSlots } from "./types.ts";

defineOptions({ name: "DocumentHeaderRow" });

defineProps<DocumentHeaderRowProps>();
defineSlots<DocumentHeaderRowSlots>();
</script>

<template>
  <div
    data-slot="document-header-row"
    :data-wide="wide ? '' : undefined"
    :data-error="error ? '' : undefined"
  >
    <dt data-slot="document-header-label" :title="description">
      <span v-if="$slots.icon" data-slot="document-header-label-icon" aria-hidden="true">
        <slot name="icon" />
      </span>
      <label v-if="control" :for="control" data-slot="document-header-label-text">{{ label }}</label>
      <span v-else data-slot="document-header-label-text">{{ label }}</span>
      <span v-if="missing" data-slot="document-header-missing" aria-hidden="true" />
      <slot name="label-trailing" />
    </dt>
    <dd data-slot="document-header-value">
      <slot />
      <p v-if="error" :id="control ? `${control}-error` : undefined" data-slot="document-header-error">{{ error }}</p>
    </dd>
  </div>
</template>
