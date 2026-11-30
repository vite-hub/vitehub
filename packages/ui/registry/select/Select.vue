<script setup lang="ts">
import "../core/vitehub.css";
import "./select.css";
import { Select as SelectPart } from "@ui-sdk/vue/select";
import { computed } from "vue";
import SelectContent from "./SelectContent.vue";
import SelectItem from "./SelectItem.vue";
import SelectTrigger from "./SelectTrigger.vue";
import SelectValue from "./SelectValue.vue";
import type { SelectEmits, SelectItemData, SelectItemValue, SelectProps, SelectSlots } from "./types.ts";

defineOptions({ inheritAttrs: false });
const model = defineModel<SelectItemValue | null | undefined>({ default: undefined });
const open = defineModel<boolean | undefined>("open", { default: undefined });
const {
  defaultValue,
  defaultOpen = false,
  items,
  placeholder,
  size = "md",
  variant = "outline",
  invalid = false,
  disabled = false,
  required = false,
  name,
} = defineProps<SelectProps>();
defineEmits<SelectEmits>();
defineSlots<SelectSlots>();

const options = computed<SelectItemData[]>(() => (items ?? []).map((item) => typeof item === "string" ? { label: item, value: item } : item));
const toValue = (value: unknown) => value === "" ? "" : `${typeof value}:${String(value)}`;
const submittedValue = computed(() => String((model.value === undefined ? defaultValue : model.value) ?? ""));
</script>

<template>
  <SelectPart
    v-model:value="model"
    v-model:open="open"
    :default-value="defaultValue"
    :default-open="defaultOpen || undefined"
    :items="items ? options : undefined"
    :item-to-value="toValue"
    :placeholder="placeholder"
    :disabled="disabled || undefined"
    :required="required || undefined"
    :name="name ? '' : undefined"
  >
    <slot>
      <SelectTrigger v-bind="$attrs" :size="size" :variant="variant" :invalid="invalid"><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem
          v-for="item in options"
          :key="item.value"
          :value="item.value"
          :label="item.label"
          :description="item.description"
          :disabled="item.disabled"
        />
      </SelectContent>
    </slot>
    <input v-if="name" type="hidden" :name="name" :value="submittedValue" :disabled="disabled">
  </SelectPart>
</template>
