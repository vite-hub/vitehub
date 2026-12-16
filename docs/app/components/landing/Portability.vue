<script setup lang="ts">
import { TabList } from "@vite-hub/ui";
import { highlightedPreClass } from "~/utils/highlight-plain";
import { useLandingCode } from "~/utils/landing-code";
import { heroHosts, heroJobs, heroPaneText } from "./content";

const linesOf = await useLandingCode();
const jobItems = heroJobs.map((job) => ({ label: job.label, value: job.id }));
const hostItems = heroHosts.map((host) => ({ label: host.name, value: host.name }));
const providerRows = heroJobs.flatMap((job) => heroHosts.map((host) => ({
  job: job.id,
  host: host.name,
  provider: job.providers[host.name],
  experimental: host.experimental,
})));

const activeJob = ref<string>(heroJobs[0]!.id);
const activeHost = ref<string>(heroHosts[0].name);
const job = computed(() => heroJobs.find((item) => item.id === activeJob.value) ?? heroJobs[0]!);
</script>

<template>
  <div class="flex h-full min-w-0 flex-col overflow-hidden rounded-lg border border-default">
    <TabList v-model="activeJob" :items="jobItems" class="hero-tabs font-mono" aria-label="Job" />
    <div class="flex min-h-8 items-center border-b border-default bg-muted px-3.5 font-mono text-xs text-muted">
      <MorphText :text="job.path" class="truncate" />
    </div>
    <div class="grid flex-1 border-b border-default bg-muted">
      <pre
        v-for="item in heroJobs"
        :key="item.id"
        class="hero-code"
        :class="[highlightedPreClass, { invisible: item.id !== job.id }]"
        :aria-hidden="item.id !== job.id"
      ><code><span
        v-for="(line, index) in linesOf(item.path, item.code)"
        :key="index"
        class="hero-line"
        :class="{ 'is-hot': index === item.hot }"
        v-html="line || ' '"
      /></code></pre>
    </div>
    <TabList v-model="activeHost" :items="hostItems" class="hero-tabs font-mono" aria-label="Host" />
    <div class="grid" role="status">
      <p
        v-for="row in providerRows"
        :key="`${row.job}-${row.host}`"
        class="hero-provider"
        :class="{ invisible: row.job !== job.id || row.host !== activeHost }"
        :aria-hidden="row.job !== job.id || row.host !== activeHost"
      >
        <span v-if="row.provider" class="hero-provider-text text-highlighted">
          <template v-if="row.provider.default"><span class="text-muted">{{ heroPaneText.default }}</span> {{ row.provider.default }}</template>
          <template v-if="row.provider.default && row.provider.configure"> · </template>
          <template v-if="row.provider.configure"><span class="text-muted">{{ heroPaneText.configure }}</span> {{ row.provider.configure }}</template>
        </span>
        <span v-else class="text-dimmed">{{ heroPaneText.unsupported }}</span>
        <span data-slot="vh-badge" v-if="row.provider && row.experimental" class="ml-auto shrink-0">{{ heroPaneText.experimental }}</span>
      </p>
    </div>
  </div>
</template>

<style scoped>
.hero-tabs {
  overflow-x: auto;
  border-bottom: 1px solid var(--ui-border);
  padding-inline: 0.5rem;
  scrollbar-width: none;
}

.hero-tabs :deep([data-slot="tabs-list"]) {
  width: max-content;
  min-width: 100%;
  align-self: flex-start;
}

.hero-code {
  grid-area: 1 / 1;
  margin: 0;
  overflow-x: auto;
  border: 0;
  background: transparent;
  padding: 0.75rem 0;
  font-family: var(--font-mono);
  font-size: 0.8125rem;
  line-height: 1.7;
  scrollbar-width: thin;
}

.hero-line {
  display: block;
  min-height: 1.7em;
  padding-inline: 0.875rem;
  white-space: pre;
  box-shadow: inset 2px 0 0 transparent;
}

.hero-line.is-hot {
  background-image: linear-gradient(var(--vh-line-mark), var(--vh-line-mark));
  box-shadow: inset 2px 0 0 var(--ui-text-highlighted);
}

.hero-provider {
  display: flex;
  grid-area: 1 / 1;
  min-height: 2.5rem;
  align-items: center;
  gap: 0.625rem;
  padding: 0.5rem 0.875rem;
  font-family: var(--font-mono);
  font-size: 0.75rem;
}

.hero-provider-text {
  min-width: 0;
  overflow-wrap: anywhere;
}
</style>
