<script setup lang="ts">
import { Icon, iconLoaded } from "@iconify/vue";
import { computed } from "vue";

const props = defineProps<{
  name: string;
}>();

const icon = computed(() => props.name.replace(/^i-/, ""));
const ssr = computed(() => iconLoaded(icon.value));
</script>

<template>
  <Icon :icon="icon" :ssr="ssr" />
</template>
