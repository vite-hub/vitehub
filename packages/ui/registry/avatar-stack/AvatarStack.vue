<script setup lang="ts">
import "../core/vitehub.css";
import "./avatar-stack.css";
import { Avatar } from "unlogo/vue";
import { computed } from "vue";
import { RollNumber } from "../motion/index.ts";
import { initials } from "./initials.ts";
import type { AvatarStackProps } from "./types.ts";

const { people, max = 3, size = "md", variant = "solid" } = defineProps<AvatarStackProps>();

const unique = computed(() => {
  const seen = new Set<string>();
  return people.filter(person => !seen.has(person.id) && seen.add(person.id));
});
const shown = computed(() => {
  const most = max === null ? Number.POSITIVE_INFINITY : Math.max(2, max);
  return unique.value.length > most ? unique.value.slice(0, most - 1) : unique.value;
});
const hidden = computed(() => unique.value.slice(shown.value.length));
const label = computed(() => `${unique.value.length} ${unique.value.length === 1 ? "person" : "people"}: ${unique.value.map(person => person.name).join(", ")}`);
</script>

<template>
  <div data-slot="avatar-stack" :data-size="size" :data-variant="variant" role="group" :aria-label="label">
    <span
      v-for="person in shown"
      :key="person.id"
      data-slot="avatar-stack-item"
      aria-hidden="true"
      :title="person.name"
      :style="person.color ? { '--vh-avatar-color': person.color } : undefined"
    >
      <Avatar
        v-if="person.image || person.user"
        data-slot="avatar-stack-image"
        alt=""
        :name="person.name"
        :src="person.image"
        :user="person.user"
        :size="size === 'lg' ? 40 : size === 'sm' ? 24 : 32"
        style="width: 100%; height: 100%"
      />
      <span v-else data-slot="avatar-stack-fallback">{{ initials(person.name) }}</span>
    </span>
    <span v-if="hidden.length" data-slot="avatar-stack-count" aria-hidden="true" :title="hidden.map(person => person.name).join(', ')">+<RollNumber :value="hidden.length" /></span>
  </div>
</template>
