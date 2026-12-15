<script setup lang="ts">
import { docsCatalog } from "@vite-hub/docs/navigation";
import { catalogHostOption, catalogHosts, filterCatalogGroups } from "~/utils/docs-catalog";
import type { CatalogHost } from "~/utils/docs-catalog";

const icons = useDocsIcons();
const groups = docsCatalog(useDocsManifest(), useDocsConfig().categories);
const selectedHost = ref<CatalogHost>("all");

const hostTabItems = catalogHosts.map(host => ({
  icon: "icon" in host ? host.icon : undefined,
  label: host.label,
  value: host.id,
}));

const activeHost = computed(() => catalogHostOption(selectedHost.value));

const rows = computed(() => filterCatalogGroups(groups, selectedHost.value));
const sections = computed(() => rows.value.flatMap(row => row.sections));
const supportedCount = computed(() => sections.value.filter(tile => tile.support.supported === true).length);
</script>

<template>
  <div class="not-prose vh-docs-wide @container flex flex-col gap-6">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="min-w-0 max-w-full overflow-x-auto">
        <UTabs
          v-model="selectedHost"
          :items="hostTabItems"
          :content="false"
          class="w-max min-w-full"
          aria-label="Filter by host"
        />
      </div>
      <div class="flex items-center gap-2 text-xs text-muted" role="status">
        <UBadge v-if="activeHost.experimental" label="Experimental" />
        <span class="tabular-nums">
          {{ selectedHost === "all" ? `${sections.length} sections` : `${supportedCount} supported on ${activeHost.label}` }}
        </span>
      </div>
    </div>

    <UEmpty
      v-if="rows.length === 0"
      title="No sections match this host"
      description="Switch to All to browse every ViteHub feature."
    />

    <section v-for="row in rows" :key="row.category">
      <h3 class="mb-1 text-base font-semibold text-highlighted">{{ row.category }}</h3>
      <ul class="divide-y divide-default">
        <li v-for="tile in row.sections" :key="tile.section.id">
          <ULink
            :to="tile.section.path"
            :aria-label="tile.section.title"
            :aria-describedby="`feature-${tile.section.id}-details`"
            class="-mx-2 grid min-h-11 grid-cols-1 items-baseline gap-x-4 gap-y-1 rounded-md px-2 py-3 text-sm hover:bg-elevated @2xl:grid-cols-[12rem_minmax(0,1fr)]"
          >
            <span class="flex items-center gap-2 font-medium text-highlighted">
              <UIcon :name="icons.section(tile.section)" class="size-4 shrink-0 text-muted" aria-hidden="true" />
              {{ tile.section.title }}
            </span>
            <span :id="`feature-${tile.section.id}-details`" class="grid min-w-0 gap-1.5 text-muted">
              <span v-if="tile.section.description" class="max-w-prose">{{ tile.section.description }}</span>
              <span v-if="tile.support.provider || tile.support.experimental || tile.support.needsConfig" class="flex flex-wrap items-center gap-1.5">
                <span v-if="tile.support.provider" class="font-mono text-xs wrap-anywhere">{{ tile.support.provider }}</span>
                <UBadge v-if="tile.support.experimental" label="Experimental" />
                <UBadge v-if="tile.support.needsConfig" label="Needs config" />
              </span>
            </span>
          </ULink>
        </li>
      </ul>
    </section>
  </div>
</template>
