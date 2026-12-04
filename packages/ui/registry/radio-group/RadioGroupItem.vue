<script setup lang="ts">
import { Radio, RadioIndicator } from "@ui-sdk/vue/radio";
import { useId } from "vue";
import type { RadioGroupItemProps, RadioGroupItemSlots } from "./types.ts";

const { value, label, description, disabled = false } = defineProps<RadioGroupItemProps>();
const slots = defineSlots<RadioGroupItemSlots>();
const descriptionId = useId();
</script>

<template>
  <label data-slot="radio-group-item" :data-disabled="disabled || undefined">
    <Radio :value="value" :disabled="disabled || undefined" :aria-describedby="description || slots.description ? descriptionId : undefined">
      <template #render="{ props: part, children }">
        <button v-bind="part" data-slot="radio-group-radio"><component :is="children" /></button>
      </template>
      <RadioIndicator>
        <template #render="{ props: part, children }">
          <span v-bind="part" data-slot="radio-group-indicator"><component :is="children" /></span>
        </template>
      </RadioIndicator>
    </Radio>
    <span data-slot="radio-group-text">
      <span data-slot="radio-group-label"><slot>{{ label ?? value }}</slot></span>
      <span v-if="description || slots.description" :id="descriptionId" data-slot="radio-group-description"><slot name="description">{{ description }}</slot></span>
    </span>
  </label>
</template>
