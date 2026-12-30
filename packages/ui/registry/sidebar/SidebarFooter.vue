<script setup lang="ts">
import "../core/vitehub.css";
import "./footer.css";
import type { SidebarFooterProps, SidebarFooterSlots } from "./types.ts";

defineProps<SidebarFooterProps>();
defineSlots<SidebarFooterSlots>();
</script>

<template>
  <div data-slot="sidebar-footer">
    <slot />
    <div v-if="$slots.actions || $slots.trailing" data-slot="sidebar-footer-actions" :data-stacked="stacked ? '' : undefined">
      <slot name="actions" />
      <div v-if="$slots.trailing" data-slot="sidebar-footer-trailing"><slot name="trailing" /></div>
    </div>
  </div>
</template>
