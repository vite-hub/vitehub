<script setup lang="ts">
import { createSpring, springs } from "@vite-hub/ui/motion";
import { useResizeObserver } from "@vueuse/core";

const props = defineProps<{ name: string; target: HTMLElement | null }>();
const pointer = useTemplateRef("pointer");
const x = ref(0);
const y = ref(0);
const horizontal = createSpring(0, value => x.value = value, springs.glide);
const vertical = createSpring(0, value => y.value = value, springs.glide);

function move() {
  const parent = pointer.value?.offsetParent;
  if (!parent || !props.target) return;
  const box = parent.getBoundingClientRect();
  const target = props.target.getBoundingClientRect();
  horizontal.to(Math.min(box.width - 64, target.left - box.left + target.width * 0.82));
  vertical.to(target.top - box.top + target.height * 0.48);
}

watch(() => props.target, move, { flush: "post" });
useResizeObserver(() => props.target, move);
onBeforeUnmount(() => {
  horizontal.stop();
  vertical.stop();
});
</script>

<template>
  <div ref="pointer" aria-hidden="true" class="pointer-events-none absolute top-0 left-0 z-10 flex items-center" :style="{ transform: `translate(${x}px, ${y}px)` }">
    <svg viewBox="0 0 20 24" class="h-6 w-5 drop-shadow-sm" fill="currentColor" stroke="white" stroke-width="1.5">
      <path d="M2 2L18 15L10 15L5 22Z" stroke-linejoin="round" />
    </svg>
    <span class="block rounded-md bg-current px-2 py-0.5 text-xs font-medium"><span class="text-white">{{ name }}</span></span>
  </div>
</template>
