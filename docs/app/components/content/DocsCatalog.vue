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

const rows = computed(() =>
  filterCatalogGroups(groups, selectedHost.value).map(group => ({
    category: group.category,
    tiles: group.sections.map(({ section, support }) => ({
      description: section.description,
      icon: icons.section(section),
      key: section.id,
      support,
      title: section.title,
      to: section.path,
    })),
  })),
);

const sectionCount = computed(() => rows.value.reduce((count, row) => count + row.tiles.length, 0));
const supportedCount = computed(() => rows.value.reduce(
  (count, row) => count + row.tiles.filter(tile => tile.support.supported === true).length,
  0,
));
</script>

<template>
  <div class="not-prose vh-docs-wide mt-8 flex flex-col gap-9">
    <div class="flex flex-wrap items-center justify-between gap-3 border-b border-default pb-2">
      <div class="min-w-0 max-w-full overflow-x-auto">
        <UTabs
          v-model="selectedHost"
          :items="hostTabItems"
          :content="false"
          aria-label="Filter by host"
        />
      </div>
      <div class="flex items-center gap-2 text-xs text-muted" role="status">
        <UBadge v-if="activeHost.experimental" label="Experimental" />
        <span class="tabular-nums">
          {{ selectedHost === "all" ? `${sectionCount} sections` : `${supportedCount} supported on ${activeHost.label}` }}
        </span>
      </div>
    </div>

    <UEmpty
      v-if="rows.length === 0"
      title="No sections match this host"
      description="Switch to All to browse every ViteHub feature."
    />

    <section v-for="row in rows" :key="row.category">
      <h2 class="mb-3 flex items-center gap-3 text-xs font-semibold uppercase tracking-[0.06em] text-muted after:flex-1 after:border-b after:border-default after:content-['']">
        {{ row.category }}
      </h2>
      <UPageGrid>
        <UPageCard
          v-for="tile in row.tiles"
          :key="tile.key"
          :to="tile.to"
          :title="tile.title"
        >
          <template #header>
            <div class="flex min-h-10 items-center justify-between gap-2 text-muted">
              <UIcon :name="tile.icon" class="size-5 shrink-0" />
              <div v-if="tile.support.provider || tile.support.experimental || tile.support.needsConfig" class="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
                <span v-if="tile.support.provider" class="truncate font-mono text-xs text-muted">
                  {{ tile.support.provider }}
                </span>
                <UBadge v-if="tile.support.experimental" label="Experimental" />
                <UBadge v-if="tile.support.needsConfig" label="Needs config" />
              </div>
            </div>
          </template>
          <template v-if="tile.description" #description>
            <span class="line-clamp-2">{{ tile.description }}</span>
          </template>
        </UPageCard>
      </UPageGrid>
    </section>
  </div>
</template>
