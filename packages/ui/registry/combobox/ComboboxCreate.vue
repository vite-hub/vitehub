<script setup lang="ts">
import { Plus } from "@lucide/vue";
import { ComboboxCreate as ComboboxCreatePart } from "@ui-sdk/vue/combobox";
import type { ComboboxCreateEmits, ComboboxCreateProps, ComboboxCreateSlots } from "./types.ts";

const { label = "Create", minLength = 1 } = defineProps<ComboboxCreateProps>();
const emit = defineEmits<ComboboxCreateEmits>();
defineSlots<ComboboxCreateSlots>();
const create = (query: string) => emit("create", { query });
</script>

<template>
  <ComboboxCreatePart v-slot="{ state }" :min-length="minLength" :on-create="create">
    <slot :query="state.query">
      <Plus aria-hidden="true" />
      <span data-slot="combobox-create-label">{{ label }} “{{ state.query }}”</span>
    </slot>
  </ComboboxCreatePart>
</template>
