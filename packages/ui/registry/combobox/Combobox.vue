<script setup lang="ts">
import "../core/vitehub.css";
import "./combobox.css";
import { Combobox as ComboboxPart } from "@ui-sdk/vue/combobox";
import { computed, provide } from "vue";
import ComboboxContent from "./ComboboxContent.vue";
import ComboboxCreate from "./ComboboxCreate.vue";
import ComboboxEmpty from "./ComboboxEmpty.vue";
import ComboboxInput from "./ComboboxInput.vue";
import ComboboxItem from "./ComboboxItem.vue";
import ComboboxList from "./ComboboxList.vue";
import { comboboxKey } from "./context.ts";
import type { ComboboxCreateEvent, ComboboxEmits, ComboboxItemData, ComboboxProps, ComboboxSlots, ComboboxValue } from "./types.ts";

defineOptions({ inheritAttrs: false });
const model = defineModel<ComboboxValue | undefined>({ default: undefined });
const open = defineModel<boolean | undefined>("open", { default: undefined });
const {
  defaultValue,
  items,
  multiple = false,
  placeholder,
  defaultOpen = false,
  creatable = false,
  createLabel = "Create",
  emptyLabel = "No results",
  size = "md",
  invalid = false,
  disabled = false,
  required = false,
  name,
} = defineProps<ComboboxProps>();
const emit = defineEmits<ComboboxEmits>();
defineSlots<ComboboxSlots>();

const options = computed<ComboboxItemData[]>(() => (items ?? []).map((item) => typeof item === "string" ? { label: item, value: item } : item));
const labelOf = (value: string) => options.value.find((item) => item.value === value)?.label ?? value;
const create = (event: ComboboxCreateEvent) => emit("create", event);

provide(comboboxKey, { multiple: () => multiple });
</script>

<template>
  <ComboboxPart
    v-model:value="model"
    v-model:open="open"
    :default-value="defaultValue ?? undefined"
    :default-open="defaultOpen || undefined"
    :multiple="multiple"
    :item-to-label="labelOf"
    :disabled="disabled || undefined"
    :required="required || undefined"
    :name="name"
  >
    <slot>
      <ComboboxInput v-bind="$attrs" :placeholder="placeholder" :size="size" :invalid="invalid" />
      <ComboboxContent>
        <ComboboxEmpty v-if="!creatable" :label="emptyLabel" />
        <ComboboxList>
          <ComboboxItem
            v-for="item in options"
            :key="item.value"
            :value="item.value"
            :label="item.label"
            :description="item.description"
            :disabled="item.disabled"
          />
          <ComboboxCreate v-if="creatable" :label="createLabel" @create="create" />
        </ComboboxList>
      </ComboboxContent>
    </slot>
  </ComboboxPart>
</template>
