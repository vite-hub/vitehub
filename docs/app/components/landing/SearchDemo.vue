<script setup lang="ts">
import { queryWords, textWords } from "../../../../packages/search/src/text.ts";

const published = defineModel<boolean>("published", { required: true });
const emit = defineEmits<{ select: [row: "prefix" | "draft"] }>();
const query = ref("block edi");

const posts = [
  { title: "Block editor", body: "Write long posts in blocks.", published: true },
  { title: "Block editor 2.0", body: "The launch post for March.", published: false },
  { title: "Release notes", body: "Move a block without leaving the editor.", published: true },
  { title: "Café menu", body: "Coffee and cake of the week.", published: true },
];

const words = computed(() => queryWords(query.value).map((word) => word.folded));
const wordMatches = (word: string, wanted: string, index: number) => index === words.value.length - 1 ? word.startsWith(wanted) : word === wanted;
const parts = (text: string) => {
  let at = 0;
  const found = textWords(text).flatMap(({ text: word, folded }) => {
    const start = text.indexOf(word, at);
    const before = { text: text.slice(at, start), match: false };
    at = start + word.length;
    return [before, { text: word, match: words.value.some((wanted, index) => wordMatches(folded, wanted, index)) }];
  });
  return [...found, { text: text.slice(at), match: false }];
};

const matches = computed(() => posts
  .filter((post) => {
    const own = textWords(`${post.title} ${post.body}`).map((word) => word.folded);
    return words.value.length > 0 && words.value.every((wanted, index) => own.some((word) => wordMatches(word, wanted, index)));
  })
  .map((post) => ({ title: parts(post.title), body: parts(post.body), key: post.title, returned: post.published || !published.value })));
const status = computed(() => {
  if (!words.value.length) return "The query has no words, so no rows come back.";
  const returned = matches.value.filter((post) => post.returned).length;
  return `${returned} ${returned === 1 ? "row" : "rows"} returned`;
});
</script>

<template>
  <div class="vh-search-demo">
    <div class="vh-search-controls">
      <input v-model="query" type="search" aria-label="Search the sample posts" autocomplete="off" spellcheck="false" @input="emit('select', 'prefix')">
      <label>
        <input v-model="published" type="checkbox" @change="emit('select', 'draft')">
        Published only
      </label>
    </div>
    <p class="vh-search-status" aria-live="polite">{{ status }}</p>
    <ol v-if="matches.length" role="list">
      <li v-for="post in matches" :key="post.key" :class="{ 'is-out': !post.returned }">
        <span class="vh-search-title"><template v-for="(part, index) in post.title" :key="index"><mark v-if="part.match">{{ part.text }}</mark><template v-else>{{ part.text }}</template></template></span>
        <span v-if="!post.returned" class="vh-search-out">Draft, not returned</span>
        <span class="vh-search-body"><template v-for="(part, index) in post.body" :key="index"><mark v-if="part.match">{{ part.text }}</mark><template v-else>{{ part.text }}</template></template></span>
      </li>
    </ol>
  </div>
</template>

<style scoped>
.vh-search-demo {
  display: grid;
  gap: 0.625rem;
  font-size: 0.875rem;
  line-height: 1.5;
}

.vh-search-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.625rem 1rem;
}

.vh-search-controls > input {
  min-width: 10rem;
  height: 2.25rem;
  flex: 1;
  border: 1px solid var(--ui-border-accented);
  border-radius: var(--ui-radius);
  background: var(--ui-bg);
  padding: 0 0.625rem;
  color: var(--ui-text-highlighted);
}

.vh-search-controls > label {
  display: inline-flex;
  min-height: 2.25rem;
  align-items: center;
  gap: 0.5rem;
  color: var(--ui-text-highlighted);
  cursor: pointer;
}

/* iOS zooms into a field with text under 16px. */
@media (pointer: coarse) {
  .vh-search-controls > input {
    height: 2.75rem;
    font-size: 1rem;
  }

  .vh-search-controls > label {
    min-height: 2.75rem;
  }
}

.vh-search-status {
  margin: 0;
  color: var(--ui-text-muted);
  font-size: 0.8125rem;
}

.vh-search-demo ol {
  margin: 0;
  padding: 0;
  list-style: none;
}

.vh-search-demo li {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 0 0.75rem;
  border-top: 1px solid var(--ui-border-muted);
  padding: 0.625rem 0;
}

.vh-search-title {
  color: var(--ui-text-highlighted);
  font-weight: 500;
}

.vh-search-body {
  grid-column: 1 / -1;
  color: var(--ui-text-muted);
}

.vh-search-out {
  color: var(--ui-text-muted);
}

.is-out .vh-search-title {
  color: var(--ui-text-muted);
  text-decoration: line-through;
}

.vh-search-demo mark {
  border-radius: 2px;
  background: var(--vh-line-mark);
  box-shadow: 0 1px 0 var(--ui-text-highlighted);
  color: inherit;
}
</style>
