<script setup lang="ts">
import { icons, type ViteHubIconName } from "@vite-hub/icons";
import { computed } from "vue";
import Icon from "./console-icon.vue";

const props = defineProps<{
  icon: string;
}>();

function isViteHubIconName(value: string): value is ViteHubIconName {
  return Object.hasOwn(icons.icons, value);
}

const primitiveIcon = computed(() => {
  const name = props.icon.replace(/^(?:i-vitehub-|vitehub:)/, "");
  return isViteHubIconName(name) ? name : undefined;
});

const primitiveBody = computed(() => primitiveIcon.value ? icons.icons[primitiveIcon.value].body : undefined);
</script>

<template>
  <!-- An `i-vitehub-*` icon renders inline, so it can move on hover in the rail. A contributed section can name any Iconify icon. -->
  <svg
    v-if="primitiveIcon"
    aria-hidden="true"
    class="vh-primitive-icon"
    :data-icon="primitiveIcon"
    viewBox="0 0 24 24"
    xmlns="http://www.w3.org/2000/svg"
    :innerHTML="primitiveBody"
  />
  <Icon v-else :name="icon" aria-hidden="true" />
</template>
