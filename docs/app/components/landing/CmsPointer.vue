<script setup lang="ts">
import { createSpring, springs } from "@vite-hub/ui/motion";
import { useResizeObserver } from "@vueuse/core";

const props = defineProps<{ name: string; target: HTMLElement | null; pressing?: boolean }>();
const pointer = useTemplateRef("pointer");
const positioned = ref(false);
const x = ref(0);
const y = ref(0);
const pressure = ref(0);
const press = createSpring(0, value => pressure.value = value, springs.snappy);
const horizontal = createSpring(0, value => x.value = value, springs.glide);
const vertical = createSpring(0, value => y.value = value, springs.glide);

function move() {
  const parent = pointer.value?.offsetParent;
  if (!parent || !props.target) return;
  const box = parent.getBoundingClientRect();
  const target = props.target.getBoundingClientRect();
  const left = Math.min(box.width - 64, target.left - box.left + target.width * 0.82);
  const top = target.top - box.top + target.height * 0.48;
  if (!positioned.value) {
    horizontal.set(left);
    vertical.set(top);
    positioned.value = true;
    return;
  }
  horizontal.to(left);
  vertical.to(top);
}

watch(() => props.pressing, down => press.to(down ? 1 : 0));
onMounted(move);
useResizeObserver(() => props.target, move);
onBeforeUnmount(() => {
  press.stop();
  horizontal.stop();
  vertical.stop();
});
</script>

<template>
  <div ref="pointer" aria-hidden="true" :class="{ invisible: !positioned }" class="pointer-events-none absolute top-0 left-0 z-10 flex items-center" :style="{ transform: `translate(${x}px, ${y}px)` }">
    <span class="absolute top-0 left-0 size-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-current bg-current/20" :style="{ opacity: pressure, scale: 0.6 + pressure * 0.4 }" />
    <svg viewBox="0 0 20 24" class="h-6 w-5 origin-top-left drop-shadow-sm" :style="{ scale: 1 - pressure * 0.15 }" fill="currentColor" stroke="white" stroke-width="1.5">
      <path d="M2 2L18 15L10 15L5 22Z" stroke-linejoin="round" />
    </svg>
    <span class="block rounded-md bg-current px-2 py-0.5 text-xs font-medium"><span class="text-white">{{ name }}</span></span>
  </div>
</template>
