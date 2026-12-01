<script setup lang="ts">
import { tokenize } from "./code";
import { agentStory } from "./content";

type Note = (typeof agentStory.notes)[number];

const files = agentStory.files.map((file) => ({ ...file, lines: file.code.map(tokenize) }));
const fileItems = agentStory.files.map((file) => ({ label: file.label, value: file.path }));

const activeNote = shallowRef<Note>(agentStory.notes[0]);
const lastNote = new Map<string, Note>();

function show(note: Note) {
  activeNote.value = note;
  lastNote.set(note.file, note);
}

const activeFile = computed({
  get: () => activeNote.value.file,
  set: (path: string) => {
    if (path === activeNote.value.file) return;
    const note = lastNote.get(path) ?? agentStory.notes.find((item) => item.file === path);
    if (note) show(note);
  },
});

function numberOn(path: string, line: number) {
  const index = agentStory.notes.findIndex((note) => note.file === path && note.line === line);
  return index === -1 ? "" : String(index + 1);
}

function isLit(path: string, line: number) {
  return activeNote.value.file === path && (activeNote.value.lines as readonly number[]).includes(line);
}

const noteButtons = useTemplateRef<HTMLButtonElement[]>("noteButtons");

function move(index: number, step: number) {
  const buttons = noteButtons.value ?? [];
  buttons[(index + step + buttons.length) % buttons.length]?.focus();
}
</script>

<template>
  <section id="agents" class="border-b border-default bg-default" aria-labelledby="agents-title">
    <div class="mx-auto grid max-w-[78rem] items-start gap-10 px-4 py-16 sm:px-8 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] lg:gap-16 lg:py-20">
      <div class="grid content-start gap-4">
        <h2 id="agents-title" class="text-[1.625rem]/[1.15] font-semibold tracking-[-0.02em] text-highlighted text-balance sm:text-[2rem]/[1.15]">
          {{ agentStory.title }}
        </h2>
        <p class="max-w-[32em] text-muted text-pretty">{{ agentStory.body }}</p>
        <ol class="mt-2 border-t border-default">
          <li v-for="(note, index) in agentStory.notes" :key="note.id">
            <button
              ref="noteButtons"
              type="button"
              class="agent-note"
              :aria-pressed="note === activeNote"
              aria-controls="agent-code"
              @click="show(note)"
              @keydown.down.prevent="move(index, 1)"
              @keydown.up.prevent="move(index, -1)"
            >
              <span class="shrink-0 font-mono text-xs text-dimmed tabular-nums" aria-hidden="true">{{ index + 1 }}</span>
              <span>{{ note.text }}</span>
            </button>
          </li>
        </ol>
      </div>

      <div class="min-w-0 overflow-hidden rounded-lg border border-default">
        <div class="overflow-x-auto border-b border-default px-2 [scrollbar-width:none]">
          <UTabs v-model="activeFile" :items="fileItems" :content="false" :ui="{ trigger: 'font-mono text-xs' }" aria-label="Files" />
        </div>
        <div class="flex min-h-8 items-center gap-4 border-b border-default bg-muted px-3.5 font-mono text-xs text-muted">
          <Transition name="agent-swap" mode="out-in">
            <span :key="activeNote.file" class="min-w-0 truncate">{{ activeNote.file }}</span>
          </Transition>
          <NuxtLink :to="activeNote.doc.to" class="ml-auto inline-flex shrink-0 items-center gap-1.5 transition-colors hover:text-highlighted">
            <Transition name="agent-swap" mode="out-in">
              <span :key="activeNote.doc.label">{{ activeNote.doc.label }} docs</span>
            </Transition>
            <UIcon name="i-lucide-arrow-right" class="size-3.5" aria-hidden="true" />
          </NuxtLink>
        </div>
        <!-- Both files share one grid cell, so the frame keeps the longer file's height and a switch crossfades in place. -->
        <div id="agent-code" class="agent-code grid bg-muted">
          <pre
            v-for="file in files"
            :key="file.path"
            class="agent-file col-start-1 row-start-1 py-3 font-mono text-[0.8125rem]/[1.7]"
            :class="{ 'is-active': file.path === activeNote.file }"
            :aria-hidden="file.path !== activeNote.file"
          ><code><span
            v-for="(line, index) in file.lines"
            :key="index"
            class="agent-line"
            :class="{ 'is-lit': isLit(file.path, index) }"
          ><span class="agent-line-number" aria-hidden="true">{{ numberOn(file.path, index) }}</span><span class="agent-line-text"><span
            v-for="(token, tokenIndex) in line"
            :key="tokenIndex"
            :class="`token-${token.kind}`"
          >{{ token.text }}</span>{{ line.length ? "" : " " }}</span></span></code></pre>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.agent-note {
  display: flex;
  width: 100%;
  min-height: 2.75rem;
  align-items: baseline;
  gap: 0.75rem;
  padding: 0.6875rem 0.75rem;
  border-bottom: 1px solid var(--ui-border);
  color: var(--ui-text-muted);
  text-align: left;
  box-shadow: inset 2px 0 0 transparent;
  transition: color 150ms ease, background-color 150ms ease, box-shadow 150ms ease;
}

@media (hover: hover) and (pointer: fine) {
  .agent-note:hover {
    color: var(--ui-text-highlighted);
  }
}

/* Blue marks focus only, so the picked note and its lines use the selected-item surface and a highlighted bar. */
.agent-note[aria-pressed="true"] {
  background: var(--ui-bg-elevated);
  color: var(--ui-text-highlighted);
  box-shadow: inset 2px 0 0 var(--ui-text-highlighted);
}

.agent-code {
  color: var(--ui-text-muted);
}

/* The hidden file fades out first and then leaves the accessibility tree; the shown file fades in at once. */
.agent-file {
  visibility: hidden;
  opacity: 0;
  transition: opacity 120ms ease-out, visibility 0s linear 120ms;
}

.agent-file.is-active {
  visibility: visible;
  opacity: 1;
  transition: opacity 200ms cubic-bezier(0.23, 1, 0.32, 1);
}

.agent-line {
  display: flex;
  min-height: 1.7em;
  padding-right: 0.875rem;
  box-shadow: inset 2px 0 0 transparent;
  transition: background-color 200ms cubic-bezier(0.23, 1, 0.32, 1), box-shadow 200ms cubic-bezier(0.23, 1, 0.32, 1);
}

.agent-line.is-lit {
  background: var(--ui-bg-accented);
  box-shadow: inset 2px 0 0 var(--ui-text-highlighted);
}

/* The lines that the note does not mention step back, so the eye lands on the lit ones. */
.agent-line-text {
  transition: opacity 200ms cubic-bezier(0.23, 1, 0.32, 1);
}

.agent-line:not(.is-lit) .agent-line-text {
  opacity: 0.55;
}

.agent-swap-enter-active {
  transition: opacity 180ms cubic-bezier(0.23, 1, 0.32, 1), transform 180ms cubic-bezier(0.23, 1, 0.32, 1);
}

.agent-swap-leave-active {
  transition: opacity 100ms ease-out, transform 100ms ease-out;
}

.agent-swap-enter-from {
  opacity: 0;
  transform: translateY(0.25rem);
}

.agent-swap-leave-to {
  opacity: 0;
  transform: translateY(-0.25rem);
}

.agent-line-number {
  flex: none;
  width: 2.125rem;
  color: var(--ui-text-highlighted);
  text-align: center;
  font-variant-numeric: tabular-nums;
  user-select: none;
}

/* A long line wraps under its own indent, so the frame never scrolls sideways. */
.agent-line-text {
  min-width: 0;
  padding-left: 4ch;
  text-indent: -4ch;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.token-keyword,
.token-call {
  color: var(--ui-text-highlighted);
}

.token-keyword {
  font-weight: 500;
}

.token-string {
  color: var(--ui-text-toned);
}

@media (prefers-reduced-motion: reduce) {
  .agent-note,
  .agent-file,
  .agent-line,
  .agent-line-text,
  .agent-swap-enter-active,
  .agent-swap-leave-active {
    transition: none;
  }
}
</style>
