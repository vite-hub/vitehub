<script setup lang="ts">
defineProps<{
  scene: { background: string; foreground: string; alt: string };
  hero?: boolean;
  lazy?: boolean;
}>();
</script>

<template>
  <div class="scene overflow-hidden" data-motion="none">
    <img :src="`/images/cms/${scene.background}.webp`" :alt="hero ? '' : scene.alt" :loading="lazy ? 'lazy' : 'eager'" :decoding="lazy ? 'async' : 'auto'" :fetchpriority="hero ? 'high' : 'auto'" />
    <img :src="`/images/cms/${scene.foreground}.webp`" alt="" :class="scene.foreground" :loading="lazy ? 'lazy' : 'eager'" :decoding="lazy ? 'async' : 'auto'" :fetchpriority="hero ? 'high' : 'auto'" />
  </div>
</template>

<style scoped>
.scene {
  display: grid;
  isolation: isolate;
  view-timeline-name: --scene;
}

.scene img {
  grid-area: 1 / 1;
  width: 100%;
  height: 100%;
  min-height: 0;
  min-width: 0;
  object-fit: cover;
}

.scene img:last-child {
  z-index: 1;
}

@supports (animation-timeline: view()) {
  @media (prefers-reduced-motion: no-preference) {
    .scene:has(.cliffs) img:first-child, .flock, .boat {
      animation: drift linear both;
      animation-timeline: --scene;
    }

    .scene:has(.cliffs) img:first-child {
      --travel: 12%;
      animation-range: exit;
    }

    .scene .boat {
      --travel: -4%;
    }

    .scene .flock {
      --travel: 9%;
    }
  }
}

@keyframes drift {
  from { transform: translateY(0); }
  to { transform: translateY(var(--travel)); }
}
</style>
