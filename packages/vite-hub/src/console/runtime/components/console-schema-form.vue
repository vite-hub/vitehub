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
  optionalArguments?: boolean;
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

const folded = computed(() => {
  if (props.unfolded) return [];
  if (props.optionalArguments) return fields.value.filter(field => !field.required);
  return fields.value.filter(field => !field.required && field.kind !== "boolean" && !touched.value.has(field.name) && empty(consoleOwn(model.value, field.name))
    && !Object.keys(formErrors.value).some(key => key === field.name || key.startsWith(`${field.name}.`)));
});
const groups = computed(() => {
  const visible = showAll.value && !props.optionalArguments ? fields.value : fields.value.filter(field => !folded.value.includes(field));
  const groups = props.optionalArguments && folded.value.length ? [visible, folded.value] : [visible];
  return groups.map(fields => ({ fields, paired: consolePairedFields(fields) }));
});

function update(name: string, value: unknown): void {
  if (!touched.value.has(name)) touched.value = new Set(touched.value).add(name);
  const next = { ...model.value, [name]: value };
  if (value === undefined) delete next[name];
  model.value = next;
}
</script>

<template>
  <div data-export-omit class="@container grid grid-cols-1 gap-px" role="group" aria-label="Properties">
    <slot />
    <template v-for="({ fields: group, paired }, index) in groups" :key="index">
      <div v-if="index" class="flex items-center gap-2">
        <Button data-variant="ghost" data-size="sm" :aria-expanded="showAll" @click="showAll = !showAll">
          <Icon :name="showAll ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'" data-slot="leadingIcon" />
          <span data-slot="label">Optional arguments ({{ group.length }})</span>
        </Button>
        <span class="h-px flex-1 bg-(--border)" />
      </div>
      <div v-if="group.length && (!index || showAll)" class="grid grid-cols-1 gap-px @2xl:grid-cols-2 @2xl:gap-x-4">
        <ConsoleSchemaField
          v-for="field in group"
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
    </template>
    <Button
      v-if="!optionalArguments && folded.length"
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
