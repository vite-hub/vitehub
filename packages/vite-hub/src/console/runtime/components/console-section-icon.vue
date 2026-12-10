<script setup lang="ts">
import { computed } from "vue";
import { consolePrimitiveIconBody, resolveConsolePrimitiveIconName } from "../primitive-icons";
import Icon from "./console-icon.vue";

const props = defineProps<{
  icon: string;
}>();

const primitiveIcon = computed(() => resolveConsolePrimitiveIconName(props.icon));
const primitiveBody = computed(() => primitiveIcon.value ? consolePrimitiveIconBody(primitiveIcon.value) : undefined);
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
