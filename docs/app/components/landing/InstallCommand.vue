<script setup lang="ts">
import { CopyButton } from "@vite-hub/ui";
import { installOptions } from "./content";

const { prompt, packages } = installOptions;
const tabItems = [{ label: prompt.label, value: prompt.value }, ...packages.map(({ label, value }) => ({ label, value }))];

// UTabs emits plain strings, so an unknown value falls back to the prompt.
const active = ref<string>(prompt.value);
const activePackage = computed(() => packages.find((option) => option.value === active.value));
const copyValue = computed(() => activePackage.value?.command ?? prompt.text);
</script>

<template>
  <div class="w-full max-w-[35rem] overflow-hidden rounded-lg border border-default">
    <div class="overflow-x-auto border-b border-default px-2 [scrollbar-width:none]">
      <UTabs v-model="active" :items="tabItems" :content="false" :ui="{ trigger: 'font-mono text-xs' }" aria-label="Install" />
    </div>

    <div class="flex items-start gap-2 bg-muted py-2.5 pr-1.5 pl-3.5 text-[0.8125rem]/5">
      <!-- The prompt and the commands share one grid cell, so the box keeps the prompt's height on every tab. -->
      <div class="grid min-w-0 flex-1 pt-0.5">
        <div class="col-start-1 row-start-1 grid gap-1 text-highlighted text-pretty [overflow-wrap:anywhere]" :class="{ invisible: activePackage }" :aria-hidden="!!activePackage">
          <p>{{ prompt.text }}</p>
          <p class="text-muted">{{ prompt.hint }}</p>
        </div>
        <div class="col-start-1 row-start-1 flex min-w-0 gap-2.5 font-mono" :class="{ invisible: !activePackage }" :aria-hidden="!activePackage">
          <span class="text-dimmed select-none" aria-hidden="true">$</span>
          <code class="min-w-0 flex-1 overflow-x-auto whitespace-nowrap text-highlighted [scrollbar-width:none]">{{ activePackage?.command ?? packages[0].command }}</code>
        </div>
      </div>
      <!-- The key resets the check when the value changes, so it shows only for the text that was copied. -->
      <CopyButton :key="copyValue" :value="copyValue" :aria-label="activePackage ? 'Copy install command' : 'Copy prompt'" />
    </div>
  </div>
</template>
