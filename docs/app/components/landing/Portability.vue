<script setup lang="ts">
import { tokenize } from "./code";
import { heroHosts, heroJobs, heroPaneText } from "./content";

const jobItems = heroJobs.map((job) => ({ label: job.label, value: job.id }));
const hostItems = heroHosts.map((host) => ({ label: host.name, value: host.name }));
const jobs = heroJobs.map((job) => ({ ...job, lines: job.code.map(tokenize) }));

// UTabs emits plain strings, so the lookups fall back to the first job and host.
const activeJob = ref<string>(heroJobs[0]!.id);
const activeHost = ref<string>(heroHosts[0].name);
const job = computed(() => jobs.find((item) => item.id === activeJob.value) ?? jobs[0]!);
const host = computed(() => heroHosts.find((item) => item.name === activeHost.value) ?? heroHosts[0]);
const provider = computed(() => job.value.providers[host.value.name]);
</script>

<template>
  <!-- The pane is as tall as the longest route, and the routes share one grid cell, so a job or host tab moves nothing. -->
  <div class="flex h-full min-w-0 flex-col overflow-hidden rounded-lg border border-default">
    <div class="overflow-x-auto border-b border-default px-2 [scrollbar-width:none]">
      <UTabs v-model="activeJob" :items="jobItems" :content="false" :ui="{ trigger: 'font-mono text-xs' }" aria-label="Job" />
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
      <UTabs v-model="activeHost" :items="hostItems" :content="false" :ui="{ trigger: 'font-mono text-xs' }" aria-label="Host" />
    </div>
    <p class="flex h-10 min-w-0 items-center gap-2.5 px-3.5 font-mono text-xs whitespace-nowrap" aria-live="polite">
      <span class="text-muted">{{ heroPaneText.provider }}</span>
      <MorphText :text="provider ?? heroPaneText.unsupported" class="truncate" :class="provider ? 'text-highlighted' : 'text-dimmed'" />
      <span v-if="provider && host.experimental" class="ml-auto rounded-md px-1.5 py-0.5 text-[0.6875rem] text-muted ring ring-accented ring-inset">
        {{ heroPaneText.experimental }}
      </span>
    </p>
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

/* The line that calls the primitive. Blue marks focus only, so the line uses the selected-item surface. */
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
