<script setup lang="ts">
import { computed, inject } from "vue";

import { AvatarStack } from "@vite-hub/ui";

import type { ComputedRef } from "vue";
import type { ConsoleLivePerson } from "../client/live";
import Icon from "./console-icon.vue";

const props = defineProps<{
  description?: string;
  error?: string;
  control?: string;
  depth?: number;
  icon: string;
  label: string;
  missing?: boolean;
  wide?: boolean;
}>();

const fieldPeople = inject<ComputedRef<Record<string, ConsoleLivePerson[]>> | undefined>("vitehubFieldPeople", undefined);
const people = computed(() => (props.control ? fieldPeople?.value[props.control] ?? [] : []));
</script>

<template>
  <div
    class="grid min-h-8 grid-cols-1 items-start gap-x-1 pb-2 sm:pb-0"
    :class="wide ? '' : 'sm:grid-cols-[minmax(0,var(--vh-property-label))_minmax(0,1fr)]'"
    :style="{ '--vh-property-label': `calc(10rem - ${depth ?? 0} * 1.5rem)` }"
    :data-vitehub-field="control"
  >
    <label
      :for="control"
      class="flex h-7 min-w-0 items-center gap-2 rounded-md px-1.5 text-[13px] text-muted sm:h-8"
      :class="error ? 'text-error' : ''"
      :title="description"
    >
      <Icon :name="icon" class="size-4 shrink-0 opacity-70" aria-hidden="true" />
      <span class="truncate">{{ label }}</span>
      <span v-if="missing" class="size-1.5 shrink-0 rounded-full bg-error" aria-hidden="true" />
      <span v-if="missing" class="sr-only">(required)</span>
      <span v-if="people.length" class="ms-auto" role="img" :aria-label="people.map(person => `${person.name} is editing this field`).join(', ')">
        <AvatarStack aria-hidden="true" :style="{ '--vh-avatar-size': '1rem' }" :people="people" variant="outline" />
      </span>
    </label>
    <div class="min-w-0">
      <slot />
      <p v-if="error" :id="control ? `${control}-error` : undefined" class="px-2.5 pt-0.5 pb-1.5 text-xs text-error">{{ error }}</p>
    </div>
  </div>
</template>

<style>
[data-slot="document-header"] [data-vitehub-field] {
  --vh-property-label: 8.5rem !important;
  column-gap: 0.75rem;
}

[data-slot="document-header"] [data-vitehub-field] > label {
  padding-inline: 0;
}

[data-slot="document-header"] [data-vitehub-field] > div {
  margin-inline-start: -0.625rem;
}
</style>
