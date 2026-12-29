<template>
  <ol class="vh-how" role="list">
    <slot />
  </ol>
</template>

<style scoped>
.vh-how {
  margin: 0;
  padding: 0;
  counter-reset: how-step;
  list-style: none;
}

.vh-how :deep(> li) {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 1rem 1.5rem;
  margin: 0;
  padding-block: 1.5rem;
  counter-increment: how-step;
}

.vh-how :deep(> li:first-child) {
  padding-top: 0.5rem;
}

.vh-how :deep(> li + li) {
  border-top: 1px solid var(--ui-border);
}

.vh-how :deep(.vh-how-text .cl-heading) {
  margin: 0;
}

.vh-how :deep(h3) {
  display: flex;
  gap: 0.625rem;
}

.vh-how :deep(h3)::before {
  flex: none;
  color: var(--ui-text-dimmed);
  content: counter(how-step);
  font-variant-numeric: tabular-nums;
}

.vh-how :deep(.vh-how-text p) {
  margin: 0.25rem 0 0;
}

.vh-how :deep(.vh-how-record) {
  overflow-x: auto;
}

.vh-how :deep(:is(.vh-how-code, .vh-how-record) > *) {
  margin-block: 0;
}

.vh-how :deep(.vh-how-record > * + *) {
  margin-top: 0.75rem;
}

.vh-how :deep(.vh-how-record p) {
  font-size: 0.875rem;
}

.vh-how :deep(.vh-how-record table) {
  width: 100%;
}

.vh-how :deep(.vh-how-record :is(th, td)) {
  font-size: 0.8125rem;
}

.vh-how :deep(.vh-how-record :is(th, td):not(:last-child)) {
  padding-inline-end: 0.75rem;
}

.vh-how :deep(.vh-how-record td > code) {
  white-space: normal;
}

/* Long lines wrap with a hanging indent, as in the demo, since a hidden sideways scroll is easy to miss. */
.vh-how :deep(.ck > pre) {
  padding-inline: 0;
}

.vh-how :deep(.ck .line) {
  display: block;
  padding-inline: calc(0.9rem + 4ch) 0.9rem;
  overflow-wrap: anywhere;
  text-indent: -4ch;
  white-space: pre-wrap;
}

.vh-how :deep(.ck .line.highlight) {
  background-image: linear-gradient(var(--vh-line-mark), var(--vh-line-mark));
  box-shadow: inset 2px 0 0 var(--ui-text-highlighted);
}

/* The words, the code, and what the code stores or returns read left to right. */
@media (min-width: 64rem) {
  .vh-how :deep(> li) {
    grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr);
  }

  .vh-how :deep(.vh-how-text) {
    grid-column: 1 / -1;
  }
}
</style>
