<script setup lang="ts">
import { Markdown } from "@comark/vue";
import { useDocumentVisibility, useElementVisibility, useIntervalFn, useMounted, usePreferredReducedMotion } from "@vueuse/core";

const MarkdownEditor = defineAsyncComponent(() => import("@vite-hub/ui/markdown-editor").then(module => module.MarkdownEditor));

defineProps<{ covers: { background: string; foreground: string; src: string; alt: string }[] }>();

useDocsKitCss();
const mounted = useMounted();
const editor = useTemplateRef("editor");
const visible = useElementVisibility(editor);
const visibility = useDocumentVisibility();
const reduced = usePreferredReducedMotion();
const titleField = useTemplateRef("titleField");
const paragraph = useTemplateRef("paragraph");
const thread = useTemplateRef("thread");
const publishButton = useTemplateRef("publishButton");

const posts = [
  { slug: "crossing", title: "The crossing", text: "The wind had fallen overnight. By noon, the last strip of land had slipped out of sight.", cover: 0 },
  { slug: "islands", title: "Bird islands", text: "The cliffs rise straight out of the sea. From the boat, we counted six nests on one ledge.", cover: 1 },
  { slug: "keeper", title: "The last keeper", text: "The keeper left in March. Her logbook still lies open on the windowsill, a pencil tucked into its spine.", cover: 2 },
];

function journal() {
  return posts.map(({ slug, ...published }, index) => {
    const comments = index ? [] : [{ body: "What time did we leave the harbour?", resolved: false }];
    return { slug, published, draft: { ...published }, comments, note: "" };
  });
}

const entries = ref(journal());
const selected = ref(0);
const post = computed(() => entries.value[selected.value]!);
const draft = computed(() => post.value.draft);
const changed = computed(() => {
  const { draft, published } = post.value;
  return draft.title !== published.title || draft.text !== published.text || draft.cover !== published.cover;
});

const showPublished = ref(false);
const preview = computed(() => showPublished.value ? post.value.published : draft.value);
watch(draft, () => {
  showPublished.value = false;
}, { deep: true });

function publish() {
  showPublished.value = false;
  post.value.published = { ...draft.value };
}

const frame = ref(0);
const playing = ref(true);
const manual = ref(false);
const timeline = { title: 14, review: 34, reply: 43, paragraph: 49, check: 94, resolve: 101, publish: 111, live: 120 };
const headline = "Against the tide";
const ending = "We left at six, just as the tide turned.";
const showing = computed(() => !manual.value && frame.value > 0 && frame.value < timeline.live);
const leo = computed(() => {
  if (frame.value >= timeline.publish) return publishButton.value;
  if (frame.value >= timeline.check) return thread.value;
  return titleField.value;
});
const action = computed(() => {
  if (frame.value >= timeline.publish) return "Leo is publishing";
  if (frame.value >= timeline.check) return "Leo is reviewing";
  if (frame.value >= timeline.reply) return "Mia is writing";
  if (frame.value >= timeline.review) return "Mia is reviewing";
  return "Leo is writing";
});

const playback = useIntervalFn(() => {
  const tick = ++frame.value;
  if (tick >= timeline.title && tick < timeline.title + headline.length) draft.value.title = headline.slice(0, tick - timeline.title + 1);
  if (tick >= timeline.paragraph && tick < timeline.paragraph + ending.length) draft.value.text = `${post.value.published.text}\n\n${ending.slice(0, tick - timeline.paragraph + 1)}`;
  if (tick === timeline.resolve) post.value.comments[0]!.resolved = true;
  if (tick === timeline.live) {
    publish();
    playing.value = false;
  }
}, 100, { immediate: false });

watch(reduced, preference => {
  if (preference === "reduce") takeOver();
});
onMounted(() => {
  if (reduced.value === "reduce") {
    draft.value.title = headline;
    takeOver();
  }
});

watchEffect(() => {
  if (playing.value && visible.value && visibility.value === "visible" && reduced.value === "no-preference") playback.resume();
  else playback.pause();
});

function takeOver() {
  playing.value = false;
  manual.value = true;
}

function reset() {
  takeOver();
  entries.value = journal();
  selected.value = 0;
  frame.value = 0;
}

function togglePlayback() {
  if (frame.value === timeline.live) {
    entries.value = journal();
    frame.value = 0;
  }
  playing.value = !playing.value;
}

function comment() {
  takeOver();
  post.value.comments.unshift({ body: post.value.note.trim(), resolved: false });
  post.value.note = "";
  editor.value?.scrollIntoView({ block: "center" });
}

function applySuggestion(text: string) {
  takeOver();
  selected.value = 0;
  draft.value.text = draft.value.text.replace(/^[^\n]*/, () => text);
}

defineExpose({ applySuggestion });
</script>

<template>
  <section id="editor" ref="editor" :inert="!mounted" aria-label="Interactive CMS demo" class="demo relative mx-auto overflow-clip rounded-2xl border border-accented bg-default text-sm shadow-lg">
    <div class="flex items-center gap-2 border-b border-default px-3 py-3 sm:gap-4 sm:px-6">
      <div class="mr-auto flex min-w-0 items-center gap-2">
        <UIcon name="i-lucide-files" class="hidden size-4 sm:block" />
        <span class="hidden text-muted sm:inline">Posts /</span>
        <select v-model="selected" aria-label="Post" class="min-w-0 cursor-pointer bg-default py-1 font-medium" @change="takeOver">
          <option v-for="(entry, index) in entries" :key="entry.slug" :value="index">{{ entry.slug }}.md</option>
        </select>
      </div>
      <span v-if="showing" class="hidden text-xs text-muted md:inline">{{ playing ? action : "Paused" }}</span>
      <div class="hidden items-center -space-x-1 sm:flex" aria-label="Demo editors">
        <span class="avatar bg-info" title="Leo">L</span>
        <span class="avatar bg-error" title="Mia">M</span>
      </div>
      <UButton v-if="mounted && !manual" variant="ghost" size="xs" :icon="playing ? 'i-lucide-pause' : 'i-lucide-play'" @click="togglePlayback">
        {{ playing ? "Pause" : frame === timeline.live ? "Replay" : "Play" }}
      </UButton>
      <UButton v-if="manual" variant="ghost" size="xs" icon="i-lucide-rotate-ccw" aria-label="Reset demo" title="Reset demo" @click="reset" />
      <div ref="publishButton">
        <UButton :disabled="!changed || !draft.title.trim()" title="Publish in this demo" @click="takeOver(); publish()">Publish</UButton>
      </div>
    </div>

    <div class="grid md:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
      <div class="min-w-0 px-5 py-6 lg:p-9" @focusin="takeOver" @input="takeOver">
        <div class="mb-5 flex items-center gap-2 text-xs text-muted">
          <UIcon name="i-lucide-pencil-line" /> {{ changed || showing ? "Draft" : "Published" }}
        </div>
        <div ref="titleField" class="relative">
          <span v-if="showing && frame < timeline.review" aria-hidden="true" class="pointer-events-none absolute top-0 left-0 text-3xl font-semibold tracking-tight text-transparent">{{ draft.title }}<span class="border-l-2 border-info" /></span>
          <UTextarea v-model="draft.title" aria-label="Title" variant="none" autoresize :rows="1" maxlength="70" class="w-full" :ui="{ base: 'p-0 text-3xl md:text-3xl font-semibold tracking-tight' }" placeholder="Untitled" />
        </div>
        <div ref="paragraph" class="ui-sdk mt-3 min-h-28 text-base/6" :class="{ writing: showing && frame >= timeline.paragraph && frame < timeline.check }">
          <MarkdownEditor v-if="mounted" :key="post.slug" v-model="draft.text" v-slot="{ editor }">
            <button
              type="button"
              class="mt-2 cursor-pointer text-sm text-muted hover:text-highlighted"
              @vue:mounted="editor.view.dom.setAttribute('aria-label', 'Post body')"
              @click="editor.view.focus(); editor.chain().focus('end').splitBlock().insertContent('/').run()"
            >
              Type / to insert a block
            </button>
          </MarkdownEditor>
          <p v-else>{{ draft.text }}</p>
        </div>
        <fieldset class="mt-4">
          <legend class="mb-2 text-xs text-muted">Cover image</legend>
          <div class="flex gap-2">
            <input v-for="(cover, index) in covers" :key="cover.src" v-model="draft.cover" type="radio" name="cover" :value="index" :aria-label="cover.alt"
              :style="{ backgroundImage: `url(${cover.src})` }"
              class="h-16 min-w-0 flex-1 cursor-pointer appearance-none rounded-md bg-cover bg-center opacity-70 checked:opacity-100 checked:ring-2 checked:ring-inverted checked:ring-offset-2" />
          </div>
        </fieldset>
        <div ref="thread" class="mt-6 max-h-40 overflow-auto border-t border-default">
          <div v-for="(item, index) in post.comments" :key="index" class="mt-4 flex items-start gap-2">
            <span class="avatar bg-error">M</span>
            <div class="min-w-0 flex-1 text-[0.8125rem]">
              <strong>Mia</strong><span v-if="item.resolved" class="ml-2 text-muted">Resolved</span>
              <p class="mt-1 [overflow-wrap:anywhere]" :class="{ 'text-muted line-through': item.resolved }">{{ item.body }}</p>
            </div>
            <UButton size="xs" variant="outline" @click="item.resolved = !item.resolved">{{ item.resolved ? "Reopen" : "Resolve" }}</UButton>
          </div>
          <a v-if="!post.comments.length" href="#review" class="mt-4 inline-block underline">Leave a comment on the page</a>
        </div>
      </div>

      <div class="grid min-w-0 bg-elevated/60 p-3 lg:p-6">
        <article class="overflow-clip rounded-xl border border-accented bg-default shadow-sm [overflow-wrap:anywhere]">
          <div class="flex items-center gap-3 border-b border-default bg-muted px-4 py-2 text-xs text-muted">
            <span class="flex gap-1" aria-hidden="true"><span v-for="dot in 3" :key="dot" class="size-2 rounded-full bg-accented" /></span>
            <span class="flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-md bg-default px-2 py-1">
              <UIcon name="i-lucide-lock" class="shrink-0" /><span class="truncate">fieldnotes.example/{{ post.slug }}</span>
            </span>
            <UButton v-if="manual && changed" size="xs" variant="ghost" @click="showPublished = !showPublished">
              {{ showPublished ? "View draft" : "View published" }}
            </UButton>
            <span role="status" :class="{ 'sr-only': manual && changed }">{{ !showPublished && (changed || showing) ? "Preview" : "Live" }}</span>
          </div>
          <LandingCmsScene :scene="covers[preview.cover]!" class="aspect-[2.6] w-full" />
          <div class="p-5 lg:px-8 lg:py-6">
            <p class="mb-2 font-mono text-xs text-muted">FIELD NOTES / 0{{ selected + 1 }}</p>
            <h2 class="font-serif text-4xl tracking-tight lg:text-5xl">{{ preview.title || "Untitled" }}</h2>
            <div class="vh-typeset mt-3 font-serif text-lg/6">
              <Suspense><Markdown :value="preview.text" /></Suspense>
            </div>
          </div>
        </article>
      </div>
    </div>
    <LandingCmsPointer v-if="showing" name="Leo" class="text-info" :target="leo" />
    <LandingCmsPointer v-if="showing && frame >= timeline.review && frame < timeline.check" name="Mia" class="text-error" :target="frame < timeline.reply ? thread : paragraph" />
  </section>

  <slot />

  <section id="review" class="review">
    <div>
      <h2 class="font-serif text-4xl tracking-tight">Comment on the live page.</h2>
      <p class="mt-3 text-pretty">Leave a note on the published post. Resolve it in the editor.</p>
      <NuxtLink to="/docs/comments" class="mt-4 inline-flex items-center gap-1 text-sm hover:underline">Set up Comments <UIcon name="i-lucide-arrow-right" /></NuxtLink>
    </div>
    <form class="min-w-0 rounded-xl border border-default p-5" @submit.prevent="comment">
      <p class="flex items-center gap-1.5 text-xs text-muted"><UIcon name="i-lucide-globe" /> fieldnotes.example/{{ post.slug }}</p>
      <blockquote class="my-4 border-l-2 border-accented pl-3 font-serif text-xl [overflow-wrap:anywhere]">{{ post.published.title }}</blockquote>
      <UTextarea v-model="post.note" aria-label="Page comment" :rows="2" maxlength="240" class="w-full" placeholder="Leave a note for the writer…" @focus="takeOver" />
      <UButton class="mt-3" type="submit" :disabled="!post.note.trim()">Comment as Mia</UButton>
    </form>
  </section>
</template>

<style scoped>
.demo {
  width: min(94%, 74rem);
}

.writing :deep(.ProseMirror > p:last-child)::after {
  content: "";
  border-left: 2px solid var(--ui-error);
}

.avatar {
  display: grid;
  place-items: center;
  flex-shrink: 0;
  width: 1.75rem;
  height: 1.75rem;
  border: 2px solid var(--ui-bg);
  border-radius: 50%;
  color: white;
  font-size: 0.75rem;
  font-weight: 600;
}

@supports (field-sizing: content) {
  .demo :deep(textarea) {
    field-sizing: content;
    height: auto !important;
  }
}

@media (min-width: 64rem) {
  .demo {
    width: min(86%, 74rem);
  }
}
</style>
