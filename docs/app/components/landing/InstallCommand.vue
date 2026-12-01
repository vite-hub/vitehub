<script setup lang="ts">
import { CopyButton, MorphText } from "@vite-hub/ui";
import { installOptions } from "./content";

const packageManagerItems = installOptions.packages.map((option) => ({ ...option }));

// UTabs emits plain strings, so the lookup below falls back to the first option.
const activePackageManager = ref<string>("pnpm");

const selectedPackageManager = computed(
  () =>
    installOptions.packages.find((option) => option.value === activePackageManager.value) ??
    installOptions.packages[0],
);
const activeCommand = computed(() => selectedPackageManager.value.command);
</script>

<template>
  <div class="flex w-full flex-col overflow-hidden rounded-lg border border-default bg-default">
    <div class="flex flex-wrap items-stretch justify-between border-b border-default">
      <UTabs
        v-model="activePackageManager"
        :items="packageManagerItems"
        :content="false"
        class="max-sm:w-full"
      >
        <template #default="{ item }">
          <span class="sr-only">{{ item.label }}</span>
        </template>
      </UTabs>
    </div>

    <div class="flex min-h-12 w-full items-center gap-2 bg-muted px-4 py-2">
      <span class="font-mono text-xs text-dimmed select-none sm:text-sm" aria-hidden="true">$</span>
      <span class="relative min-w-0 flex-1 overflow-hidden font-mono text-xs text-highlighted sm:text-sm">
        <!-- The command changes letter by letter: a shared start such as "pnpm " stays. -->
        <code class="block overflow-x-auto whitespace-nowrap py-1 [scrollbar-width:none]"><MorphText :text="activeCommand" /></code>
      </span>
      <!-- The key resets the check when the command changes, so it shows only for the command that was copied. -->
      <CopyButton :key="activeCommand" :value="activeCommand" aria-label="Copy install command" />
    </div>
  </div>
</template>
