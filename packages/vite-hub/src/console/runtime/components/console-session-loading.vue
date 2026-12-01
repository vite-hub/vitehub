<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";

import Icon from "./console-icon.vue";
import ConsoleState from "./console-state.vue";
import ConsoleTooltip from "./console-tooltip.vue";

const props = withDefaults(
  defineProps<{
    error?: unknown;
    maximizable?: boolean;
    maximized?: boolean;
    surface?: "thread" | "inspector";
  }>(),
  { error: undefined, maximizable: true, maximized: false, surface: "thread" },
);

const emit = defineEmits<{
  close: [];
  retry: [];
  toggleMaximized: [];
}>();
</script>

<template>
  <div
    :aria-label="props.error ? 'Session load failed' : 'Loading session'"
    class="h-full w-full min-w-0 overflow-hidden"
    :role="props.error ? 'alert' : 'status'"
  >
    <template v-if="surface === 'inspector'">
      <header class="session-inspector__header">
        <div class="session-inspector__tabstrip">
          <div data-slot="skeleton" aria-hidden="true" class="h-6 w-28 rounded-md" />
          <ConsoleTooltip text="Open inspector view">
            <Button
              class="session-inspector__icon-button"
              aria-label="Open inspector view"
              data-variant="ghost"
              data-size="xs"
              data-square
              disabled
            >
              <Icon name="i-lucide-plus" data-slot="leadingIcon" />
            </Button>
          </ConsoleTooltip>
        </div>
        <div class="session-inspector__actions">
          <ConsoleTooltip :text="props.maximized ? 'Restore split view' : 'Maximize details'">
            <Button
              class="session-inspector__icon-button"
              :aria-label="props.maximized ? 'Restore split view' : 'Maximize details'"
              data-variant="ghost"
              data-size="xs"
              data-square
              :disabled="!props.maximizable"
              @click="emit('toggleMaximized')"
            >
              <Icon :name="props.maximized ? 'i-lucide-minimize-2' : 'i-lucide-maximize-2'" data-slot="leadingIcon" />
            </Button>
          </ConsoleTooltip>
          <ConsoleTooltip v-if="props.maximized" text="Close details">
            <Button
              class="session-inspector__icon-button"
              aria-label="Close details"
              data-variant="ghost"
              data-size="xs"
              data-square
              @click="emit('close')"
            >
              <Icon name="i-lucide-panel-right-close" data-slot="leadingIcon" />
            </Button>
          </ConsoleTooltip>
        </div>
      </header>
      <ConsoleState
        v-if="props.error"
        class="h-[calc(100%-3.25rem)] min-h-0"
        title="Could not load session details"
        :error="props.error"
        :retry="() => emit('retry')"
      />
      <div v-else class="grid gap-8 px-5 py-6">
        <section class="grid gap-3">
          <div data-slot="skeleton" aria-hidden="true" class="h-6 w-28 rounded-md" />
          <div data-slot="skeleton" aria-hidden="true" class="h-4 w-3/4 rounded-md" />
          <div data-slot="skeleton" aria-hidden="true" class="h-4 w-32 rounded-md" />
        </section>
        <section class="grid gap-3">
          <div data-slot="skeleton" aria-hidden="true" class="h-3 w-24 rounded-md" />
          <div class="grid grid-cols-3 gap-2">
            <div v-for="index in 3" :key="index" data-slot="skeleton" aria-hidden="true" class="h-20 rounded-lg" />
          </div>
        </section>
        <section class="grid gap-4">
          <div data-slot="skeleton" aria-hidden="true" class="h-3 w-28 rounded-md" />
          <div v-for="index in 5" :key="index" class="grid gap-2">
            <div data-slot="skeleton" aria-hidden="true" class="h-4 rounded-md" :class="index % 2 === 0 ? 'w-2/3' : 'w-1/2'" />
            <div data-slot="skeleton" aria-hidden="true" class="h-1 w-full rounded-full" />
          </div>
        </section>
      </div>
    </template>
    <div v-else class="px-6 py-10 sm:px-10 lg:px-14">
      <div class="mx-auto grid w-full max-w-4xl gap-6">
        <div data-slot="skeleton" aria-hidden="true" class="h-14 rounded-lg" />
        <div class="mx-auto grid w-full max-w-3xl gap-4 rounded-xl bg-elevated/60 p-7">
          <div data-slot="skeleton" aria-hidden="true" class="h-8 w-44 rounded-md" />
          <div data-slot="skeleton" aria-hidden="true" class="mt-2 h-5 w-4/5 rounded-md" />
          <div data-slot="skeleton" aria-hidden="true" class="h-5 w-full rounded-md" />
          <div data-slot="skeleton" aria-hidden="true" class="h-5 w-2/3 rounded-md" />
        </div>
        <div data-slot="skeleton" aria-hidden="true" class="h-12 rounded-lg" />
        <div class="grid gap-4 px-1">
          <div v-for="index in 4" :key="index" class="grid gap-2">
            <div data-slot="skeleton" aria-hidden="true" class="h-4 rounded-md" :class="index % 2 === 0 ? 'w-3/5' : 'w-4/5'" />
            <div data-slot="skeleton" aria-hidden="true" class="h-3 w-1/3 rounded-md" />
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
