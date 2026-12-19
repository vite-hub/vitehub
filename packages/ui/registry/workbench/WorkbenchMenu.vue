<script setup lang="ts">
import { MenuTrigger } from "@ui-sdk/vue/menu";
import { ref } from "vue";
import type { Component } from "vue";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuShortcut } from "../dropdown-menu/index.ts";

defineOptions({ name: "WorkbenchMenu", inheritAttrs: false });

const { label, items } = defineProps<{
  label: string;
  items: { id: string; label: string; icon: Component; shortcut?: string }[];
}>();
const emit = defineEmits<{ select: [id: string] }>();
defineSlots<{ default?: () => unknown }>();

const open = ref(false);

function shortcutKeys(event: KeyboardEvent) {
  const match = items.find(item => item.shortcut?.toLowerCase() === event.key.toLowerCase());
  if (!match) return;
  event.preventDefault();
  open.value = false;
  emit("select", match.id);
}
</script>

<template>
  <DropdownMenu v-model:open="open">
    <MenuTrigger>
      <template #render="{ props: part, children }">
        <button v-bind="{ ...part, ...$attrs }" :aria-label="label" :title="label">
          <component :is="children" />
        </button>
      </template>
      <slot />
    </MenuTrigger>
    <DropdownMenuContent @keydown.capture="shortcutKeys">
      <DropdownMenuItem v-for="item in items" :key="item.id" :value="item.id" @select="emit('select', item.id)">
        <component :is="item.icon" aria-hidden="true" />
        {{ item.label }}
        <DropdownMenuShortcut v-if="item.shortcut">{{ item.shortcut.toUpperCase() }}</DropdownMenuShortcut>
      </DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
</template>
