<script setup lang="ts">
import "../core/vitehub.css";
import "./date-input.css";
import { DateInput as DateInputPart } from "@ui-sdk/vue/date-input";
import type { DateInputEmits, DateInputProps } from "./types.ts";

const model = defineModel<string | null | undefined>({ default: undefined });
const {
  defaultValue,
  min,
  max,
  granularity,
  hourCycle,
  locale,
  size = "md",
  variant = "outline",
  invalid = false,
  disabled = false,
  readOnly = false,
  required = false,
  name,
} = defineProps<DateInputProps>();
defineEmits<DateInputEmits>();
</script>

<template>
  <DateInputPart
    v-model:value="model"
    :default-value="defaultValue ?? undefined"
    :min="min"
    :max="max"
    :granularity="granularity"
    :hour-cycle="hourCycle"
    :locale="locale"
    :disabled="disabled || undefined"
    :read-only="readOnly || undefined"
    :required="required || undefined"
    :name="name"
    :data-size="size"
    :data-variant="variant"
    v-bind="invalid ? { 'aria-invalid': 'true', 'data-invalid': '' } : {}"
  />
</template>
