<script setup lang="ts">
import { X } from "@lucide/vue";
import { TabsList, TabsTab } from "@ui-sdk/vue/tabs";
import type { Component } from "vue";
import type { WorkbenchSurface } from "./types.ts";

defineOptions({ name: "WorkbenchTabs" });

const { tabs, active, closable, label, tabId, draggable } = defineProps<{
  tabs: WorkbenchSurface<Component>[];
  active: string | null;
  closable: (id: string) => boolean;
  label?: string;
  tabId?: (id: string) => string;
  draggable?: boolean;
}>();
const emit = defineEmits<{ close: [id: string]; drag: [event: PointerEvent, id: string] }>();
</script>

<template>
  <TabsList :aria-label="label">
    <template #render="{ props: part, children }">
      <div v-bind="part" data-slot="workbench-tabs"><component :is="children" /></div>
    </template>
    <div
      v-for="item in tabs"
      :key="item.id"
      data-slot="workbench-tab"
      :data-active="item.id === active ? '' : undefined"
      :data-closable="closable(item.id) ? '' : undefined"
    >
      <TabsTab :value="item.id">
        <template #render="{ props: part, children }">
          <button
            v-bind="{ ...part, ...(tabId && { id: tabId(item.id) }) }"
            data-slot="workbench-tab-button"
            :data-tab="item.id"
            :data-draggable="draggable ? '' : undefined"
            @auxclick="$event.button === 1 && closable(item.id) && emit('close', item.id)"
            @pointerdown="draggable && emit('drag', $event, item.id)"
          >
            <component :is="children" />
          </button>
        </template>
        <component :is="item.icon" data-slot="workbench-tab-icon" aria-hidden="true" />
        <span>{{ item.label }}</span>
      </TabsTab>
      <button v-if="closable(item.id)" type="button" data-slot="workbench-tab-close" :aria-label="`Close ${item.label}`" @click="emit('close', item.id)">
        <X aria-hidden="true" />
      </button>
    </div>
  </TabsList>
</template>
