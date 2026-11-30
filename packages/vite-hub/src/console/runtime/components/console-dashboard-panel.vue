<script setup lang="ts">
import { useConsoleDashboard } from "./console-dashboard";

/**
 * A page column of a Console dashboard, beside its sidebars. The `header` slot comes first, then the `body` slot in a
 * column that scrolls, then `footer`. The default slot replaces all three. `bodyClass` replaces the classes of the body.
 */
const props = defineProps<{ id: string; bodyClass?: string }>();

const dashboard = useConsoleDashboard();
</script>

<template>
  <div
    :id="`${dashboard.storageKey}-panel-${props.id}`"
    data-slot="root"
    class="relative flex min-h-svh min-w-0 flex-1 flex-col lg:not-last:border-e lg:not-last:border-default"
  >
    <slot>
      <slot name="header" />
      <div data-slot="body" :class="bodyClass ?? 'flex min-h-0 flex-1 flex-col gap-0 overflow-y-auto p-0 sm:gap-0 sm:p-0'">
        <slot name="body" />
      </div>
      <slot name="footer" />
    </slot>
  </div>
</template>
