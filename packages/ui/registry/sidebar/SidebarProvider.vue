<script setup lang="ts">
import "../core/vitehub.css";
import "./sidebar.css";
import { computed, onBeforeUnmount, onMounted, provide, ref } from "vue";
import { sidebarKey } from "./context.ts";
import { isSidebarShortcut, watchSidebarMobile } from "./core.ts";
import type { SidebarProviderEmits, SidebarProviderProps, SidebarProviderSlots } from "./types.ts";

const { defaultCollapsed = false } = defineProps<SidebarProviderProps>();
const collapsed = defineModel<boolean | undefined>("collapsed", { default: undefined });
const openMobile = defineModel<boolean>("openMobile", { default: false });
defineEmits<SidebarProviderEmits>();
defineSlots<SidebarProviderSlots>();

const isCollapsed = computed({
  get: () => collapsed.value ?? defaultCollapsed,
  set: (next: boolean) => {
    collapsed.value = next;
  },
});
const isMobile = ref(false);

function toggle() {
  if (isMobile.value) openMobile.value = !openMobile.value;
  else isCollapsed.value = !isCollapsed.value;
}

function closeMobile() {
  openMobile.value = false;
}

function onKeydown(event: KeyboardEvent) {
  if (!isSidebarShortcut(event)) return;
  event.preventDefault();
  toggle();
}

let stop: (() => void) | undefined;
onMounted(() => {
  stop = watchSidebarMobile((matches) => {
    isMobile.value = matches;
  });
});

onBeforeUnmount(() => stop?.());

provide(sidebarKey, { collapsed: isCollapsed, openMobile, isMobile, toggle });
</script>

<template>
  <div data-slot="sidebar-wrapper" :data-collapsed="isCollapsed ? '' : undefined" @keydown="onKeydown">
    <slot :is-mobile="isMobile" :close-mobile="closeMobile" />
  </div>
</template>
