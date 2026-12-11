<script setup lang="ts">
import releases from "#vitehub-releases";
import { CopyButton } from "@vite-hub/ui";
import { buildReleasesQuery, filterRelease, formatReleaseDate, parseReleasesQuery } from "~/utils/releases-filter";
import type { ReleaseBreakingEntry, ReleaseCounts } from "#vitehub-releases";

useSeoMeta({
  title: "Releases",
  ogTitle: "Releases",
  description: "ViteHub release history, breaking changes, and migration actions filtered by Server Primitive.",
});

const route = useRoute();
const router = useRouter();

const availablePrimitives = computed(() => {
  const set = new Set<string>();
  for (const release of releases) {
    for (const primitive of release.primitives) set.add(primitive);
  }
  return [...set].sort();
});

const primitiveItems = computed(() =>
  availablePrimitives.value.map(primitive => ({
    label: primitive,
    value: primitive,
  })),
);

const initial = parseReleasesQuery(route.query, availablePrimitives.value);
const selectedPrimitives = ref<string[]>(initial.primitives);
const breakingOnly = ref<boolean>(initial.breakingOnly);

watch(
  () => route.query,
  (query) => {
    const next = parseReleasesQuery(query, availablePrimitives.value);
    if (next.primitives.join(",") !== selectedPrimitives.value.join(",")) {
      selectedPrimitives.value = next.primitives;
    }
    if (next.breakingOnly !== breakingOnly.value) {
      breakingOnly.value = next.breakingOnly;
    }
  },
);

const hasActiveFilters = computed(() => selectedPrimitives.value.length > 0 || breakingOnly.value);

const filteredReleases = computed(() =>
  releases
    .map(release => filterRelease(release, { primitives: selectedPrimitives.value, breakingOnly: breakingOnly.value }))
    .filter(item => item.totalVisible > 0),
);

watch([selectedPrimitives, breakingOnly], ([primitives, breaking]) => {
  const nextQuery = buildReleasesQuery({ primitives, breakingOnly: breaking });
  const currentQuery = buildReleasesQuery(parseReleasesQuery(route.query, availablePrimitives.value));
  if (nextQuery.for === currentQuery.for && nextQuery.breaking === currentQuery.breaking) return;
  const hash = filteredReleases.value.some(({ release }) => `#${release.version}` === route.hash) ? route.hash : "";
  void router.replace({ query: nextQuery, hash });
});

function clearFilters() {
  selectedPrimitives.value = [];
  breakingOnly.value = false;
}

function removePrimitive(primitive: string) {
  selectedPrimitives.value = selectedPrimitives.value.filter(item => item !== primitive);
}

function actionLabel(action: ReleaseBreakingEntry["action"]): string {
  if (action === "codemod") return "Codemod";
  if (action === "manual") return "Manual";
  return "No action";
}

function actionColor(action: ReleaseBreakingEntry["action"]): "info" | "warning" | "neutral" {
  if (action === "codemod") return "info";
  if (action === "manual") return "warning";
  return "neutral";
}

function breakdownSegments(counts: ReleaseCounts) {
  return [
    { key: "breaking", label: "Breaking", count: counts.breaking, segmentClass: "vh-bar-breaking", textClass: "text-error" },
    { key: "enhancements", label: "Enhancements", count: counts.enhancements, segmentClass: "vh-bar-enhancements", textClass: "text-highlighted" },
    { key: "fixes", label: "Fixes", count: counts.fixes, segmentClass: "vh-bar-fixes", textClass: "text-muted" },
    { key: "performance", label: "Performance", count: counts.performance, segmentClass: "vh-bar-performance", textClass: "text-dimmed" },
    { key: "refactors", label: "Refactors", count: counts.refactors, segmentClass: "vh-bar-refactors", textClass: "text-dimmed" },
  ].filter(segment => segment.count > 0);
}

function releaseTagUrl(version: string): string {
  return `https://github.com/vite-hub/vitehub/releases/tag/${version}`;
}

function pullRequestUrl(pr: number): string {
  return `https://github.com/vite-hub/vitehub/pull/${pr}`;
}

const sectionMeta = [
  { key: "enhancements", label: "Enhancements" },
  { key: "fixes", label: "Fixes" },
  { key: "performance", label: "Performance" },
  { key: "refactors", label: "Refactors" },
] as const;
</script>

<template>
  <main class="mx-auto w-full max-w-4xl px-4 py-10 sm:px-6 sm:py-14 lg:px-8">
    <header class="space-y-2">
      <h1 class="text-balance text-3xl font-semibold tracking-[-0.015em] text-highlighted sm:text-4xl">
        Releases
      </h1>
      <p class="max-w-2xl text-pretty text-sm leading-6 text-muted">
        Version history, breaking changes, and upgrade actions across ViteHub Server Primitives.
      </p>
    </header>

    <section aria-label="Release filters" class="mt-8 space-y-3 border-y border-default py-4">
      <div class="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div class="min-w-0 flex-1">
          <USelectMenu
            v-model="selectedPrimitives"
            :items="primitiveItems"
            multiple
            value-key="value"
            placeholder="Filter by primitive..."
            aria-label="Filter releases by primitive"
            class="w-full"
          />
        </div>
        <div class="flex shrink-0 items-center justify-between gap-4 sm:justify-end">
          <USwitch v-model="breakingOnly" label="Breaking only" />
          <UButton
            v-if="hasActiveFilters"
            variant="ghost"
            label="Clear"
            @click="clearFilters"
          />
        </div>
      </div>

      <div v-if="selectedPrimitives.length" class="flex flex-wrap items-center gap-1.5">
        <UButton
          v-for="primitive in selectedPrimitives"
          :key="primitive"
          variant="outline"
          size="xs"
          trailing-icon="i-lucide-x"
          :label="primitive"
          :aria-label="`Remove ${primitive} filter`"
          @click="removePrimitive(primitive)"
        />
      </div>
    </section>

    <div v-if="filteredReleases.length" class="divide-y divide-default">
      <article
        v-for="(item, releaseIndex) in filteredReleases"
        :id="item.release.version"
        :key="item.release.version"
        class="py-8"
      >
        <div class="flex flex-wrap items-baseline justify-between gap-2">
          <div class="flex flex-wrap items-baseline gap-3">
            <h2 class="font-mono text-xl font-semibold tracking-[-0.015em] text-highlighted">
              <a :href="`#${item.release.version}`" class="hover:underline underline-offset-4">
                {{ item.release.version }}
              </a>
            </h2>
            <time :datetime="item.release.date" class="text-xs text-dimmed tabular-nums">
              {{ formatReleaseDate(item.release.date) }}
            </time>
          </div>
          <ULink
            :to="releaseTagUrl(item.release.version)"
            target="_blank"
            rel="noopener"
            class="inline-flex items-center gap-1 text-xs text-muted hover:text-highlighted"
          >
            <span>GitHub release</span>
            <UIcon name="i-lucide-arrow-up-right" class="size-3.5" />
          </ULink>
        </div>

        <p class="mt-2 text-sm font-medium text-highlighted">
          {{ item.release.title }}
        </p>

        <div class="mt-4 space-y-2" aria-label="Change breakdown">
          <div class="flex h-1.5 w-full gap-0.5 overflow-hidden rounded-full bg-muted">
            <span
              v-for="segment in breakdownSegments(item.counts)"
              :key="segment.key"
              :class="segment.segmentClass"
              :style="{ flexGrow: segment.count }"
              :title="`${segment.count} ${segment.label.toLowerCase()}`"
            />
          </div>
          <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs tabular-nums">
            <span
              v-for="segment in breakdownSegments(item.counts)"
              :key="segment.key"
              class="inline-flex items-center gap-1.5"
              :class="segment.textClass"
            >
              <span class="vh-bar-swatch" :class="segment.segmentClass" aria-hidden="true" />
              <span>{{ segment.count }} {{ segment.label.toLowerCase() }}</span>
            </span>
          </div>
        </div>

        <section v-if="item.breaking.length" class="mt-6 space-y-3" :aria-label="`${item.release.version} breaking changes`">
          <div class="flex items-center justify-between gap-2">
            <h3 class="text-sm font-semibold text-highlighted">
              Breaking changes
            </h3>
            <span class="font-mono text-xs text-error tabular-nums">
              {{ item.breaking.length }}
            </span>
          </div>
          <ul class="divide-y divide-default rounded-lg border border-default">
            <li
              v-for="(entry, entryIndex) in item.breaking"
              :key="`${entry.primitive}-${entryIndex}`"
              class="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-start sm:justify-between"
            >
              <div class="min-w-0 space-y-1.5">
                <div class="flex flex-wrap items-center gap-2">
                  <UBadge :label="entry.primitive" />
                  <span class="text-sm text-default">{{ entry.summary }}</span>
                </div>
                <div v-if="entry.codemod" class="flex items-center gap-1.5">
                  <code class="rounded-md bg-muted px-2 py-0.5 font-mono text-xs text-muted">{{ entry.codemod }}</code>
                  <CopyButton :value="entry.codemod" size="xs" aria-label="Copy codemod command" />
                </div>
              </div>
              <UBadge
                :color="actionColor(entry.action)"
                :label="actionLabel(entry.action)"
                class="shrink-0 self-start"
              />
            </li>
          </ul>
        </section>

        <div v-if="!breakingOnly" class="mt-6 space-y-3">
          <template v-for="section in sectionMeta" :key="section.key">
            <details
              v-if="item.sections[section.key].length"
              :open="releaseIndex === 0 || hasActiveFilters"
              class="rounded-lg border border-default"
            >
              <summary class="flex cursor-pointer items-center justify-between gap-2 px-4 py-2.5 text-sm font-medium text-highlighted hover:bg-elevated">
                <span>{{ section.label }}</span>
                <span class="font-mono text-xs text-dimmed tabular-nums">{{ item.sections[section.key].length }}</span>
              </summary>
              <ul class="divide-y divide-default border-t border-default">
                <li
                  v-for="(entry, entryIndex) in item.sections[section.key]"
                  :key="`${section.key}-${entryIndex}`"
                  class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-4 py-2.5 text-sm"
                >
                  <div class="flex min-w-0 flex-wrap items-baseline gap-2">
                    <span v-if="entry.scope" class="font-mono text-xs text-muted">{{ entry.scope }}</span>
                    <span class="text-default">{{ entry.text }}</span>
                  </div>
                  <ULink
                    v-if="entry.pr"
                    :to="pullRequestUrl(entry.pr)"
                    target="_blank"
                    rel="noopener"
                    class="shrink-0 font-mono text-xs text-dimmed hover:text-highlighted tabular-nums"
                  >
                    #{{ entry.pr }}
                  </ULink>
                </li>
              </ul>
            </details>
          </template>
        </div>
      </article>
    </div>

    <div v-else class="py-12">
      <UEmpty
        icon="i-lucide-filter-x"
        title="No matching releases"
        description="No release entries match the selected primitive and breaking-change filters."
      >
        <template #actions>
          <UButton variant="outline" label="Clear filters" @click="clearFilters" />
        </template>
      </UEmpty>
    </div>
  </main>
</template>

<style scoped>
.vh-bar-swatch {
  display: inline-block;
  width: 0.625rem;
  height: 0.25rem;
  border-radius: var(--ui-radius);
}

.vh-bar-breaking {
  background: var(--ui-error);
}

.vh-bar-enhancements {
  background: var(--ui-bg-inverted);
}

.vh-bar-fixes {
  background: var(--ui-text-muted);
}

.vh-bar-performance {
  background: var(--ui-text-dimmed);
}

.vh-bar-refactors {
  background: var(--ui-border-accented);
}
</style>
