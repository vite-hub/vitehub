<script setup lang="ts">
import { createSpring, springs } from "@vite-hub/ui/motion";
import { useResizeObserver } from "@vueuse/core";

const props = defineProps<{ name: string; target: HTMLElement | null; pressing?: boolean }>();
const pointer = useTemplateRef("pointer");
const halo = useTemplateRef("halo");
const cursor = useTemplateRef("cursor");
const positioned = ref(false);
let x = 0;
let y = 0;

function applyPosition() {
  if (pointer.value) pointer.value.style.transform = `translate3d(${x}px, ${y}px, 0)`;
}

function applyPress(value: number) {
  if (halo.value) {
    halo.value.style.opacity = String(value);
    halo.value.style.scale = String(0.6 + value * 0.4);
  }
  if (cursor.value) cursor.value.style.scale = String(1 - value * 0.15);
}

const press = createSpring(0, applyPress, springs.snappy);
const horizontal = createSpring(0, value => {
  x = value;
  applyPosition();
}, springs.glide);
const vertical = createSpring(0, value => {
  y = value;
  applyPosition();
}, springs.glide);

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
onMounted(() => {
  applyPress(props.pressing ? 1 : 0);
  move();
});
useResizeObserver(() => props.target, move);
onBeforeUnmount(() => {
  press.stop();
  horizontal.stop();
  vertical.stop();
});
</script>

<template>
  <div ref="pointer" aria-hidden="true" :class="{ invisible: !positioned }" class="pointer-events-none absolute top-0 left-0 z-10 flex items-center will-change-transform">
    <span ref="halo" class="absolute top-0 left-0 size-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-current bg-current/20 opacity-0" />
    <svg ref="cursor" viewBox="0 0 20 24" class="h-6 w-5 origin-top-left drop-shadow-sm" fill="currentColor" stroke="white" stroke-width="1.5">
      <path d="M2 2L18 15L10 15L5 22Z" stroke-linejoin="round" />
    </svg>
    <span class="block rounded-md bg-current px-2 py-0.5 text-xs font-medium"><span class="text-white">{{ name }}</span></span>
  </div>
</template>
