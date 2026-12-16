<script setup lang="ts">
defineProps<{ title: string, headline?: string | null, description?: string | null }>()
</script>

<template>
  <header>
    <p v-if="headline" data-slot="headline" class="mb-2 text-[0.8125rem] text-dimmed">{{ headline }}</p>
    <div class="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
      <h1 data-slot="title" class="min-w-0 flex-[1_1_18rem] max-sm:flex-auto text-[1.75rem] font-semibold leading-[1.15] tracking-tight text-balance wrap-anywhere text-highlighted sm:text-[2rem]">{{ title }}</h1>
      <slot />
    </div>
    <p v-if="description" data-slot="description" class="mt-2 max-w-[34rem] text-[1.0625rem] leading-[1.7] text-pretty text-muted">{{ description }}</p>
  </header>
</template>
