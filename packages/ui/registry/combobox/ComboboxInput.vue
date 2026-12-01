<script setup lang="ts">
import { ChevronDown, X } from "@lucide/vue";
import {
  ComboboxChip,
  ComboboxChipRemove,
  ComboboxChips,
  ComboboxInput as ComboboxInputPart,
  ComboboxTrigger,
  ComboboxValue,
} from "@ui-sdk/vue/combobox";
import { useComboboxContext } from "./context.ts";
import type { ComboboxInputProps, ComboboxInputSlots } from "./types.ts";

defineOptions({ inheritAttrs: false });
const { placeholder, size = "md", invalid = false, removeLabel = "Remove", triggerLabel = "Show options" } = defineProps<ComboboxInputProps>();
defineSlots<ComboboxInputSlots>();
const { multiple } = useComboboxContext();
const invalidAttrs = () => invalid ? { "aria-invalid": "true" as const, "data-invalid": "" } : {};
const valuesOf = (value: unknown): string[] => Array.isArray(value) ? value.map(String) : [];
</script>

<template>
  <div data-slot="combobox-control" :data-size="size" :data-invalid="invalid || undefined">
    <ComboboxChips v-if="multiple()">
      <ComboboxValue v-slot="{ state }">
        <ComboboxChip v-for="(value, index) in valuesOf(state.value)" :key="value" :value="value">
          <span data-slot="combobox-chip-label">{{ state.labels[index] }}</span>
          <ComboboxChipRemove :aria-label="`${removeLabel} ${state.labels[index]}`"><X aria-hidden="true" /></ComboboxChipRemove>
        </ComboboxChip>
      </ComboboxValue>
      <ComboboxInputPart v-bind="{ ...$attrs, ...invalidAttrs() }" :placeholder="placeholder" />
    </ComboboxChips>
    <span v-else data-slot="combobox-field">
      <ComboboxInputPart v-bind="{ ...$attrs, ...invalidAttrs() }" :placeholder="placeholder" />
    </span>
    <ComboboxTrigger :aria-label="triggerLabel">
      <slot name="icon"><ChevronDown aria-hidden="true" data-slot="combobox-trigger-icon" /></slot>
    </ComboboxTrigger>
  </div>
</template>
