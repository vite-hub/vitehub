<template>
  <nav class="not-prose vh-learning-paths" aria-label="Documentation paths">
    <slot />
  </nav>
</template>

<style scoped>
.vh-learning-paths :deep(ul) {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(7.5rem, 1fr));
  column-gap: 1rem;
  margin: 0;
  padding: 0;
  list-style: none;
}

.vh-learning-paths :deep(li) {
  margin: 0;
}

.vh-learning-paths :deep(a) {
  display: flex;
  align-items: center;
  min-height: 2.75rem;
  color: var(--ui-text-highlighted);
  font-size: 0.875rem;
  font-weight: 500;
  text-decoration: none;
}

.vh-learning-paths :deep(a:hover) {
  text-decoration: underline;
  text-underline-offset: 0.2em;
}
</style>
