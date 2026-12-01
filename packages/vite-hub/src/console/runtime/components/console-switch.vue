<script setup lang="ts">
import { Switch, SwitchThumb } from "@ui-sdk/vue/switch";
import { computed, useAttrs, useId } from "vue";

/**
 * A ui-sdk `Switch` with the props of Nuxt UI's `USwitch` that the Console used. `id` and the `aria-` attributes go to
 * the switch, and the other attributes, such as `class`, go to the wrapper. The motion layer of `@vite-hub/ui/motion`
 * moves the knob. The look comes from `client/form.css`.
 */
export interface ConsoleSwitchProps {
  label?: string;
  size?: "xs" | "sm" | "md";
  disabled?: boolean;
}

defineOptions({ inheritAttrs: false });

withDefaults(defineProps<ConsoleSwitchProps>(), { size: "md" });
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
  <div v-bind="split.root" data-console="switch" :data-size="size" :data-disabled="disabled || undefined">
    <div data-console="switch-container">
      <Switch
        v-bind="split.control"
        :id="id"
        v-model:checked="model"
        data-console="switch-base"
        :disabled="disabled || undefined"
      >
        <SwitchThumb data-console="switch-thumb" />
      </Switch>
    </div>
    <div v-if="label" data-console="switch-wrapper">
      <label :for="id" data-console="switch-label">{{ label }}</label>
    </div>
  </div>
</template>
