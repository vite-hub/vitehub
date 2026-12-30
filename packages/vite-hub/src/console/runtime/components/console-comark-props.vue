<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";

import Icon from "./console-icon.vue";
import ConsoleInput from "./console-input.vue";
import ConsoleSelect from "./console-select.vue";
import ConsoleSwitch from "./console-switch.vue";

defineProps<{
  entries: ReadonlyArray<{ description?: string, label: string, name: string, options?: readonly string[], type: "boolean" | "file" | "image" | "json" | "number" | "string", value: unknown }>;
  label: string;
  picker: boolean;
}>();

const emit = defineEmits<{ choose: [name: string]; update: [name: string, value: unknown] }>();
</script>

<template>
  <div class="grid w-64 gap-3 p-3">
    <p class="text-xs font-medium text-highlighted">{{ label }}</p>
    <label v-for="entry in entries" :key="entry.name" class="grid gap-1 text-xs text-muted">
      <span>{{ entry.label }}<span v-if="entry.name.startsWith(':')" class="text-dimmed"> reference</span></span>
      <ConsoleSwitch v-if="entry.type === 'boolean'" :model-value="entry.value === true" @update:model-value="emit('update', entry.name, $event)" />
      <span v-else-if="entry.type === 'image' || entry.type === 'file'" class="flex gap-1">
        <ConsoleInput class="min-w-0 flex-1" :model-value="String(entry.value ?? '')" @update:model-value="emit('update', entry.name, $event)" />
        <Button
          v-if="picker"
          :aria-label="entry.type === 'image' ? `Choose an image for ${entry.label}` : `Choose a file for ${entry.label}`"
          data-variant="ghost"
          data-size="sm"
          data-square
          @click="emit('choose', entry.name)"
        >
          <Icon :name="entry.type === 'image' ? 'i-lucide-image-plus' : 'i-lucide-paperclip'" data-slot="leadingIcon" />
        </Button>
      </span>
      <ConsoleSelect
        v-else-if="entry.options?.length"
        :aria-label="entry.label"
        :items="entry.options"
        :model-value="String(entry.value ?? '')"
        @update:model-value="emit('update', entry.name, $event)"
      />
      <ConsoleInput
        v-else
        :model-value="entry.type === 'json' ? (entry.value === null || entry.value === undefined ? '' : JSON.stringify(entry.value)) : String(entry.value ?? '')"
        :type="entry.type === 'number' ? 'number' : 'text'"
        :class="entry.type === 'json' ? 'font-mono' : undefined"
        @update:model-value="emit('update', entry.name, $event)"
      />
      <span v-if="entry.description" class="text-dimmed">{{ entry.description }}</span>
    </label>
  </div>
</template>
