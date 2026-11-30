<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { computed, ref } from "vue";

import { describeConsoleSchemaFields } from "../client/schema-form";
import Icon from "./console-icon.vue";
import ConsoleSchemaField from "./console-schema-field.vue";

/**
 * A form generated from an object JSON Schema, as Notion-style property rows. Content uses it for the fields of a
 * document; any Console section with a JSON Schema can use it. Optional fields without a value fold behind "Show N
 * more", unless they have an issue or `unfolded` is set. Pass server issues in `errors`, keyed by dotted field path. Rows
 * before the fields, such as a document id, go in the default slot.
 */
const props = defineProps<{
  disabled?: boolean;
  errors?: Readonly<Record<string, string[]>>;
  /** Fields the page shows elsewhere, such as the title. */
  exclude?: readonly string[];
  schema: Record<string, unknown>;
  /** Show every field, for forms that are the whole page, such as JSON and YAML documents. */
  unfolded?: boolean;
}>();

const emit = defineEmits<{ submit: [] }>();

const model = defineModel<Record<string, unknown>>({ required: true });
const showAll = ref(false);
// Fields edited in this view stay visible, so clearing one does not fold it away under the cursor.
const touched = ref(new Set<string>());

const fields = computed(() => describeConsoleSchemaFields(props.schema).filter(field => !props.exclude?.includes(field.name)));
const formErrors = computed(() => props.errors ?? {});

function empty(value: unknown): boolean {
  if (value === undefined || value === null || value === "") return true;
  if (Array.isArray(value)) return !value.length;
  return value instanceof Object && Object.values(value).every(empty);
}

/** Fields that fold away: optional, empty, and valid. A field someone just filled stays visible. */
const folded = computed(() => props.unfolded ? [] : fields.value.filter(field => !field.required && field.kind !== "boolean" && !touched.value.has(field.name) && empty(model.value[field.name])
  && !Object.keys(formErrors.value).some(key => key === field.name || key.startsWith(`${field.name}.`))));
const visible = computed(() => (showAll.value ? fields.value : fields.value.filter(field => !folded.value.includes(field))));

function update(name: string, value: unknown): void {
  if (!touched.value.has(name)) touched.value = new Set(touched.value).add(name);
  const next = { ...model.value };
  if (value === undefined) delete next[name];
  else next[name] = value;
  model.value = next;
}
</script>

<template>
  <div class="grid grid-cols-1 gap-px" role="group" aria-label="Properties">
    <slot />
    <ConsoleSchemaField
      v-for="field in visible"
      :key="field.name"
      :disabled="disabled"
      :errors="formErrors"
      :field="field"
      :model-value="model[field.name]"
      @update:model-value="update(field.name, $event)"
      @submit="emit('submit')"
    />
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
