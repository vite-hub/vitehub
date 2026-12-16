<script setup lang="ts">
import { Button, Icon } from "@vite-hub/ui";
import { homeHero } from "./content";
</script>

<template>
  <section class="border-b border-default bg-default">
    <!-- Both columns end on one line: the pane stretches to the row, and the actions sit at the foot of the text. -->
    <div class="mx-auto grid max-w-[78rem] gap-10 px-4 pt-8 pb-10 sm:px-8 lg:grid-cols-2 lg:items-stretch lg:gap-16 lg:pt-10 lg:pb-12">
      <div class="flex min-w-0 flex-col gap-5">
        <h1 class="vh-hero-title max-w-[12ch] font-semibold text-highlighted text-balance">
          {{ homeHero.title }}
        </h1>
        <p class="max-w-[36em] text-muted text-pretty">
          {{ homeHero.description }}
        </p>
        <LandingInstallCommand class="mt-1" />
        <div class="flex flex-wrap items-center gap-4 lg:mt-auto">
          <Button variant="solid" :to="homeHero.start.to" :label="homeHero.start.label">
            <template #trailing><Icon name="i-lucide-arrow-right" /></template>
          </Button>
          <Button :to="homeHero.docs.to" :label="homeHero.docs.label" variant="outline" />
          <NuxtLink
            :to="homeHero.nuxthub.to"
            class="text-highlighted underline decoration-(--ui-border-accented) underline-offset-[3px] transition-colors hover:decoration-current"
          >
            {{ homeHero.nuxthub.label }}
          </NuxtLink>
        </div>
      </div>
      <LandingPortability />
    </div>
  </section>
</template>

<style scoped>
.vh-hero-title {
  font-size: clamp(2.25rem, 4vw, 3.25rem);
  letter-spacing: -0.035em;
  line-height: 1.04;
}
</style>
