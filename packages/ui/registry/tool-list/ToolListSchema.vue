<script setup lang="ts">
import { computed } from "vue";
import { readSchema } from "./schema.ts";
import type { ToolListSchemaProps } from "./types.ts";

defineOptions({ name: "ToolListSchema" });
const { label, schema } = defineProps<ToolListSchemaProps>();
const read = computed(() => (schema === undefined ? undefined : readSchema(schema)));
</script>

<template>
  <p v-if="!read" data-slot="tool-list-unavailable">{{ label }} not recorded.</p>
  <section v-else data-slot="tool-list-schema">
    <strong>{{ label }}</strong>
    <table v-if="read.fields.length" data-slot="tool-list-properties">
      <thead><tr><th>Field</th><th>Type</th><th>Description</th></tr></thead>
      <tbody>
        <tr v-for="field in read.fields" :key="field.name">
          <td><code>{{ field.name }}</code><small v-if="field.required">Required</small></td>
          <td>{{ field.type }}</td>
          <td>{{ field.description }}</td>
        </tr>
      </tbody>
    </table>
    <details :open="!read.fields.length"><summary>JSON schema</summary><pre>{{ read.text }}</pre></details>
  </section>
</template>
