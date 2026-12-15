<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { useLocalStorage } from "@vueuse/core";
import { computed, ref } from "vue";

import Icon from "./console-icon.vue";

const props = defineProps<{ userId: string; team: string; app?: string; manage: boolean }>();
const seen = useLocalStorage(`vitehub-console:welcome:${props.userId}`, false);
const step = ref(0);
const steps = computed(() => [
  { icon: "i-lucide-users", label: props.team, title: `Welcome to ${props.team}`, text: "ViteHub Console brings your team’s apps together. Use the menu at the top left to switch teams or open an app." },
  { icon: "i-lucide-layout-grid", label: props.app ?? "Apps", title: "Find your apps", text: props.app ? `Open ${props.app} from the list below. You only see apps your team has shared with you.` : props.manage ? "Link a website to collect comments or connect an app to manage its services." : "When your team shares an app with you, it appears in this list." },
  { icon: "i-lucide-message-square", label: "Tools", title: "What’s inside an app?", text: "Each app has its own tools, called primitives. For example, Comments lets you leave feedback on a page. The sidebar shows the tools you can use." },
]);
const current = computed(() => steps.value[step.value]!);
</script>

<template>
  <section v-if="!seen" aria-label="Console tour" class="grid min-w-0 max-w-2xl grid-cols-1 gap-4 rounded-lg border border-default p-5">
    <ol class="flex min-w-0 items-center gap-2 text-sm text-muted" aria-hidden="true">
      <li v-for="(item, index) in steps" :key="item.icon" class="flex min-w-0 items-center gap-1.5" :class="{ 'font-semibold text-highlighted': index === step }">
        <Icon v-if="index" name="i-lucide-chevron-right" class="size-3.5 shrink-0 text-dimmed" />
        <Icon :name="item.icon" class="size-4 shrink-0" />
        <span class="truncate">{{ item.label }}</span>
      </li>
    </ol>
    <div aria-live="polite" class="grid gap-1.5">
      <h2 class="text-lg font-semibold wrap-anywhere text-highlighted">{{ current.title }}</h2>
      <p class="text-sm text-pretty wrap-anywhere text-muted">{{ current.text }}</p>
    </div>
    <div class="flex items-center gap-2">
      <span class="mr-auto text-xs text-muted">{{ step + 1 }} of {{ steps.length }}</span>
      <Button data-variant="ghost" data-size="sm" @click="step ? step-- : seen = true">{{ step ? "Back" : "Skip" }}</Button>
      <Button data-variant="solid" data-size="sm" @click="step < steps.length - 1 ? step++ : seen = true">{{ step < steps.length - 1 ? "Next" : "Done" }}</Button>
    </div>
  </section>
  <Teleport v-else defer to="#vitehub-account-actions">
    <Button data-variant="ghost" data-size="sm" @click="step = 0; seen = false">Take a tour</Button>
  </Teleport>
</template>
