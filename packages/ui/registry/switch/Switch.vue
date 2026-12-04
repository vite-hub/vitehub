<script setup lang="ts">
import "../core/vitehub.css";
import "./switch.css";
import { Switch as SwitchPart, SwitchThumb } from "@ui-sdk/vue/switch";
import type { SwitchEmits, SwitchProps, SwitchSlots } from "./types.ts";

defineOptions({ inheritAttrs: false });
const model = defineModel<boolean | undefined>({ default: undefined });
const { defaultValue = false, label, size = "md", disabled = false, required = false, name, value } = defineProps<SwitchProps>();
defineEmits<SwitchEmits>();
defineSlots<SwitchSlots>();
</script>

<template>
  <label v-if="label || $slots.default" data-slot="switch-label" :data-disabled="disabled || undefined">
    <SwitchPart
      v-bind="$attrs"
      v-model:checked="model"
      :data-size="size"
      :default-checked="defaultValue || undefined"
      :disabled="disabled || undefined"
      :required="required || undefined"
      :name="name"
      :value="value"
    >
      <SwitchThumb />
    </SwitchPart>
    <span data-slot="switch-text"><slot>{{ label }}</slot></span>
  </label>
  <SwitchPart
    v-else
    v-bind="$attrs"
    v-model:checked="model"
    :data-size="size"
    :default-checked="defaultValue || undefined"
    :disabled="disabled || undefined"
    :required="required || undefined"
    :name="name"
    :value="value"
  >
    <SwitchThumb />
  </SwitchPart>
</template>
