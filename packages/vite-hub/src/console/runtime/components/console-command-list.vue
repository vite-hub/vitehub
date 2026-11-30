<script setup lang="ts">
import { Command, CommandEmpty, CommandGroup, CommandGroupLabel, CommandInput, CommandItem, CommandItemText, CommandList } from "@ui-sdk/vue/command";
import { onBeforeUnmount, onMounted, ref, useTemplateRef } from "vue";

import Icon from "./console-icon.vue";

/**
 * A ui-sdk `Command` with a search field over groups of items, where many items can be checked. Typing filters the
 * items, arrow keys move the highlight, and Enter or a press toggles the highlighted item. `v-model` holds the ids of the
 * checked items, and a checked item shows `selectedIcon`. The search field takes focus on mount, as Nuxt UI's
 * `UCommandPalette` did. `contentClass` goes on the scroll area, for example `max-h-72`. The classes are the ones that
 * `UCommandPalette` drew at size `sm` with the `vitehubTheme` app config, so the Console looks the same.
 */
export interface ConsoleCommandListItem {
  id: string;
  label: string;
  icon?: string;
  disabled?: boolean;
}

export interface ConsoleCommandListGroup<Item extends ConsoleCommandListItem = ConsoleCommandListItem> {
  id: string;
  label?: string;
  items: Item[];
}

export interface ConsoleCommandListProps {
  groups: ConsoleCommandListGroup[];
  placeholder?: string;
  /** The accessible name of the search field. Without it, the placeholder names it. */
  label?: string;
  selectedIcon?: string;
  contentClass?: string;
  autofocus?: boolean;
}

const props = withDefaults(defineProps<ConsoleCommandListProps>(), { placeholder: "Type a command or search…", label: undefined, selectedIcon: "i-lucide-check", contentClass: undefined, autofocus: true });
const selected = defineModel<string[]>({ default: () => [] });

const query = ref("");
const root = useTemplateRef<HTMLElement>("root");
let focusTimer: ReturnType<typeof setTimeout> | undefined;

function toggle(id: string): void {
  selected.value = selected.value.includes(id) ? selected.value.filter((value) => value !== id) : [...selected.value, id];
}

onMounted(() => {
  if (!props.autofocus) return;
  // After a popover moves focus to its first focusable element, as `UInput`'s `autofocus` did.
  focusTimer = setTimeout(() => root.value?.querySelector("input")?.focus());
});

onBeforeUnmount(() => clearTimeout(focusTimer));
</script>

<template>
  <div ref="root" class="contents">
    <Command v-model:query="query" class="flex min-h-0 min-w-0 flex-col divide-y divide-default" :on-action="toggle">
      <div class="relative inline-flex items-center">
        <span class="absolute inset-y-0 start-0 flex items-center ps-2.5">
          <Icon name="i-lucide-search" class="size-4 shrink-0 text-dimmed opacity-80" />
        </span>
        <CommandInput
          :aria-label="label ?? placeholder"
          :placeholder="placeholder"
          autocomplete="off"
          class="h-11 w-full appearance-none rounded-md border-0 bg-transparent px-2.5 py-1.5 ps-8 text-sm/4 text-highlighted transition-colors placeholder:text-dimmed pointer-coarse:text-base"
        />
      </div>
      <div class="relative flex flex-col overflow-hidden" :class="contentClass">
        <CommandEmpty class="py-4 text-center text-xs text-muted empty:hidden">No matches for “{{ query }}”</CommandEmpty>
        <CommandList aria-multiselectable="true" class="relative flex-1 scroll-py-1 divide-y divide-default overflow-y-auto">
          <CommandGroup v-for="group in groups" :key="group.id" class="isolate p-1">
            <CommandGroupLabel v-if="group.label" class="p-1.5 text-[10px]/3 font-semibold text-highlighted">{{ group.label }}</CommandGroupLabel>
            <CommandItem
              v-for="item in group.items"
              :key="item.id"
              :value="item.id"
              :label="item.label"
              :disabled="item.disabled"
              :aria-checked="selected.includes(item.id) ? 'true' : 'false'"
              class="group relative flex w-full items-start gap-1.5 p-1.5 text-xs text-default outline-none transition-colors select-none before:absolute before:inset-px before:z-[-1] before:rounded-md before:transition-colors data-disabled:cursor-not-allowed data-disabled:opacity-75 data-highlighted:not-data-disabled:text-highlighted data-highlighted:not-data-disabled:before:bg-elevated/50"
            >
              <Icon v-if="item.icon" :name="item.icon" class="size-4 shrink-0 text-dimmed transition-colors group-data-highlighted:not-group-data-disabled:text-default" />
              <span class="flex min-w-0 flex-1 flex-col text-start">
                <CommandItemText class="truncate text-highlighted [&>mark]:bg-primary/15 [&>mark]:text-primary" />
              </span>
              <span class="ms-auto inline-flex items-center gap-1.5">
                <Icon v-if="selected.includes(item.id)" :name="selectedIcon" class="size-4 shrink-0" />
              </span>
            </CommandItem>
          </CommandGroup>
        </CommandList>
      </div>
    </Command>
  </div>
</template>
