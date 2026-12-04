<script setup lang="ts">
const { site } = useDocsConfig()
const logo = site.logo || null
if (logo?.mask) {
  useHead({ link: [{ key: "vh-docs-logo", rel: "preload", as: "image", href: logo.src, crossorigin: "anonymous", fetchpriority: "high" }] })
}
</script>

<template>
  <span v-if="logo?.mask" class="vh-docs-mark is-mask" :style="{ '--vh-docs-logo': `url(${logo.src})` }" aria-hidden="true" />
  <span v-else-if="logo" class="vh-docs-mark" aria-hidden="true">
    <img :src="logo.src" alt="" :class="{ 'is-light': logo.dark }">
    <img v-if="logo.dark" :src="logo.dark" alt="" class="is-dark">
  </span>
</template>

<style scoped>
.vh-docs-mark {
  display: block;
  flex: none;
  width: var(--vh-docs-mark-size, 1.25rem);
  height: var(--vh-docs-mark-size, 1.25rem);
}

.vh-docs-mark.is-mask {
  background-color: var(--ui-text-highlighted);
  mask: var(--vh-docs-logo) center / contain no-repeat;
}

.vh-docs-mark img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
}

/* `:global(.dark) .a` compiles to `.dark` alone, so each rule names the whole selector inside `:global()`. */
.vh-docs-mark .is-dark,
:global(.dark .vh-docs-mark .is-light) {
  display: none;
}

:global(.dark .vh-docs-mark .is-dark) {
  display: block;
}
</style>
