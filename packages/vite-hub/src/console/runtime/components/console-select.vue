<script setup lang="ts">
import {
  Select,
  SelectContent,
  SelectInput,
  SelectItem,
  SelectItemIndicator,
  SelectList,
  SelectTrigger,
  SelectValue,
} from "@ui-sdk/vue/select";
import { computed, ref, useAttrs, useTemplateRef } from "vue";

import Icon from "./console-icon.vue";

/**
 * A ui-sdk `Select` with the props of Nuxt UI's `USelect` and `USelectMenu` that the Console used. An item is a string,
 * a number, or `{ label, value, description, disabled }`, and `v-model` binds its value. Attributes such as `class`,
 * `id` and `aria-label` go to the trigger. `search` adds a search field to the list (its text is the placeholder when it
 * is a string). With `create`, a search that matches no item offers to create it and emits `create` with the text,
 * as `USelectMenu` with `create-item` did. `multiple` binds an array, and `chips` with it shows each chosen item as a chip
 * in the trigger. The look comes from `client/form.css`.
 */
export interface ConsoleSelectItem {
  label: string;
  value: string | number;
  description?: string;
  disabled?: boolean;
}

export interface ConsoleSelectProps {
  items?: (string | number | ConsoleSelectItem)[];
  placeholder?: string;
  size?: "sm" | "md";
  variant?: "outline" | "ghost";
  invalid?: boolean;
  disabled?: boolean;
  multiple?: boolean;
  chips?: boolean;
  search?: boolean | string;
  create?: boolean;
  contentAlign?: "start" | "center" | "end";
  contentClass?: string;
}

defineOptions({ inheritAttrs: false });

const props = withDefaults(defineProps<ConsoleSelectProps>(), { size: "sm", variant: "outline", contentAlign: "center" });
const model = defineModel<string | number | (string | number)[] | null | undefined>();
const emit = defineEmits<{ create: [query: string] }>();
const attrs = useAttrs();

const createValue = Symbol("create");
const query = ref("");
const trigger = useTemplateRef<{ $el: HTMLElement }>("trigger");
const container = computed(() => trigger.value?.$el.closest('[role="dialog"], [role="alertdialog"], dialog') ?? trigger.value?.$el.ownerDocument.body);

const options = computed<ConsoleSelectItem[]>(() => (props.items ?? []).map(item => typeof item === "object" ? item : { label: String(item), value: item }));
const shown = computed(() => {
  const text = props.search ? query.value.trim().toLowerCase() : "";
  return text ? options.value.filter(item => item.label.toLowerCase().includes(text)) : options.value;
});
const visibleItems = computed<(Omit<ConsoleSelectItem, "value"> & { value: ConsoleSelectItem["value"] | typeof createValue })[]>(() => props.create && query.value.trim() && shown.value.length === 0
  ? [{ value: createValue, label: `Create "${query.value}"` }]
  : shown.value);
const searchPlaceholder = computed(() => typeof props.search === "string" ? props.search : "Search…");
const toValue = (value: unknown) => value === createValue ? "create" : `${typeof value}:${String(value)}`;
const toLabel = (value: unknown) => options.value.find(item => item.value === value)?.label ?? String(value);

function pick(value: unknown) {
  if (value === createValue || (Array.isArray(value) && value.includes(createValue))) {
    emit("create", query.value);
    return;
  }
  model.value = value as typeof model.value;
}
</script>

<template>
  <Select
    :value="model ?? (multiple ? [] : null)"
    :query="query"
    :items="visibleItems"
    :item-to-value="toValue"
    :item-to-label="toLabel"
    :multiple="Boolean(multiple)"
    :filter="false"
    :placeholder="placeholder"
    :disabled="disabled || undefined"
    :container="container"
    @update:value="pick"
    @update:query="query = $event"
  >
    <SelectTrigger
      ref="trigger"
      v-bind="attrs"
      data-console="select-trigger"
      :data-size="size"
      :data-variant="variant"
      :data-invalid="invalid || undefined"
      :data-focus-ring-frame="variant === 'outline' ? (invalid ? 'error' : '') : undefined"
    >
      <SelectValue data-console="select-value" :data-chips="chips || undefined" :placeholder="placeholder">
        <template v-if="chips" #default="{ state }">
          <template v-if="state.placeholder">{{ placeholder }}</template>
          <span v-for="label in state.labels" v-else :key="label" data-console="select-chip">{{ label }}</span>
        </template>
      </SelectValue>
      <span data-console="select-trailing"><Icon name="i-lucide-chevron-down" data-console="select-trailing-icon" /></span>
    </SelectTrigger>
    <SelectContent
      data-console="select-content"
      :data-size="size"
      :data-search="search ? '' : undefined"
      :class="contentClass"
      side="bottom"
      :align="contentAlign"
      :side-offset="8"
      :collision-padding="8"
    >
      <SelectInput v-if="search" data-console="select-search" :placeholder="searchPlaceholder" :aria-label="searchPlaceholder" />
      <SelectList data-console="select-viewport">
        <div v-if="visibleItems.length" data-console="select-group">
          <SelectItem
            v-for="item in visibleItems"
            :key="toValue(item.value)"
            data-console="select-item"
            :value="item.value"
            :label="item.label"
            :disabled="item.disabled || undefined"
          >
            <span v-if="item.value === createValue" data-console="select-item-label">{{ item.label }}</span>
            <span v-else data-console="select-item-wrapper">
              <span data-console="select-item-label">{{ item.label }}</span>
              <span v-if="item.description" data-console="select-item-description">{{ item.description }}</span>
            </span>
            <span v-if="item.value !== createValue" data-console="select-item-trailing">
              <SelectItemIndicator><Icon name="i-lucide-check" data-console="select-item-icon" /></SelectItemIndicator>
            </span>
          </SelectItem>
        </div>
        <div v-else-if="search" data-console="select-empty">No data</div>
      </SelectList>
    </SelectContent>
  </Select>
</template>
