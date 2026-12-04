<script setup lang="ts">
import { Field, FieldDescription, FieldError, FieldLabel } from "@ui-sdk/vue/field";
import { computed } from "vue";

/**
 * A ui-sdk `Field` with the props of Nuxt UI's `UFormField` that the Console used. The label names the control, and the
 * description, help and error describe it. A string `error` marks the control invalid (`aria-invalid`) and shows below
 * it, or through the `error` slot. The `error` slot also renders, empty, while there is no error. The look comes from
 * `client/form.css`.
 */
export interface ConsoleFieldProps {
  label?: string;
  description?: string;
  hint?: string;
  help?: string;
  error?: string | false | null;
  required?: boolean;
}

const props = defineProps<ConsoleFieldProps>();
const slots = defineSlots<{ default(): unknown; label?(): unknown; error?(props: { error: string }): unknown }>();

const message = computed(() => typeof props.error === "string" && props.error ? props.error : undefined);
</script>

<template>
  <Field data-console="field" :invalid="Boolean(message)">
    <div>
      <div v-if="label || slots.label" data-console="field-label-wrapper">
        <FieldLabel data-console="field-label" :data-required="required || undefined">
          <slot name="label">{{ label }}</slot>
        </FieldLabel>
        <span v-if="hint" data-console="field-hint">{{ hint }}</span>
      </div>
      <FieldDescription v-if="description" data-console="field-description">{{ description }}</FieldDescription>
    </div>
    <div :data-console="label || slots.label || description ? 'field-container' : undefined">
      <slot />
      <FieldError v-if="message" data-console="field-error">
        <slot name="error" :error="message">{{ message }}</slot>
      </FieldError>
      <div v-else-if="slots.error" data-console="field-error" data-empty>
        <slot name="error" error="" />
      </div>
      <FieldDescription v-else-if="help" data-console="field-help">{{ help }}</FieldDescription>
    </div>
  </Field>
</template>
