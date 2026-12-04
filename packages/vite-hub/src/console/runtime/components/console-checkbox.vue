<script setup lang="ts">
import { Checkbox, CheckboxIndicator } from "@ui-sdk/vue/checkbox";
import { computed, useAttrs, useId } from "vue";

import Icon from "./console-icon.vue";

/**
 * A ui-sdk `Checkbox` with the props of Nuxt UI's `UCheckbox` that the Console used. `id`, `name` and the `aria-`
 * attributes go to the checkbox, and the other attributes, such as `class`, go to the wrapper. The look comes from
 * `client/form.css`.
 */
export interface ConsoleCheckboxProps {
  label?: string;
  description?: string;
  disabled?: boolean;
}

defineOptions({ inheritAttrs: false });

defineProps<ConsoleCheckboxProps>();
const model = defineModel<boolean>({ default: false });
const attrs = useAttrs();
const generated = useId();

const split = computed(() => {
  const root: Record<string, unknown> = {};
  const control: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(attrs)) {
    if (key === "id" || key === "name" || key.startsWith("aria-")) control[key] = value;
    else root[key] = value;
  }
  return { root, control };
});
const id = computed(() => (split.value.control.id as string | undefined) ?? generated);
</script>

<template>
  <div v-bind="split.root" data-console="checkbox" :data-disabled="disabled || undefined">
    <div data-console="checkbox-container">
      <Checkbox
        v-bind="split.control"
        :id="id"
        v-model:checked="model"
        data-console="checkbox-base"
        :disabled="disabled || undefined"
      >
        <CheckboxIndicator data-console="checkbox-indicator">
          <Icon name="i-lucide-check" data-console="checkbox-icon" />
        </CheckboxIndicator>
      </Checkbox>
    </div>
    <div v-if="label || description" data-console="checkbox-wrapper">
      <label v-if="label" :for="id" data-console="checkbox-label">{{ label }}</label>
      <p v-if="description" data-console="checkbox-description">{{ description }}</p>
    </div>
  </div>
</template>
