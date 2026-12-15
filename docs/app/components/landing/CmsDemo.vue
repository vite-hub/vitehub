<script setup lang="ts">
import { useMounted } from "@vueuse/core";

const mounted = useMounted();
const props = defineProps<{
  covers: { background: string; foreground: string; src: string; alt: string }[];
}>();

const views = [{ label: "CMS", value: "cms" }, { label: "Live site", value: "site" }];
const posts = [
  { slug: "crossing", title: "The crossing", text: "We set sail just before sunrise. A flock of terns followed us out of the bay.", cover: 1, line: "By dusk, we could see the lights of the next harbour." },
  { slug: "islands", title: "Bird islands", text: "The cliffs rise straight out of the sea. From the boat, we counted six nests on one ledge.", cover: 1, line: "A young tern took its first flight as we passed." },
  { slug: "keeper", title: "The last keeper", text: "The keeper left in March. Her logbook still lies open on the windowsill, a pencil tucked into its spine.", cover: 2, line: "Every night at nine the lamp turns on by itself." },
];

function journal() {
  return posts.map(({ slug, title, text, cover, line }, index) => {
    const published = { title, text, cover, ending: "" };
    const draft = index ? { ...published } : {
      title: "Against the tide",
      text: "We left the harbour at dawn. By noon, the last strip of land had slipped out of sight.",
      cover: 0,
      ending: "",
    };
    const comments = index ? [] : [{ quote: text, body: "Can we say what time we left the harbour?", resolved: false }];
    return { slug, line, draft, published, comments, note: "", target: "text" };
  });
}

const entries = ref(journal());
const selected = ref(0);
const post = computed(() => entries.value[selected.value]!);
const draft = computed(() => post.value.draft);
const view = ref("cms");
const site = computed(() => view.value === "site");
const article = computed(() => site.value ? post.value.published : draft.value);
const expanded = ref(false);
const reviewing = ref(false);
const openCount = computed(() => post.value.comments.filter(comment => !comment.resolved).length);
const changed = computed(() => {
  const { published, draft } = post.value;
  return draft.title !== published.title || draft.text !== published.text || draft.cover !== published.cover || draft.ending !== published.ending;
});

const typing = ref(false);
let timer: ReturnType<typeof setInterval>;

function finishLine() {
  if (!typing.value) return;
  clearInterval(timer);
  draft.value.ending = post.value.line;
  typing.value = false;
}

function collaborate() {
  view.value = "cms";
  reviewing.value = false;
  if (draft.value.ending || typing.value) return;
  typing.value = true;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return finishLine();
  timer = setInterval(() => {
    draft.value.ending = post.value.line.slice(0, draft.value.ending.length + 1);
    if (draft.value.ending === post.value.line) finishLine();
  }, 65);
}
onBeforeUnmount(finishLine);

function selectPost(index: number) {
  finishLine();
  selected.value = index;
  reviewing.value = false;
}

function reset() {
  selectPost(0);
  entries.value = journal();
  view.value = "cms";
}

function publish() {
  post.value.published = { ...draft.value };
  post.value.target = draft.value.text ? "text" : "title";
  view.value = "site";
}

function comment() {
  const { published, comments, note, target } = post.value;
  comments.unshift({ quote: target === "title" ? published.title : published.text || published.title, body: note.trim(), resolved: false });
  post.value.note = "";
  reviewing.value = true;
}

function applySuggestion(text: string) {
  selectPost(0);
  draft.value.text = text;
  view.value = "cms";
}

defineExpose({ applySuggestion, collaborate, showSite: () => { view.value = "site"; } });
</script>

<template>
  <section id="editor" :inert="!mounted" aria-label="Interactive CMS demo" class="demo mx-auto overflow-clip rounded-xl border border-accented bg-default text-sm shadow-lg" :class="{ expanded }" @keydown.esc="expanded = false">
    <div class="flex items-center justify-between gap-1 border-b border-default px-2 py-2 sm:gap-3 sm:px-4">
      <UTabs v-model="view" :items="views" :content="false" aria-label="Demo view" />
      <div class="ml-auto flex items-center -space-x-1 max-[360px]:hidden" aria-label="Demo users">
        <span class="avatar bg-inverted text-inverted" title="You · Editor">You</span>
        <span class="avatar bg-accented" title="Mia · Simulated co-editor">M</span>
      </div>
      <span class="hidden text-xs text-muted sm:inline" role="status">{{ site ? "Viewing as Mia" : typing ? "Mia is typing…" : changed ? "Unpublished changes" : "Published" }}</span>
      <UButton variant="ghost" icon="i-lucide-rotate-ccw" aria-label="Reset demo" title="Reset demo" @click="reset" />
      <UButton class="max-md:hidden" variant="ghost" :icon="expanded ? 'i-lucide-minimize-2' : 'i-lucide-maximize-2'" :aria-label="expanded ? 'Shrink editor' : 'Expand editor'" :title="expanded ? 'Shrink editor' : 'Expand editor'" @click="expanded = !expanded" />
      <UButton v-if="!site" title="Publish in this demo" :disabled="!changed || !draft.title.trim() || typing" @click="publish">Publish</UButton>
      <UButton v-else variant="outline" @click="view = 'cms'">Edit</UButton>
    </div>

    <div :class="site ? 'md:grid md:grid-cols-[3fr_2fr]' : 'workspace'">
      <nav v-if="!site" aria-label="Posts" class="flex gap-1 overflow-auto border-default bg-elevated/50 p-2 max-lg:border-b lg:flex-col lg:border-r lg:pt-5">
        <p class="mb-2 hidden px-2 text-xs font-medium text-muted lg:block">Posts</p>
        <UButton v-for="(entry, index) in entries" :key="entry.slug" icon="i-lucide-file-text" class="shrink-0 whitespace-nowrap text-xs" :variant="selected === index ? 'soft' : 'ghost'" :aria-current="selected === index ? 'page' : undefined" @click="selectPost(index)">
          {{ entry.slug }}.md
        </UButton>
      </nav>

      <div v-if="!site" :key="post.slug" class="min-w-0 border-default p-5 max-md:border-b md:border-r lg:p-6">
        <div class="mb-4 flex items-center justify-between gap-2 text-xs text-muted">
          <span class="flex items-center gap-1"><UIcon name="i-lucide-pencil-line" /> Draft</span>
          <UButton variant="ghost" size="xs" icon="i-lucide-message-square" :aria-pressed="reviewing" @click="reviewing = !reviewing">Comments ({{ openCount }})</UButton>
        </div>
        <UTextarea v-model="draft.title" aria-label="Title" variant="none" autoresize :rows="1" maxlength="70" class="w-full" :ui="{ base: 'p-0 text-2xl md:text-2xl font-semibold tracking-tight' }" placeholder="Untitled" />
        <UTextarea v-model="draft.text" aria-label="Excerpt" variant="none" autoresize :rows="2" maxlength="320" class="mt-2 w-full" :ui="{ base: 'p-0 text-base/6 md:text-base/6' }" placeholder="Start writing…" />
        <p v-if="typing" class="mt-2 text-base/6">{{ draft.ending }}<span class="border-l-2 border-current bg-inverted px-1 align-top text-xs text-inverted">Mia</span></p>
        <UTextarea v-else-if="draft.ending" v-model="draft.ending" aria-label="Last paragraph" variant="none" autoresize :rows="1" maxlength="240" class="mt-2 w-full" :ui="{ base: 'p-0 text-base/6 md:text-base/6' }" />
        <UButton v-else class="mt-2" size="xs" variant="outline" icon="i-lucide-users" @click="collaborate">Watch Mia type</UButton>
        <fieldset class="mt-6">
          <legend class="mb-2 text-xs text-muted">Cover image</legend>
          <div class="flex gap-2">
            <input v-for="(cover, index) in props.covers" :key="cover.src" v-model="draft.cover" type="radio" name="cover" :value="index" :aria-label="cover.alt"
              :style="{ backgroundImage: `url(${cover.src})` }"
              class="h-14 min-w-0 flex-1 cursor-pointer appearance-none rounded bg-cover bg-center opacity-70 checked:opacity-100 checked:ring-2 checked:ring-inverted checked:ring-offset-2" />
          </div>
        </fieldset>
      </div>

      <article v-if="site || !reviewing" class="min-w-0 p-5 [overflow-wrap:anywhere] lg:p-6">
        <div class="mb-4 flex items-center gap-1 text-xs text-muted">
          <UIcon name="i-lucide-globe" /> /journal/{{ post.slug }}
          <span class="ml-auto">{{ site ? "Published" : "Live preview" }}</span>
        </div>
        <LandingCmsScene :scene="covers[article.cover]!" class="aspect-[3] w-full" />
        <p class="mt-4 mb-1 font-mono text-xs text-muted">FIELD NOTES / 0{{ selected + 1 }}</p>
        <h3 class="font-serif text-3xl tracking-tight md:text-4xl">
          <button v-if="site" class="cursor-pointer text-left hover:underline" :class="{ 'bg-elevated': post.target === 'title' }" :aria-pressed="post.target === 'title'" @click="post.target = 'title'">{{ article.title }}</button>
          <template v-else>{{ article.title || "Untitled" }}</template>
        </h3>
        <p v-if="article.text" class="mt-2 font-serif whitespace-pre-line md:text-lg/6">
          <button v-if="site" class="cursor-pointer text-left whitespace-pre-line hover:underline" :class="{ 'bg-elevated': post.target === 'text' }" :aria-pressed="post.target === 'text'" @click="post.target = 'text'">{{ article.text }}</button>
          <template v-else>{{ article.text }}</template>
        </p>
        <p v-if="article.ending" class="mt-2 font-serif whitespace-pre-line md:text-lg/6">{{ article.ending }}</p>
      </article>

      <section v-if="site || reviewing" aria-label="Page comments" class="min-w-0 p-5 [overflow-wrap:anywhere] lg:p-6" :class="{ 'border-default max-md:border-t md:border-l': site }">
        <div class="mb-4 flex items-center justify-between">
          <h3 class="font-medium">Page comments</h3>
          <UButton v-if="!site" size="xs" variant="ghost" @click="reviewing = false">Back to preview</UButton>
        </div>
        <form v-if="site" class="mb-5 grid gap-2" @submit.prevent="comment">
          <p class="text-xs text-muted">Select the headline or opening paragraph on the page.</p>
          <UTextarea v-model="post.note" aria-label="Page comment" :rows="2" maxlength="240" placeholder="Comment on the highlighted text…" />
          <UButton class="justify-self-start" type="submit" :disabled="!post.note.trim()">Comment as Mia</UButton>
        </form>
        <p v-if="!post.comments.length" class="text-muted">No comments yet. Open Live site to leave one.</p>
        <div class="max-h-64 overflow-auto" aria-live="polite">
          <div v-for="(item, index) in post.comments" :key="index" class="mb-4 border-t border-default pt-3">
            <div class="flex items-center justify-between"><strong>Mia</strong>
              <UButton size="xs" variant="ghost" @click="item.resolved = !item.resolved">{{ item.resolved ? "Reopen" : "Resolve" }}</UButton>
            </div>
            <blockquote class="my-2 line-clamp-2 border-l-2 border-accented pl-2 text-xs text-muted">{{ item.quote }}</blockquote>
            <p :class="{ 'text-muted line-through': item.resolved }">{{ item.body }}</p>
          </div>
        </div>
      </section>
    </div>
  </section>
</template>

<style scoped>
.demo {
  width: min(94%, 68rem);
}

@supports (field-sizing: content) {
  .workspace :deep(textarea) {
    field-sizing: content;
    height: auto !important;
  }
}

.avatar {
  display: grid;
  place-items: center;
  width: 1.75rem;
  height: 1.75rem;
  border: 2px solid var(--ui-bg);
  border-radius: 50%;
  font-size: 0.65rem;
  font-weight: 600;
}

@media (min-width: 48rem) {
  .workspace {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr);
  }
  nav {
    grid-column: 1 / -1;
  }
  .demo.expanded {
    width: 98%;
  }
  .expanded .workspace {
    min-height: 32rem;
  }
}

@media (min-width: 64rem) {
  .demo {
    width: min(77%, 66rem);
  }
  .workspace {
    grid-template-columns: 10rem minmax(0, 1fr) minmax(0, 1.15fr);
  }
  nav {
    grid-column: auto;
  }
}
</style>
