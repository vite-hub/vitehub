<script setup lang="ts">
import { computed, ref } from "vue";
import { useRoute } from "vue-router";

import type { ConsoleContributedSection, ConsoleSectionPage } from "../definitions";
import { isConsoleEmbed } from "../client/embed";
import { useViewerTrust } from "../client/plugin-view";
import { resolveConsoleRouteName } from "../console-route";
import { consoleSectionPageRouteName, consoleSectionRouteName } from "../sections";
import ConsoleDashboardSidebar from "./console-dashboard-sidebar.vue";
import ConsoleDashboardPanel from "./console-dashboard-panel.vue";
import ConsolePageHeader from "./console-page-header.vue";
import ConsolePluginComponent from "./console-plugin-component.vue";
import ConsoleSearch from "./console-search.vue";
import ConsoleState from "./console-state.vue";
import ConsoleViewerTrust from "./console-viewer-trust.vue";

const props = defineProps<{ details: ConsoleContributedSection; entry: string; sectionsBase: string; title: string }>();
const route = useRoute();
const sidebarOpen = ref(false);
const paged = computed(() => !isConsoleEmbed() && (props.details.pages?.length ?? 0) > 1);
const apiBase = props.sectionsBase.replace(/\/sections$/, "");
const { access, enabled, remember } = useViewerTrust();

function pageRoute(page: ConsoleSectionPage) {
  const { id } = props.details;
  return { name: resolveConsoleRouteName(route.name, page.index ? consoleSectionRouteName(id) : consoleSectionPageRouteName(id, page.id)) };
}
</script>

<template>
  <ConsoleDashboardSidebar
    v-if="paged"
    id="console-app-navigation"
    v-model:open="sidebarOpen"
    class="vitehub-console__nav"
    :default-size="13"
    :min-size="11"
    :max-size="24"
    resizable
  >
    <template #header>
      <div class="vitehub-console__panel-title">
        <span class="min-w-0 flex-1 truncate">{{ details.label }}</span>
      </div>
    </template>
    <nav class="vitehub-console__section-nav" :aria-label="details.label">
      <RouterLink v-for="page in details.pages" :key="page.id" :to="pageRoute(page)" class="vitehub-console__section-link" :aria-current="page.id === entry ? 'page' : undefined">
        <span class="truncate">{{ page.label }}</span>
      </RouterLink>
    </nav>
  </ConsoleDashboardSidebar>
  <ConsoleSearch :agents-base="`${apiBase}/agents`" :definitions-base="`${apiBase}/definitions`" :kv-base="`${apiBase}/kv`" :search-base="`${apiBase}/search`" :sections-base="sectionsBase" />
  <ConsoleDashboardPanel :id="`console-${details.id}`">
    <template #header>
      <ConsolePageHeader :title="title" :toggle="paged">
        <template #right>
          <ConsoleViewerTrust v-if="access?.key" :key="access.key" :url="access.url" :enabled="enabled" @change="remember" />
        </template>
      </ConsolePageHeader>
    </template>
    <template #body>
      <div class="vitehub-console-page flex flex-1 flex-col">
        <ConsolePluginComponent v-if="enabled" :key="JSON.stringify([access?.key, details.id, entry])" :entry="entry" :section="details.id" />
        <ConsoleState v-else-if="access" title="This page runs project code" description="Choose Enable project code to review the project before you open this page." />
        <ConsoleState v-else title="This page needs a trusted project" description="Open the project in your account Console to enable project code." />
      </div>
    </template>
  </ConsoleDashboardPanel>
</template>
