<script setup lang="ts">
import "../core/vitehub.css";
import "./sidebar.css";
import { computed, onBeforeUnmount, onMounted, provide, ref } from "vue";
import { sidebarKey } from "./context.ts";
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
  if (event.defaultPrevented || event.repeat || event.isComposing || event.key.toLowerCase() !== "b" || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
  const target = event.composedPath()[0];
  if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select, [role="textbox"]'))) return;
  event.preventDefault();
  toggle();
}

let query: MediaQueryList | undefined;
function onQuery() {
  isMobile.value = query?.matches ?? false;
}

onMounted(() => {
  query = window.matchMedia("(max-width: 767px)");
  onQuery();
  query.addEventListener("change", onQuery);
});

onBeforeUnmount(() => {
  query?.removeEventListener("change", onQuery);
});

provide(sidebarKey, { collapsed: isCollapsed, openMobile, isMobile, toggle });
</script>

<template>
  <div data-slot="sidebar-wrapper" :data-collapsed="isCollapsed ? '' : undefined" @keydown="onKeydown">
    <slot :is-mobile="isMobile" :close-mobile="closeMobile" />
  </div>
</template>
