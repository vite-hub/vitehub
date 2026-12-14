<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { computed } from "vue";

import { commentOnSiteUrl } from "../client/comment-on-site";
import { consoleSiteAccessProject } from "../client/site-access";
import Icon from "./console-icon.vue";
import ConsoleMenu from "./console-menu.vue";
import ConsoleTooltip from "./console-tooltip.vue";

const props = withDefaults(defineProps<{ pages?: readonly string[], size?: "xs" | "sm" | "md" }>(), { pages: () => [], size: "sm" });

const home = computed(() => commentOnSiteUrl(undefined, consoleSiteAccessProject()));
const pageItems = computed(() => [...new Set(props.pages)].sort().flatMap((page) => {
  const href = commentOnSiteUrl(page, consoleSiteAccessProject());
  return href ? [{ label: page, icon: "i-lucide-file", onSelect: () => void window.open(href, "_blank", "noopener") }] : [];
}));
</script>

<template>
  <div class="relative inline-flex -space-x-px" data-orientation="horizontal">
    <ConsoleTooltip text="Opens the site in a new tab with Comments on">
      <a data-slot="button" class="not-only:first:rounded-e-none not-only:last:rounded-s-none not-last:not-first:rounded-none focus-visible:z-[1]" aria-label="Comment on site" data-variant="solid" :data-size="size" :href="home" target="_blank" rel="noopener"><Icon name="i-lucide-message-square-plus" data-slot="leadingIcon" /><span data-slot="label" class="hidden sm:inline">Comment on site</span></a>
    </ConsoleTooltip>
    <ConsoleMenu v-if="pageItems.length" :items="pageItems" :content="{ align: 'end' }" :ui="{ content: 'max-h-80 max-w-80', itemLabel: 'font-mono text-xs truncate' }">
      <Button class="border-s border-(--ui-bg)/25 not-only:first:rounded-e-none not-only:last:rounded-s-none not-last:not-first:rounded-none focus-visible:z-[1]" aria-label="Comment on another page" data-variant="solid" :data-size="size" data-square><Icon name="i-lucide-chevron-down" data-slot="leadingIcon" /></Button>
    </ConsoleMenu>
  </div>
</template>
