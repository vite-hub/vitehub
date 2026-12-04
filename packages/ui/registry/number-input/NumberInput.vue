<script setup lang="ts">
import "../core/vitehub.css";
import "./number-input.css";
import { Minus, Plus } from "@lucide/vue";
import {
  NumberInput as NumberInputPart,
  NumberInputControl,
  NumberInputDecrement,
  NumberInputGroup,
  NumberInputIncrement,
} from "@ui-sdk/vue/number-input";
import type { NumberInputEmits, NumberInputProps, NumberInputSlots } from "./types.ts";

defineOptions({ inheritAttrs: false });
const model = defineModel<number | null | undefined>({ default: undefined });
const {
  defaultValue,
  min,
  max,
  step,
  placeholder,
  size = "md",
  invalid = false,
  disabled = false,
  readOnly = false,
  required = false,
  name,
  incrementLabel = "Increase",
  decrementLabel = "Decrease",
} = defineProps<NumberInputProps>();
defineEmits<NumberInputEmits>();
defineSlots<NumberInputSlots>();
</script>

<template>
  <NumberInputPart
    v-model:value="model"
    :default-value="defaultValue ?? undefined"
    :min="min"
    :max="max"
    :step="step"
    :disabled="disabled || undefined"
    :read-only="readOnly || undefined"
    :required="required || undefined"
    :name="name"
    :data-size="size"
    :data-invalid="invalid || undefined"
  >
    <NumberInputGroup>
      <NumberInputDecrement :aria-label="decrementLabel"><slot name="decrement-icon"><Minus aria-hidden="true" /></slot></NumberInputDecrement>
      <NumberInputControl v-bind="{ ...$attrs, ...(invalid ? { 'aria-invalid': 'true' } : {}) }" :placeholder="placeholder" />
      <NumberInputIncrement :aria-label="incrementLabel"><slot name="increment-icon"><Plus aria-hidden="true" /></slot></NumberInputIncrement>
    </NumberInputGroup>
  </NumberInputPart>
</template>
