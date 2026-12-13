<script setup lang="ts">
import releases from "#vitehub-releases";
import { CopyButton } from "@vite-hub/ui";
import { buildReleasesQuery, filterRelease, formatReleaseDate, parseReleasesQuery } from "~/utils/releases-filter";
import type { ReleaseBreakingEntry } from "#vitehub-releases";

useSeoMeta({
  title: "Releases",
  ogTitle: "Releases",
  description: "See what changed in ViteHub, try a code example and find upgrade steps for your app.",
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
const migrationQuery = computed(() => buildReleasesQuery({ primitives: selectedPrimitives.value, breakingOnly: true }));

const filteredReleases = computed(() =>
  releases
    .map(release => filterRelease(release, { primitives: selectedPrimitives.value, breakingOnly: breakingOnly.value }))
    .filter(item => !hasActiveFilters.value || item.totalVisible > 0),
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
    <header class="flex flex-wrap items-center justify-between gap-3">
      <h1 class="text-3xl font-semibold tracking-tight text-highlighted sm:text-4xl">
        Releases
      </h1>
      <p class="text-sm text-muted">Explore a release or pick the primitives you use.</p>
    </header>

    <section aria-label="Release filters" class="mt-5 space-y-3">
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

    <div v-if="filteredReleases.length" class="mt-10 ml-1 sm:ml-36">
      <article
        v-for="item in filteredReleases"
        :id="item.release.version"
        :key="item.release.version"
        class="relative scroll-mt-20 border-l border-default pb-12 pl-5 last:border-transparent last:pb-0 sm:pl-8"
      >
        <span class="absolute top-1 -left-[4.5px] size-2 rounded-full bg-inverted" />
        <div class="flex items-center gap-3 text-xs text-muted sm:absolute sm:top-0 sm:right-full sm:mr-6 sm:flex-col-reverse sm:items-end sm:gap-1 sm:whitespace-nowrap">
          <a :href="`#${item.release.version}`" class="font-mono font-medium text-highlighted hover:underline underline-offset-4">
            {{ item.release.version }}
          </a>
          <time :datetime="item.release.date" class="tabular-nums">
            {{ formatReleaseDate(item.release.date) }}
          </time>
        </div>

        <NuxtLink
          v-if="item.example"
          :to="{ query: { for: item.example.primitive } }"
          class="inline-block py-1 font-mono text-xs text-muted underline-offset-4 hover:underline sm:pt-0"
        >
          {{ item.example.primitive }}
        </NuxtLink>
        <h2 class="mt-1 mb-2 text-balance text-xl font-semibold tracking-tight text-highlighted sm:text-2xl">
          {{ !hasActiveFilters || item.example ? item.release.title : `${item.totalVisible} ${item.totalVisible === 1 ? 'change' : 'changes'} in ${item.release.version}` }}
        </h2>
        <p v-if="!hasActiveFilters" class="max-w-prose text-pretty leading-7 text-muted">{{ item.release.highlights[0] }}</p>
        <ReleaseExample v-if="item.example" :demo="item.example.demo" :code="item.example.code" :language="item.example.language" :result="item.example.result" />
        <details v-if="!hasActiveFilters && item.release.highlights.length > 1" class="mt-4">
          <summary class="w-fit cursor-pointer py-1 text-sm font-medium text-muted hover:text-highlighted">More in {{ item.release.version }}</summary>
          <ul class="mt-2 list-disc space-y-1.5 pl-5 text-pretty text-sm leading-6 text-default marker:text-dimmed">
            <li v-for="highlight in item.release.highlights.slice(1)" :key="highlight">{{ highlight }}</li>
          </ul>
        </details>
        <p v-if="item.upgrade" class="mt-4 text-pretty text-sm leading-6 text-muted">
          <strong class="mb-1 block font-medium text-highlighted">Before upgrading</strong>
          {{ item.upgrade }}
          <NuxtLink v-if="!breakingOnly" :to="{ query: migrationQuery, hash: `#${item.release.version}` }" class="underline underline-offset-4 hover:text-highlighted">
            Migration details
          </NuxtLink>
        </p>
        <div class="mt-4 flex flex-wrap items-center gap-x-5 text-sm text-muted">
          <ULink
            :to="releaseTagUrl(item.release.version)"
            class="inline-flex min-h-11 items-center gap-1 hover:text-highlighted"
          >
            GitHub release <UIcon name="i-lucide-arrow-up-right" class="size-3.5" />
          </ULink>
          <ULink
            v-if="item.release.pullRequest"
            :to="pullRequestUrl(item.release.pullRequest)"
            class="inline-flex min-h-11 items-center gap-1 hover:text-highlighted"
          >
            Full changelog in #{{ item.release.pullRequest }} <UIcon name="i-lucide-arrow-up-right" class="size-3.5" />
          </ULink>
        </div>

        <section v-if="hasActiveFilters && item.breaking.length" class="mt-6 space-y-3" :aria-label="`${item.release.version} breaking changes`">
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

        <div v-if="hasActiveFilters && !breakingOnly" class="mt-6 space-y-3">
          <template v-for="section in sectionMeta" :key="section.key">
            <details
              v-if="item.sections[section.key].length"
              open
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
