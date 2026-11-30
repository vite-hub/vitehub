<script setup lang="ts">
import "../core/vitehub.css";
import "./radio-group.css";
import { RadioGroup as RadioGroupPart } from "@ui-sdk/vue/radio";
import { computed } from "vue";
import RadioGroupItem from "./RadioGroupItem.vue";
import type { RadioGroupEmits, RadioGroupItemData, RadioGroupProps, RadioGroupSlots } from "./types.ts";

const model = defineModel<string | null | undefined>({ default: undefined });
const {
  defaultValue,
  items,
  orientation = "vertical",
  variant = "ghost",
  disabled = false,
  required = false,
  name,
  loop = false,
} = defineProps<RadioGroupProps>();
defineEmits<RadioGroupEmits>();
defineSlots<RadioGroupSlots>();

const options = computed<RadioGroupItemData[]>(() => (items ?? []).map((item) => typeof item === "string" ? { label: item, value: item } : item));
</script>

<template>
  <RadioGroupPart
    v-model:value="model"
    :default-value="defaultValue ?? undefined"
    :disabled="disabled || undefined"
    :required="required || undefined"
    :name="name"
    :loop="loop || undefined"
    :aria-orientation="orientation"
    :data-orientation="orientation"
    :data-variant="variant"
  >
    <slot>
      <RadioGroupItem
        v-for="item in options"
        :key="item.value"
        :value="item.value"
        :label="item.label"
        :description="item.description"
        :disabled="item.disabled"
      />
    </slot>
  </RadioGroupPart>
</template>
