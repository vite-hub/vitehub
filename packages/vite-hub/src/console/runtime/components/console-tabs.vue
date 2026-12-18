<script setup lang="ts" generic="T extends ConsoleTabsItem">
import { Tabs, TabsIndicator, TabsList, TabsTab } from "@ui-sdk/vue/tabs";
import { computed, useAttrs } from "vue";

import ConsoleBadge from "./console-badge.vue";
import Icon from "./console-icon.vue";

/**
 * Tabs without panels, on ui-sdk `Tabs`: a row of `items` that binds the selected item `value`, a string or
 * a number, with `v-model`.
 * Each item shows its `icon`, its `label`, and its `badge`; the `leading`, `default`, and `trailing` slots replace them.
 * `aria-label` names the tab list, and other attributes go to the root. `listClass` and `triggerClass` replace the
 * classes of the list and of each tab. The look is the one the Console theme gave Nuxt UI's `UTabs`.
 */
export interface ConsoleTabsItem {
  value: string | number;
  label?: string;
  icon?: string;
  disabled?: boolean;
  badge?: string | number | { label: string; class?: string };
}

defineOptions({ inheritAttrs: false });

const props = withDefaults(defineProps<{ items: T[]; segmented?: boolean; size?: "sm" | "xs"; listClass?: string; triggerClass?: string }>(), { size: "sm" });
const model = defineModel<T["value"]>();
defineSlots<{ leading?(props: { item: T }): unknown; default?(props: { item: T }): unknown; trailing?(props: { item: T }): unknown }>();
const attrs = useAttrs();

const rootAttrs = computed(() => {
  const { "aria-label": _label, ...rest } = attrs;
  return rest;
});

const list = computed(() => props.listClass ?? (props.segmented
  ? "relative flex gap-0.5 rounded-lg bg-elevated p-0.5"
  : "relative flex w-full gap-1 border-b border-default p-1 -mb-px"));
const trigger = computed(() => props.triggerClass ?? (props.size === "xs"
  ? "group relative inline-flex min-w-0 items-center justify-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-75 not-data-selected:text-muted hover:not-data-selected:not-disabled:text-highlighted data-selected:text-highlighted"
  : "group relative inline-flex h-8 min-w-0 items-center justify-center gap-1.5 rounded-md px-2.5 py-0 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-75 not-data-selected:text-muted hover:not-data-selected:not-disabled:text-highlighted data-selected:text-highlighted"));

function badgeProps(badge: NonNullable<ConsoleTabsItem["badge"]>) {
  return typeof badge === "object" ? badge : { label: badge };
}

function select(value: string | null) {
  const item = props.items.find(item => String(item.value) === value);
  if (item) model.value = item.value;
}
</script>

<template>
  <Tabs :value="model === undefined ? null : String(model)" orientation="horizontal" class="flex flex-col items-center gap-2" v-bind="rootAttrs" @update:value="select">
    <TabsList data-slot="list" :class="list" :aria-label="attrs['aria-label'] as string | undefined">
      <TabsIndicator
        v-if="!segmented"
        data-slot="indicator"
        class="absolute -bottom-px left-0 h-px w-(--active-tab-width) translate-x-(--active-tab-left) rounded-full bg-inverted not-data-visible:hidden"
      />
      <TabsTab v-for="item in items" :key="item.value" :value="String(item.value)" :disabled="item.disabled" data-slot="trigger" :class="[trigger, { 'data-selected:bg-default data-selected:shadow-xs': segmented }]">
        <slot name="leading" :item="item">
          <Icon v-if="item.icon" :name="item.icon" data-slot="leadingIcon" class="size-4 shrink-0" />
        </slot>
        <span v-if="item.label || $slots.default" data-slot="label" class="truncate">
          <slot :item="item">{{ item.label }}</slot>
        </span>
        <slot name="trailing" :item="item">
          <ConsoleBadge
            v-if="item.badge !== undefined && item.badge !== ''"
            data-slot="trailingBadge"
            color="neutral"
            variant="outline"
            size="sm"
            class="shrink-0"
            :class="badgeProps(item.badge).class"
            :label="badgeProps(item.badge).label"
          />
        </slot>
      </TabsTab>
    </TabsList>
  </Tabs>
</template>
