<script setup lang="ts">
import { tokenize } from "./code";
import { heroHosts, heroJobs, heroPaneText } from "./content";

const jobItems = heroJobs.map((job) => ({ label: job.label, value: job.id }));
const hostItems = heroHosts.map((host) => ({ label: host.name, value: host.name }));
const jobs = heroJobs.map((job) => ({ ...job, lines: job.code.map(tokenize) }));
const providerRows = heroJobs.flatMap((job) => heroHosts.map((host) => ({
  job: job.id,
  host: host.name,
  provider: job.providers[host.name],
  experimental: host.experimental,
})));
const tabsUi = { list: "min-w-max", trigger: "font-mono text-xs" };

const activeJob = ref<string>(heroJobs[0]!.id);
const activeHost = ref<string>(heroHosts[0].name);
const job = computed(() => jobs.find((item) => item.id === activeJob.value) ?? jobs[0]!);
</script>

<template>
  <div class="flex h-full min-w-0 flex-col overflow-hidden rounded-lg border border-default">
    <div class="overflow-x-auto border-b border-default px-2 [scrollbar-width:none]">
      <UTabs v-model="activeJob" :items="jobItems" :content="false" :ui="tabsUi" aria-label="Job" />
    </div>
    <div class="flex min-h-8 items-center border-b border-default bg-muted px-3.5 font-mono text-xs text-muted">
      <MorphText :text="job.path" class="truncate" />
    </div>
    <div class="hero-code grid flex-1 border-b border-default bg-muted">
      <pre
        v-for="item in jobs"
        :key="item.id"
        class="col-start-1 row-start-1 overflow-x-auto py-3 font-mono text-[0.8125rem]/[1.7] [scrollbar-width:thin]"
        :class="{ invisible: item.id !== job.id }"
        :aria-hidden="item.id !== job.id"
      ><code><span
        v-for="(line, index) in item.lines"
        :key="index"
        class="hero-line"
        :class="{ 'is-hot': index === item.hot }"
      ><span v-for="(token, tokenIndex) in line" :key="tokenIndex" :class="`token-${token.kind}`">{{ token.text }}</span>{{ line.length ? "" : " " }}</span></code></pre>
    </div>
    <div class="overflow-x-auto border-b border-default px-2 [scrollbar-width:none]">
      <UTabs v-model="activeHost" :items="hostItems" :content="false" :ui="tabsUi" aria-label="Host" />
    </div>
    <div class="grid" role="status">
      <p
        v-for="row in providerRows"
        :key="`${row.job}-${row.host}`"
        class="col-start-1 row-start-1 flex min-h-10 items-center gap-2.5 px-3.5 py-2 font-mono text-xs"
        :class="{ invisible: row.job !== job.id || row.host !== activeHost }"
        :aria-hidden="row.job !== job.id || row.host !== activeHost"
      >
        <span v-if="row.provider" class="min-w-0 text-highlighted [overflow-wrap:anywhere]">
          <template v-if="row.provider.default"><span class="text-muted">{{ heroPaneText.default }}</span> {{ row.provider.default }}</template>
          <template v-if="row.provider.default && row.provider.configure"> · </template>
          <template v-if="row.provider.configure"><span class="text-muted">{{ heroPaneText.configure }}</span> {{ row.provider.configure }}</template>
        </span>
        <span v-else class="text-dimmed">{{ heroPaneText.unsupported }}</span>
        <span v-if="row.provider && row.experimental" class="ml-auto shrink-0 rounded-md px-1.5 py-0.5 text-[0.6875rem] text-muted ring ring-accented ring-inset">
          {{ heroPaneText.experimental }}
        </span>
      </p>
    </div>
  </div>
</template>

<style scoped>
.hero-code {
  color: var(--ui-text-muted);
}

.hero-line {
  display: block;
  min-height: 1.7em;
  padding-inline: 0.875rem;
  white-space: pre;
}

.hero-line.is-hot {
  background: var(--ui-bg-accented);
  box-shadow: inset 2px 0 0 var(--ui-text-highlighted);
}

.token-keyword,
.token-call {
  color: var(--ui-text-highlighted);
}

.token-keyword {
  font-weight: 500;
}

.token-string {
  color: var(--ui-text-toned);
}
</style>
