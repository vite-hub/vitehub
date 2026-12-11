<script setup lang="ts">
import { docsCatalog } from "@vite-hub/docs/navigation";
import { catalogHostOption, catalogHosts, filterCatalogGroups } from "~/utils/docs-catalog";
import type { CatalogHost } from "~/utils/docs-catalog";

type CatalogTile = {
  badge: string | null;
  description: string | null;
  icon: string;
  key: string;
  provider: string | null;
  title: string;
  to: string;
};

type CatalogRow = {
  category: string;
  tiles: CatalogTile[];
};

const icons = useDocsIcons();
const groups = docsCatalog(useDocsManifest(), useDocsConfig().categories);
const selectedHost = ref<CatalogHost>("all");

const hostTabItems = catalogHosts.map(host => ({
  icon: "icon" in host ? host.icon : undefined,
  label: host.label,
  value: host.id,
}));

const activeHost = computed(() => catalogHostOption(selectedHost.value));

const rows = computed<CatalogRow[]>(() =>
  filterCatalogGroups(groups, selectedHost.value).map(group => ({
    category: group.category,
    tiles: group.sections.map(({ section, support }) => ({
      badge: support.experimental ? "Experimental" : support.needsConfig ? "Needs config" : null,
      description: section.description,
      icon: icons.section(section),
      key: section.id,
      provider: support.provider,
      title: section.title,
      to: section.path,
    })),
  })),
);

const visibleCount = computed(() => rows.value.reduce((count, row) => count + row.tiles.length, 0));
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
          {{ selectedHost === "all" ? `${visibleCount} sections` : `${visibleCount} supported on ${activeHost.label}` }}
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
            <div class="flex h-10 items-center justify-between gap-2 text-muted">
              <UIcon :name="tile.icon" class="size-5 shrink-0" />
              <div v-if="tile.provider || tile.badge" class="flex min-w-0 items-center gap-1.5">
                <span v-if="tile.provider" class="truncate font-mono text-xs text-muted">
                  {{ tile.provider }}
                </span>
                <UBadge v-if="tile.badge" :label="tile.badge" class="shrink-0" />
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
