<script setup lang="ts">
const props = defineProps<{
  width?: "page";
}>();
</script>

<template>
  <div class="flex shrink-0 border-b border-default">
    <div
      class="flex w-full flex-wrap gap-x-3"
      :class="props.width ? 'max-w-[78rem] px-4 sm:px-6' : 'px-3 sm:px-4'"
    >
      <!-- The 1px padding keeps the active tab's line inside the scroller, and the negative margin lays it on the border. -->
      <div v-if="$slots.tabs" class="order-last -mb-px w-full min-w-0 self-end overflow-x-auto pb-px sm:order-none sm:w-auto">
        <slot name="tabs" />
      </div>
      <div class="flex min-h-12 min-w-0 flex-1 flex-wrap items-center gap-2 py-2">
        <slot />
      </div>
      <div v-if="$slots['tabs-end']" class="-mb-px shrink-0 self-end pb-px">
        <slot name="tabs-end" />
      </div>
    </div>
  </div>
</template>
