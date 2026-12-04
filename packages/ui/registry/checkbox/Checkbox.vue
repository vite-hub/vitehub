<script setup lang="ts">
import "../core/vitehub.css";
import "./checkbox.css";
import { Check, Minus } from "@lucide/vue";
import { Checkbox as CheckboxPart, CheckboxIndicator } from "@ui-sdk/vue/checkbox";
import { useId } from "vue";
import type { CheckboxEmits, CheckboxProps, CheckboxSlots } from "./types.ts";

defineOptions({ inheritAttrs: false });
const model = defineModel<boolean | "indeterminate" | undefined>({ default: undefined });
const { defaultValue = false, label, description, disabled = false, required = false, name, value } = defineProps<CheckboxProps>();
defineEmits<CheckboxEmits>();
const slots = defineSlots<CheckboxSlots>();
const descriptionId = useId();
</script>

<template>
  <label v-if="label || slots.default" data-slot="checkbox-label" :data-disabled="disabled || undefined">
    <CheckboxPart
      v-bind="$attrs"
      v-model:checked="model"
      :default-checked="defaultValue || undefined"
      :disabled="disabled || undefined"
      :required="required || undefined"
      :name="name"
      :value="value"
      :aria-describedby="[$attrs['aria-describedby'], description || slots.description ? descriptionId : undefined].filter(Boolean).join(' ') || undefined"
    >
      <CheckboxIndicator v-slot="{ state }">
        <Minus v-if="state.indeterminate" aria-hidden="true" />
        <Check v-else aria-hidden="true" />
      </CheckboxIndicator>
    </CheckboxPart>
    <span data-slot="checkbox-text">
      <span data-slot="checkbox-title"><slot>{{ label }}</slot></span>
      <span v-if="description || slots.description" :id="descriptionId" data-slot="checkbox-description"><slot name="description">{{ description }}</slot></span>
    </span>
  </label>
  <CheckboxPart
    v-else
    v-bind="$attrs"
    v-model:checked="model"
    :default-checked="defaultValue || undefined"
    :disabled="disabled || undefined"
    :required="required || undefined"
    :name="name"
    :value="value"
  >
    <CheckboxIndicator v-slot="{ state }">
      <Minus v-if="state.indeterminate" aria-hidden="true" />
      <Check v-else aria-hidden="true" />
    </CheckboxIndicator>
  </CheckboxPart>
</template>
