<script setup lang="ts">
import { X } from "@lucide/vue";
import { DrawerBackdrop, DrawerClose, DrawerContent } from "@ui-sdk/vue/drawer";
import type { SheetContentProps, SheetContentSlots } from "./types.ts";

defineOptions({ inheritAttrs: false });
const { closeLabel = "Close" } = defineProps<SheetContentProps>();
defineSlots<SheetContentSlots>();
</script>

<template>
  <DrawerBackdrop>
    <template #render="{ props: part }">
      <div v-bind="part" data-slot="sheet-overlay" />
    </template>
  </DrawerBackdrop>
  <DrawerContent v-bind="$attrs">
    <template #render="{ props: part, children }">
      <div v-bind="part" data-slot="sheet-content"><component :is="children" /></div>
    </template>
    <slot />
    <!-- An empty `close` slot removes the button. -->
    <slot name="close">
      <DrawerClose :aria-label="closeLabel">
        <template #render="{ props: part, children }">
          <button v-bind="part" data-slot="sheet-close"><component :is="children" /></button>
        </template>
        <X aria-hidden="true" />
      </DrawerClose>
    </slot>
  </DrawerContent>
</template>
