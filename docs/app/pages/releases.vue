<script setup lang="ts">
import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxItemIndicator, ComboboxList } from "@ui-sdk/vue/combobox";
import releases from "#vitehub-releases";
import { Button, CopyButton, Empty, Icon } from "@vite-hub/ui";
import { buildReleasesQuery, filterRelease, formatReleaseDate, parseReleasesQuery } from "~/utils/releases-filter";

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

const primitiveFilter = useId();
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
  document.getElementById(primitiveFilter)?.focus();
}

function removePrimitive(primitive: string) {
  selectedPrimitives.value = selectedPrimitives.value.filter(item => item !== primitive);
  document.getElementById(primitiveFilter)?.focus();
}

function formatChangeCount(count: number, breaking: boolean): string {
  return `${count} ${breaking ? "breaking " : ""}${count === 1 ? "change" : "changes"}`;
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
  <div class="mx-auto w-full max-w-4xl px-4 pt-6 pb-10 sm:px-6 sm:pt-10 sm:pb-14 lg:px-8">
    <header class="flex items-center justify-between gap-3">
      <h1 class="text-3xl font-semibold tracking-tight text-highlighted sm:text-4xl">
        Releases
      </h1>
      <Button v-if="hasActiveFilters && filteredReleases.length" variant="ghost" label="Clear filters" @click="clearFilters" />
    </header>

    <section aria-label="Release filters" class="mt-4 space-y-3">
      <div class="flex flex-wrap items-center gap-3">
        <Combobox v-model:value="selectedPrimitives" multiple>
          <ComboboxInput :id="primitiveFilter" class="min-w-48 flex-1" aria-label="Filter releases by primitive" placeholder="All primitives" />
          <ComboboxContent>
            <ComboboxEmpty>No matching primitives</ComboboxEmpty>
            <ComboboxList>
              <ComboboxItem v-for="name in availablePrimitives" :key="name" :value="name">
                {{ name }}
                <ComboboxItemIndicator><Icon name="i-lucide-check" /></ComboboxItemIndicator>
              </ComboboxItem>
            </ComboboxList>
          </ComboboxContent>
        </Combobox>
        <label class="inline-flex items-center gap-2 text-sm"><input v-model="breakingOnly" type="checkbox" role="switch" />Breaking only</label>
      </div>

      <div v-if="selectedPrimitives.length" class="flex flex-wrap items-center gap-1.5">
        <Button
          v-for="primitive in selectedPrimitives"
          :key="primitive"
          variant="outline"
          size="xs"
          :label="primitive"
          :aria-label="`Remove ${primitive} filter`"
          @click="removePrimitive(primitive)"
        >
          <template #trailing><Icon name="i-lucide-x" /></template>
        </Button>
      </div>
    </section>

    <div v-if="filteredReleases.length" class="mt-6 ml-1 sm:mt-8 sm:ml-36">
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
          {{ !hasActiveFilters || item.example ? item.release.title : `${formatChangeCount(item.totalVisible, breakingOnly)} in ${item.release.version}` }}
        </h2>
        <p v-if="!hasActiveFilters" class="max-w-prose text-pretty leading-7 text-muted">{{ item.release.highlights[0] }}</p>

        <div class="flex flex-wrap items-center gap-x-4 text-xs text-muted sm:text-sm">
          <NuxtLink
            v-if="item.breaking.length && !breakingOnly"
            :to="{ query: migrationQuery, hash: `#${item.release.version}` }"
            class="inline-flex min-h-11 items-center gap-1 font-medium text-highlighted underline-offset-4 hover:underline"
          >
            {{ formatChangeCount(item.breaking.length, true) }}
            <Icon name="i-lucide-arrow-right" class="size-3.5 max-[375px]:hidden" />
          </NuxtLink>
          <NuxtLink
            :to="releaseTagUrl(item.release.version)"
            class="inline-flex min-h-11 items-center gap-1 hover:text-highlighted"
          >
            <span>GitHub<span class="max-sm:sr-only"> release</span></span>
            <Icon name="i-lucide-arrow-up-right" class="size-3.5 max-[375px]:hidden" />
          </NuxtLink>
          <NuxtLink
            v-if="item.release.pullRequest"
            :to="pullRequestUrl(item.release.pullRequest)"
            class="inline-flex min-h-11 items-center gap-1 hover:text-highlighted"
          >
            Changelog <Icon name="i-lucide-arrow-up-right" class="size-3.5 max-[375px]:hidden" />
          </NuxtLink>
        </div>

        <ReleaseExample v-if="item.example" :example="item.example" />

        <ul v-if="hasActiveFilters && item.breaking.length" class="mt-2 divide-y divide-default border-y border-default text-sm">
          <li
            v-for="(entry, entryIndex) in item.breaking"
            :key="`${entry.primitive}-${entryIndex}`"
            class="space-y-1.5 py-3 wrap-anywhere"
          >
            <div class="flex items-baseline gap-3 text-xs text-muted">
              <span class="font-mono">{{ entry.primitive }}</span>
              <span v-if="entry.action === 'none'">No action needed</span>
              <NuxtLink v-if="entry.docs" :to="entry.docs" class="underline underline-offset-4">Docs</NuxtLink>
            </div>
            <p class="max-w-prose text-pretty leading-relaxed text-default">{{ entry.summary }}</p>
            <div v-if="entry.codemod" class="flex items-center gap-1.5">
              <code class="rounded-md bg-muted px-2 py-0.5 font-mono text-xs text-muted">{{ entry.codemod }}</code>
              <CopyButton :value="entry.codemod" size="xs" aria-label="Copy codemod command" />
            </div>
          </li>
        </ul>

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
                  <NuxtLink
                    v-if="entry.pr"
                    :to="pullRequestUrl(entry.pr)"
                    target="_blank"
                    rel="noopener"
                    class="shrink-0 font-mono text-xs text-dimmed hover:text-highlighted tabular-nums"
                  >
                    #{{ entry.pr }}
                  </NuxtLink>
                </li>
              </ul>
            </details>
          </template>
        </div>
      </article>
    </div>

    <div v-else class="py-12">
      <Empty
        title="No matching releases"
      >
        <template #actions>
          <Button variant="outline" label="Clear filters" @click="clearFilters" />
        </template>
      </Empty>
    </div>
  </div>
</template>
