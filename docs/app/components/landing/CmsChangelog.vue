<script setup lang="ts">
import { Nodes, propsOf } from "markshape/vue";
import { Changelog } from "./cms-blocks";

defineProps(propsOf(Changelog));
</script>

<template>
  <div>
    <ol class="ml-1.5 border-l border-default font-sans">
      <li v-for="(release, index) in releases" :key="release.date" class="relative pb-6 pl-6 last:pb-0">
        <span class="absolute top-1.5 -left-[5px] size-2.5 rounded-full border" :class="index === 0 ? 'border-inverted bg-inverted' : 'border-accented bg-default'" />
        <p class="text-xs font-medium tracking-wide text-muted uppercase">{{ release.date }}</p>
        <p class="mt-1 text-base/6"><Nodes :of="release.notes" /></p>
      </li>
    </ol>
    <div class="mt-4 text-sm text-muted"><slot /></div>
  </div>
</template>
