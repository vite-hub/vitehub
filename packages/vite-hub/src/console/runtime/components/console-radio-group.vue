<script setup lang="ts">
import { Radio, RadioGroup, RadioIndicator } from "@ui-sdk/vue/radio";
import { computed, useId } from "vue";

/**
 * A ui-sdk `RadioGroup` with the props of Nuxt UI's `URadioGroup` that the Console used. An item is
 * `{ label, value, description }`. The `card` variant draws each item as a bordered card that is its own label.
 * `fieldsetClass` and `itemClass` style the fieldset and each item. The look comes from `client/form.css`.
 */
export interface ConsoleRadioItem {
  label: string;
  value: string;
  description?: string;
  disabled?: boolean;
}

export interface ConsoleRadioGroupProps {
  items: ConsoleRadioItem[];
  orientation?: "horizontal" | "vertical";
  variant?: "list" | "card";
  disabled?: boolean;
  fieldsetClass?: string;
  itemClass?: string;
}

const props = withDefaults(defineProps<ConsoleRadioGroupProps>(), { orientation: "vertical", variant: "list" });
const model = defineModel<string>();
const base = useId();

const options = computed(() => props.items.map((item, index) => ({ ...item, id: `${base}-${index}` })));
</script>

<template>
  <RadioGroup
    v-model:value="model"
    data-console="radio-group"
    :data-variant="variant"
    :data-orientation="orientation"
    :disabled="disabled || undefined"
  >
    <fieldset data-console="radio-fieldset" :class="fieldsetClass">
      <component
        :is="variant === 'card' ? 'label' : 'div'"
        v-for="item in options"
        :key="item.value"
        data-console="radio-item"
        :data-disabled="item.disabled || disabled || undefined"
        :class="itemClass"
      >
        <div data-console="radio-container">
          <Radio :id="item.id" data-console="radio-base" :value="item.value" :disabled="item.disabled || undefined">
            <RadioIndicator data-console="radio-indicator" />
          </Radio>
        </div>
        <div data-console="radio-wrapper">
          <component :is="variant === 'card' ? 'div' : 'label'" :for="variant === 'card' ? undefined : item.id" data-console="radio-label">{{ item.label }}</component>
          <p v-if="item.description" data-console="radio-description">{{ item.description }}</p>
        </div>
      </component>
    </fieldset>
  </RadioGroup>
</template>
