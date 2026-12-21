<script setup lang="ts">
import { CopyButton, TabList } from "@vite-hub/ui";
import { packageManagers, templateCommand, templatePrompt, type Example, type PackageManager } from "~/data/examples";

const { template } = defineProps<{
  template: Extract<Example, { kind: "template"; status: "published" }>;
}>();

const packageManager = useState<PackageManager>("template-package-manager", () => "pnpm");
const items = packageManagers.map(value => ({ label: value, value }));
const command = computed(() => templateCommand(template.slug, packageManager.value));
</script>

<template>
  <div>
    <div class="overflow-hidden rounded-md border border-default">
      <div class="border-b border-default px-2">
        <TabList v-model="packageManager" :items="items" :aria-label="`Package manager for ${template.name}`" />
      </div>
      <div class="flex gap-2.5 bg-muted px-3.5 py-2.5 font-mono text-[0.8125rem]/5">
        <span class="text-dimmed select-none" aria-hidden="true">$</span>
        <code class="min-w-0 flex-1 overflow-x-auto whitespace-nowrap text-highlighted">{{ command }}</code>
      </div>
    </div>
    <div class="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
      <CopyButton
        :key="command"
        class="pointer-coarse:min-h-11"
        :value="command"
        label="Use template"
        copied-label="Command copied"
        :aria-label="`Use template: copy the ${template.name} command`"
        variant="outline"
      />
      <CopyButton
        class="pointer-coarse:min-h-11"
        :value="templatePrompt(template)"
        label="Copy for your agent"
        copied-label="Prompt copied"
        :aria-label="`Copy for your agent: copy the ${template.name} prompt`"
        variant="outline"
      />
      <slot />
    </div>
  </div>
</template>
