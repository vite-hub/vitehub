<script setup lang="ts">
import Icon from "./console-icon.vue";
withDefaults(defineProps<{ label?: string }>(), { label: "Opening Console…" });
</script>

<template>
  <div class="vitehub-console-page grid content-start gap-6">
    <p role="status" class="flex items-center gap-2 text-sm text-muted">
      <Icon
        name="i-lucide-loader-circle"
        class="size-4 motion-safe:animate-spin"
        aria-hidden="true"
      />
      {{ label }}
    </p>
    <div class="grid gap-4" aria-hidden="true">
      <div data-slot="skeleton" aria-hidden="true" class="h-8 w-2/3 animate-none rounded-md" />
      <div data-slot="skeleton" aria-hidden="true" class="h-4 w-1/3 animate-none rounded-md" />
      <div class="mt-4 grid gap-3">
        <div
          v-for="index in 6"
          :key="index"
          data-slot="skeleton"
          aria-hidden="true"
          class="h-4 animate-none rounded-md"
          :class="index % 3 === 0 ? 'w-2/3' : 'w-full'"
        />
      </div>
    </div>
  </div>
</template>
