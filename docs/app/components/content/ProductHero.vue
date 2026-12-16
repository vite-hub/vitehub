<script setup lang="ts">
import { Button, CopyButton, Icon } from "@vite-hub/ui";

const props = defineProps<{
  headline?: string;
  tagline?: string;
  install: string;
}>();

const found = useDocsPage();
const title = computed(() => found.value?.page.sourceTitle);
const taglineParts = computed(() =>
  (props.tagline ?? "").split(/(`[^`]+`)/).filter(Boolean).map((part) =>
    part.startsWith("`") && part.endsWith("`") ? { code: true, text: part.slice(1, -1) } : { code: false, text: part }),
);

const section = useDocsSection();
const getStarted = computed(() => section.value?.pages.find(candidate => candidate.navigation && candidate.id === "get-started"));
const serverApi = computed(() => section.value?.pages.find(candidate => candidate.navigation && candidate.id === "server-api"));
</script>

<template>
  <header class="not-prose vh-hero">
    <div class="vh-hero-copy">
      <p class="vh-hero-eyebrow">{{ title }}</p>
      <h1 class="vh-hero-title"><slot name="headline">{{ headline }}</slot></h1>
      <p class="vh-hero-tagline"><slot name="tagline"><template v-for="(part, index) in taglineParts" :key="index"><code v-if="part.code">{{ part.text }}</code><template v-else>{{ part.text }}</template></template></slot></p>

      <div class="vh-hero-install">
        <code class="vh-hero-install-command">{{ install }}</code>
        <CopyButton :value="install" size="xs" :aria-label="`Copy ${install}`" />
      </div>

      <div class="vh-hero-actions">
        <Button variant="solid" v-if="getStarted" :to="getStarted.path" label="Get started">
          <template #trailing><Icon name="i-lucide-arrow-right" /></template>
        </Button>
        <Button v-if="serverApi" :to="serverApi.path" label="Server API" variant="link" />
      </div>
    </div>

    <div class="vh-hero-panel">
      <slot />
    </div>
  </header>
</template>

<style scoped>
.vh-hero {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 1.5rem;
  align-items: start;
}

@media (min-width: 80rem) {
  .vh-hero {
    grid-template-columns: minmax(17rem, 0.7fr) minmax(0, 1.3fr);
    gap: 3rem;
  }
}

.vh-hero-copy {
  min-width: 0;
  container-type: inline-size;
}

.vh-hero-eyebrow {
  margin: 0 0 0.5rem;
  color: var(--ui-text-muted);
  font-size: 0.875rem;
  font-weight: 500;
}

.vh-hero-title {
  margin: 0;
  color: var(--ui-text-highlighted);
  font-size: clamp(1.75rem, 9cqi, 2.75rem);
  font-weight: 600;
  letter-spacing: -0.025em;
  line-height: 1.1;
  text-wrap: balance;
}

.vh-hero-tagline {
  max-width: 42ch;
  margin: 1rem 0 0;
  color: var(--ui-text-muted);
  font-size: 1rem;
  line-height: 1.5rem;
  text-wrap: pretty;
}

.vh-hero-tagline :deep(code) {
  border-radius: 4px;
  background: var(--ui-bg-elevated);
  padding: 0.0625rem 0.3125rem;
  color: var(--ui-text-highlighted);
  font-family: var(--font-mono);
  font-size: 0.875em;
}

.vh-hero-install {
  display: flex;
  width: fit-content;
  max-width: 100%;
  align-items: center;
  gap: 0.5rem;
  margin-top: 1.25rem;
  border: 1px solid var(--ui-border);
  border-radius: calc(var(--ui-radius) * 1.5);
  background: var(--ui-bg-muted);
  padding: 0.25rem 0.25rem 0.25rem 0.875rem;
}

.vh-hero-install-command {
  min-width: 0;
  overflow-wrap: anywhere;
  color: var(--ui-text-highlighted);
  font-family: var(--font-mono);
  font-size: 0.8125rem;
  white-space: pre-wrap;
}

.vh-hero-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem 1rem;
  margin-top: 1rem;
}

.vh-hero-panel {
  min-width: 0;
}
</style>
