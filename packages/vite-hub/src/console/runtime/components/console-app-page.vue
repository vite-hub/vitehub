<script setup lang="ts">
import { useViewerTrust } from "../client/plugin-view";
import ConsoleDashboardPanel from "./console-dashboard-panel.vue";
import ConsolePageHeader from "./console-page-header.vue";
import ConsolePluginComponent from "./console-plugin-component.vue";
import ConsoleSearch from "./console-search.vue";
import ConsoleState from "./console-state.vue";
import ConsoleViewerTrust from "./console-viewer-trust.vue";

const props = defineProps<{ entry: string; section: string; sectionsBase: string; title: string }>();
const apiBase = props.sectionsBase.replace(/\/sections$/, "");
const { access, enabled, remember } = useViewerTrust();
</script>

<template>
  <ConsoleSearch :agents-base="`${apiBase}/agents`" :definitions-base="`${apiBase}/definitions`" :kv-base="`${apiBase}/kv`" :search-base="`${apiBase}/search`" :sections-base="sectionsBase" />
  <ConsoleDashboardPanel :id="`console-${section}`">
    <template #header>
      <ConsolePageHeader :title="title" :toggle="false">
        <template #right>
          <ConsoleViewerTrust v-if="access?.key" :key="access.key" :url="access.url" :enabled="enabled" @change="remember" />
        </template>
      </ConsolePageHeader>
    </template>
    <template #body>
      <div class="vitehub-console-page flex flex-1 flex-col">
        <ConsolePluginComponent v-if="enabled" :key="JSON.stringify([access?.key, section, entry])" :entry="entry" :section="section" />
        <ConsoleState v-else-if="access" title="This page runs project code" description="Choose Enable project code to review the project before you open this page." />
        <ConsoleState v-else title="This page needs a trusted project" description="Open the project in your account Console to enable project code." />
      </div>
    </template>
  </ConsoleDashboardPanel>
</template>
