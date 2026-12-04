<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { computed } from "vue";
import ConsoleAppCrumb from "./console-app-crumb.vue";
import Icon from "./console-icon.vue";
import ConsoleSessionCopyLink from "./console-session-copy-link.vue";
import ConsoleSidebarTrigger from "./console-sidebar-trigger.vue";
import ConsoleTooltip from "./console-tooltip.vue";
import ConsoleDashboardNavbar from "./console-dashboard-navbar.vue";

const props = defineProps<{
  cost?: string;
  detailsOpen: boolean;
  externalUrl?: string;
  hasDisplay: boolean;
  hasSelection: boolean;
  loading: boolean;
  refreshable: boolean;
  project: string;
  title: string;
  tokens?: string;
}>();

const externalTarget = computed(() => {
  if (!props.externalUrl) return;
  try {
    const host = new URL(props.externalUrl).hostname.toLowerCase();
    if (host === "github.com" || host.endsWith(".github.com"))
      return { icon: "i-lucide-github", label: "Open on GitHub" };
  } catch {
    // Keep malformed or relative consumer links usable with the generic action.
  }
  return { icon: "i-lucide-external-link", label: "Open related page" };
});

defineEmits<{
  openSessions: [];
  refresh: [];
  toggleDetails: [];
}>();
</script>

<template>
  <ConsoleDashboardNavbar
    class="vitehub-console__session-navbar"
    :title="title"
    :bordered="false"
    title-class="min-w-0 flex-1"
  >
    <template #title>
      <div v-if="hasDisplay" class="flex min-w-0 items-center gap-2 text-sm">
        <ConsoleAppCrumb />
        <!-- A phone shows only the session title. The sessions menu names the Agent, as page headers hide their trail. -->
        <span v-if="project" class="hidden max-w-40 shrink-0 truncate font-normal text-muted sm:inline">{{
          project
        }}</span>
        <span v-if="project" class="hidden text-dimmed sm:inline" aria-hidden="true">/</span>
        <strong class="min-w-0 truncate font-medium text-highlighted">{{ title }}</strong>
      </div>
      <span v-else class="text-sm font-medium">{{ title }}</span>
    </template>
    <template #leading>
      <ConsoleSidebarTrigger />
      <ConsoleTooltip text="Open sessions">
        <Button
          data-part="mobile-session-navigation"
          class="md:hidden"
          aria-label="Open sessions"
          data-variant="ghost"
          data-size="xs"
          data-square
          @click="$emit('openSessions')"
        >
          <Icon name="i-lucide-menu" data-slot="leadingIcon" />
        </Button>
      </ConsoleTooltip>
    </template>
    <template #right>
      <ConsoleSessionCopyLink v-if="hasSelection" />
      <ConsoleTooltip v-if="externalUrl && externalTarget" :text="externalTarget.label">
        <a
          data-slot="button"
          :aria-label="externalTarget.label"
          data-variant="ghost"
          data-size="xs"
          data-square
          :href="externalUrl"
          target="_blank"
          rel="noopener noreferrer"
        >
          <Icon v-if="externalTarget.icon" :name="externalTarget.icon" data-slot="leadingIcon" />
        </a>
      </ConsoleTooltip>
      <slot name="actions" />
      <ConsoleTooltip v-if="refreshable" text="Refresh session">
        <Button
          aria-label="Refresh session"
          data-variant="ghost"
          data-size="xs"
          data-square
          :disabled="loading"
          :aria-busy="loading || undefined"
          @click="$emit('refresh')"
        >
          <Icon v-if="loading" name="i-lucide-loader-circle" data-slot="spinner" />
          <Icon v-else name="i-lucide-refresh-cw" data-slot="leadingIcon" />
        </Button>
      </ConsoleTooltip>
      <!-- The last header button, as in an editor. The header spans the details panel, so the toggle keeps its place. -->
      <ConsoleTooltip :text="hasSelection ? (detailsOpen ? 'Hide session details' : 'Show session details') : 'Select a session to inspect'">
        <Button
          data-part="session-details-toggle"
          aria-label="Session details"
          :aria-pressed="detailsOpen"
          :data-variant="detailsOpen ? 'soft' : 'ghost'"
          data-size="xs"
          data-square
          :disabled="!hasSelection"
          @click="$emit('toggleDetails')"
        >
          <Icon name="i-lucide-panel-right" data-slot="leadingIcon" />
        </Button>
      </ConsoleTooltip>
    </template>
  </ConsoleDashboardNavbar>
</template>

<style>
/*
 * The header icons are 22px, half of what a finger needs. On a touch screen each one takes the full 44px header height
 * and half of the 6px gap to its neighbors, so taps do not miss and never land on the next button.
 * Devices with only fine pointers keep 22px.
 */
@media (any-pointer: coarse) {
  .vitehub-console__session-navbar :is(a, button) {
    position: relative;
  }

  .vitehub-console__session-navbar :is(a, button)::before {
    content: "";
    inset: -0.6875rem -0.1875rem;
    position: absolute;
  }
}
</style>
