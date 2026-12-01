<script setup lang="ts">
import "../core/vitehub.css";
import "./time-input.css";
import { TimeInput as TimeInputPart } from "@ui-sdk/vue/time-input";
import type { TimeInputEmits, TimeInputProps } from "./types.ts";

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
} = defineProps<TimeInputProps>();
defineEmits<TimeInputEmits>();
</script>

<template>
  <TimeInputPart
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
