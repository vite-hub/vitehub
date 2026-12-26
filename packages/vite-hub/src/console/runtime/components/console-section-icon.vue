<script setup lang="ts">
import { computed } from "vue";
import { consolePrimitiveIconBody, resolveConsolePrimitiveIconName } from "../primitive-icons";
import Icon from "./console-icon.vue";

const props = defineProps<{
  icon: string;
  letter?: string;
}>();

const primitiveIcon = computed(() => resolveConsolePrimitiveIconName(props.icon));
const primitiveBody = computed(() => primitiveIcon.value ? consolePrimitiveIconBody(primitiveIcon.value) : undefined);
const logo = computed(() => /^data:image\/svg\+xml,[\w%.!~*'()-]+$/.test(props.icon) ? props.icon : undefined);
const mask = computed(() => logo.value && usesCurrentColor(logo.value) ? `url("${logo.value}")` : undefined);

function usesCurrentColor(url: string) {
  try {
    const svg = decodeURIComponent(url).replace(/<!--[\s\S]*?-->|\/\*[\s\S]*?\*\//g, "");
    return /(?:^|[\s;{"'])(?:fill|stroke|stop-color|flood-color|lighting-color)\s*(?:=\s*["']|:)\s*currentcolor\b/i.test(svg);
  } catch {
    return false;
  }
}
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
  <!-- A logo comes from the project, so it never renders inline. A logo with `currentColor` takes the text color of its row. -->
  <span v-else-if="mask" aria-hidden="true" class="vh-section-logo" :style="{ '--vh-section-logo': mask }" />
  <img v-else-if="logo" :src="logo" alt="" class="vh-section-logo">
  <span v-else-if="letter" aria-hidden="true" class="vh-section-letter">{{ letter }}</span>
  <Icon v-else :name="icon" aria-hidden="true" />
</template>

<style>
img.vh-section-logo {
  object-fit: contain;
}

span.vh-section-logo {
  background: currentColor;
  display: inline-block;
  mask-image: var(--vh-section-logo);
  mask-position: center;
  mask-repeat: no-repeat;
  mask-size: contain;
}

.vh-section-letter {
  align-items: center;
  border: 1px solid var(--ui-border-accented);
  border-radius: 0.25rem;
  display: inline-flex;
  font-size: 0.6875rem;
  font-weight: 600;
  justify-content: center;
  line-height: 1;
}
</style>
