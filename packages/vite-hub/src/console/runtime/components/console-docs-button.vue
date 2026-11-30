<script setup lang="ts">
import Icon from "./console-icon.vue";

withDefaults(defineProps<{
  href: string;
  label?: string;
  size?: string;
  variant?: "outline" | "ghost";
}>(), { label: "Read the docs", size: "sm", variant: "outline" });
</script>

<template>
  <span class="ui-sdk inline-flex justify-self-start">
    <a :href="href" target="_blank" rel="noopener" data-slot="button" :data-size="size" :data-variant="variant">
      {{ label }}
      <Icon name="i-lucide-arrow-up-right" class="size-4 shrink-0" aria-hidden="true" />
    </a>
  </span>
</template>
