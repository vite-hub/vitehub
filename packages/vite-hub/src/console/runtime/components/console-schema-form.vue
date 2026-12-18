<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { computed, ref } from "vue";

import { consoleOwn, consolePairedFields, describeConsoleSchemaFields } from "../client/schema-form";
import Icon from "./console-icon.vue";
import ConsoleSchemaField from "./console-schema-field.vue";

const props = defineProps<{
  disabled?: boolean;
  errors?: Readonly<Record<string, string[]>>;
  exclude?: readonly string[];
  only?: readonly string[];
  schema: Record<string, unknown>;
  unfolded?: boolean;
}>();

const emit = defineEmits<{ submit: [] }>();

const model = defineModel<Record<string, unknown>>({ required: true });
const showAll = ref(false);
const touched = ref(new Set<string>());

const fields = computed(() => describeConsoleSchemaFields(props.schema).filter(field =>
  !props.exclude?.includes(field.name) && (!props.only || props.only.includes(field.name)),
));
const formErrors = computed(() => props.errors ?? {});

function empty(value: unknown): boolean {
  if (value === undefined || value === null || value === "") return true;
  if (Array.isArray(value)) return !value.length;
  return value instanceof Object && Object.values(value).every(empty);
}

const folded = computed(() => props.unfolded ? [] : fields.value.filter(field => !field.required && field.kind !== "boolean" && !touched.value.has(field.name) && empty(consoleOwn(model.value, field.name))
  && !Object.keys(formErrors.value).some(key => key === field.name || key.startsWith(`${field.name}.`))));
const visible = computed(() => (showAll.value ? fields.value : fields.value.filter(field => !folded.value.includes(field))));
const paired = computed(() => consolePairedFields(visible.value));

function update(name: string, value: unknown): void {
  if (!touched.value.has(name)) touched.value = new Set(touched.value).add(name);
  const next = { ...model.value, [name]: value };
  if (value === undefined) delete next[name];
  model.value = next;
}
</script>

<template>
  <div class="@container grid grid-cols-1 gap-px" role="group" aria-label="Properties">
    <slot />
    <div v-if="visible.length" class="grid grid-cols-1 gap-px @2xl:grid-cols-2 @2xl:gap-x-4">
      <ConsoleSchemaField
        v-for="field in visible"
        :key="field.name"
        :class="paired.has(field.name) ? '' : '@2xl:col-span-2'"
        :disabled="disabled"
        :errors="formErrors"
        :field="field"
        :model-value="consoleOwn(model, field.name)"
        @update:model-value="update(field.name, $event)"
        @submit="emit('submit')"
      />
    </div>
    <Button
      v-if="folded.length"
      class="w-fit"
      :aria-expanded="showAll"
      data-variant="ghost"
      data-size="sm"
      @click="showAll = !showAll"
    >
      <Icon :name="showAll ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'" data-slot="leadingIcon" />
      <span data-slot="label">{{ showAll ? `Hide ${folded.length} empty` : `Show ${folded.length} more` }}</span>
    </Button>
  </div>
</template>
