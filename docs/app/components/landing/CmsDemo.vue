<script setup lang="ts">
import { AvatarStack, Bubble, BubbleContent, Button, CopyButton, Icon, Message, MessageContent, MessageHeader, TabList } from "@vite-hub/ui";
import { ring } from "@vite-hub/ui/motion";
import { parseFrontmatter } from "comark/plugins/frontmatter";
import { useDocumentVisibility, useElementVisibility, useIntervalFn, useMounted, usePreferredReducedMotion } from "@vueuse/core";
import seed from "../../../../templates/nuxt/cms/server/seed.json";
import { type cmsAvailability, cmsCli } from "./cms-availability";

const MarkdownEditor = defineAsyncComponent(() => import("@vite-hub/ui/markdown-editor").then(module => module.MarkdownEditor));

const props = defineProps<{ availability: ReturnType<typeof cmsAvailability>; covers: { background: string; foreground: string; src: string; alt: string }[] }>();

useDocsKitCss();
const mounted = useMounted();
const editor = useTemplateRef("editor");
const draftsSection = useTemplateRef("draftsSection");
const walkthrough = useTemplateRef("walkthrough");
const visible = useElementVisibility(editor);
const draftsVisible = useElementVisibility(draftsSection, { rootMargin: "300px 0px" });
const visibility = useDocumentVisibility();
const reduced = usePreferredReducedMotion();
const paragraph = useTemplateRef("paragraph");
const previewPhrase = useTemplateRef("previewPhrase");
const thread = useTemplateRef("thread");
const publishButton = useTemplateRef("publishButton");

const writers = [
  { id: "leo", name: "Leo", color: "var(--ui-info)" },
  { id: "mia", name: "Mia", color: "var(--ui-error)" },
];
const files = { home: "home.md", pricing: "pages/pricing.md", changelog: "pages/changelog.md" } as const;
const pages = (["home", "pricing", "changelog"] as const).map(slug => {
  const { data, content } = parseFrontmatter(seed[files[slug]]);
  return { slug, title: String(data.title), text: `${content.trim()}\n`, cover: props.covers.findIndex(cover => cover.src === data.cover) };
});
const paths = { home: "/", pricing: "/pricing", changelog: "/changelog" };
const start = 1;

interface Feedback {
  quote: string;
  body: string;
  resolved: boolean;
  drafted: boolean;
}

function emptyNote() {
  return { quote: "", body: "", top: "", headline: true };
}

function site() {
  return pages.map(({ slug, ...published }) => ({
    slug, key: Symbol(slug), published, draft: { ...published }, comments: Array<Feedback>(), previewNote: emptyNote(), reviewNote: emptyNote(),
  }));
}

const entries = ref(site());
const selected = ref(start);
const post = computed(() => entries.value[selected.value]!);
const draft = computed(() => post.value.draft);
const headlines = { home: "Catch downtime before users do", pricing: "Pricing for small teams", changelog: "Product updates" };
const suggestionTitle = computed(() => headlines[post.value.slug] === draft.value.title ? "" : headlines[post.value.slug]);
const changed = computed(() => {
  const { draft, published } = post.value;
  return draft.title !== published.title || draft.text !== published.text || draft.cover !== published.cover;
});

const versions = [{ label: "Draft", value: "draft" }, { label: "Published", value: "published" }];
const version = ref<"draft" | "published">("draft");
const showPublished = ref(false);
const preview = computed(() => showPublished.value ? post.value.published : draft.value);
watch(() => [draft.value.title, draft.value.text, draft.value.cover], () => {
  showPublished.value = false;
});
const previewText = ref(preview.value.text);
let previewTimer: ReturnType<typeof setTimeout> | undefined;
watch(() => [selected.value, showPublished.value, preview.value.text] as const, ([nextSelected, nextPublished, nextText], previous) => {
  clearTimeout(previewTimer);
  if (!previous || nextSelected !== previous[0] || nextPublished !== previous[1]) {
    previewText.value = nextText;
    return;
  }
  previewTimer = setTimeout(() => {
    previewText.value = nextText;
  }, 80);
});
const draftsText = ref(draft.value.text);
watch([() => draft.value.text, draftsVisible], ([text, shown]) => {
  if (shown) draftsText.value = text;
}, { immediate: true });
onBeforeUnmount(() => clearTimeout(previewTimer));

const commands = props.availability === "checkout" ? "node packages/create-vitehub/src/index.ts site --from cms.zip --yes" : [
  `${cmsCli} --from cms.zip --yes`,
  "cd site",
  "pnpm install",
  "pnpm dev",
].join("\n");
const downloading = ref(false);
const downloadFailed = ref(false);

async function download() {
  const published = entries.value.map(({ slug, published }) => ({ path: files[slug], ...published, cover: props.covers[published.cover]! }));
  downloading.value = true;
  downloadFailed.value = false;
  try {
    const { downloadSite } = await import("./cms-archive");
    await downloadSite(published);
  } catch {
    downloadFailed.value = true;
  } finally {
    downloading.value = false;
  }
}

function publish() {
  showPublished.value = false;
  post.value.published = { ...draft.value };
  if (publishButton.value) ring(publishButton.value);
}

const frame = ref(0);
const playing = ref(true);
const manual = ref(false);
const [opening = "", ...rest] = pages[start]!.text.split("\n\n");
const remainder = rest.join("\n\n");
const phrase = opening.slice(opening.lastIndexOf(". ") + 2);
const reply = "Annual billing saves two months.";
const feedback = "What about annual billing?";
const timeline = { select: 9, comment: 20, send: 75, edit: 90, check: 129, resolve: 138, publish: 145, live: 156 };
const typed = computed(() => !manual.value && frame.value >= timeline.edit ? reply.slice(0, frame.value - timeline.edit + 1) : "");
const showing = computed(() => !manual.value && frame.value > 0 && frame.value < timeline.live);
const reviewing = computed(() => showing.value && frame.value < timeline.send);
const pressing = computed(() => [timeline.comment, timeline.send, timeline.resolve, timeline.live].some(tick => frame.value >= tick - 2 && frame.value < tick));
const leo = computed(() => {
  if (frame.value >= timeline.publish) return publishButton.value;
  if (frame.value >= timeline.check) return thread.value?.querySelector("button") ?? null;
  if (frame.value < timeline.edit) return thread.value;
  return paragraph.value;
});
const action = computed(() => {
  if (frame.value >= timeline.publish) return "Leo is publishing";
  if (frame.value >= timeline.check) return "Leo is reviewing";
  if (frame.value >= timeline.edit) return "Leo is writing";
  if (frame.value >= timeline.send) return "Leo is reviewing";
  if (frame.value >= timeline.comment) return "Mia is writing";
  return "Mia is reviewing";
});

function comment(quote: string, body: string, headline = false) {
  const title = headline && /^title:\s*(.+)$/i.exec(body.trim())?.[1]?.trim();
  const drafted = !!title && title.length <= 70 && title !== draft.value.title;
  if (drafted) {
    draft.value.title = title;
    version.value = "draft";
  }
  post.value.comments.unshift({ quote, body, drafted, resolved: false });
  if (manual.value) {
    editor.value?.focus({ preventScroll: true });
    editor.value?.scrollIntoView({ block: "start" });
  }
  if (thread.value) {
    thread.value.scrollTop = 0;
    ring(thread.value);
  }
}

const playback = useIntervalFn(() => {
  const tick = ++frame.value;
  if (tick >= timeline.edit && tick < timeline.edit + reply.length) {
    draft.value.text = post.value.published.text.replace("\n", ` ${typed.value}\n`);
  }
  if (tick === timeline.send) comment(phrase, feedback);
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
    draft.value.title = headlines.pricing;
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
  entries.value = site();
  selected.value = start;
  frame.value = 0;
  version.value = "draft";
  agent.value = "ChatGPT";
}

function togglePlayback() {
  if (frame.value === timeline.live) {
    entries.value = site();
    frame.value = 0;
  }
  playing.value = !playing.value;
}

function navigate(index: number) {
  takeOver();
  selected.value = index;
}

const agents = [
  { label: "ChatGPT", value: "ChatGPT", icon: "i-simple-icons-openai" },
  { label: "Claude", value: "Claude", icon: "i-simple-icons-claude" },
  { label: "MCP", value: "MCP", icon: "i-simple-icons-modelcontextprotocol" },
];
const agent = ref("ChatGPT");
const prompt = "Draft a changelog.md entry for scheduled maintenance windows.";
const suggestionDate = "December 18, 2026";
const suggestion = "Added scheduled maintenance windows. Pause checks during planned deploys so status pages stay accurate and your team gets no false alerts.";

const suggestionLine = `- ${suggestionDate}: ${suggestion}`;

function applySuggestion() {
  navigate(2);
  draft.value.text = draft.value.text.replace("::changelog\n", `::changelog\n${suggestionLine}\n`);
}
</script>

<template>
  <section id="editor" ref="editor" tabindex="-1" :inert="!mounted" aria-label="Interactive CMS demo" class="demo relative mx-auto scroll-mt-12 overflow-clip rounded-2xl border border-accented bg-default text-sm shadow-lg">
    <div class="grid md:grid-cols-2 lg:grid-cols-[11rem_minmax(0,1fr)_minmax(0,1.08fr)]">
      <nav aria-label="Pages" data-motion-select class="hidden border-r border-accented bg-muted px-3 py-5 lg:block">
        <p class="mb-2 flex items-center gap-2 px-1 text-xs font-medium text-default"><Icon name="i-lucide-folder-open" /> Pages</p>
        <button
          v-for="(entry, index) in entries" :key="entry.slug" type="button" :aria-pressed="selected === index" :data-state="selected === index ? 'active' : 'inactive'" data-motion-press
          class="relative isolate flex w-full cursor-pointer items-center gap-2 rounded-md py-2 pr-1 pl-6 text-sm text-default hover:bg-elevated aria-pressed:font-medium aria-pressed:text-highlighted"
          @click="navigate(index)"
        >
          <span v-if="selected === index" data-motion-indicator class="absolute inset-0 -z-10 rounded-md border-l-2 border-inverted bg-neutral-200 dark:bg-neutral-700" />
          <Icon name="i-lucide-file-text" class="size-4" /> {{ entry.slug }}.md
        </button>
      </nav>

      <div class="flex min-w-0 flex-col">
        <div class="flex min-h-14 items-center gap-2 px-2 min-[375px]:px-4 sm:px-6">
          <select v-model="selected" aria-label="Page" class="min-w-0 cursor-pointer bg-default py-1 font-medium lg:hidden" @change="takeOver">
            <option v-for="(entry, index) in entries" :key="entry.slug" :value="index">{{ entry.slug }}.md</option>
          </select>
          <span class="flex shrink-0 items-center gap-1.5 text-xs text-default" role="status">
            <span class="size-2 rounded-full" :class="changed ? 'bg-amber-500' : 'bg-success'" />
            <span class="max-[480px]:sr-only">{{ changed ? "Draft" : "Published" }}</span>
          </span>
          <span v-if="showing" class="hidden truncate text-xs text-muted xl:block">{{ playing ? action : "Paused" }}</span>
          <div class="ml-auto flex shrink-0 items-center gap-1">
            <AvatarStack :people="writers" size="sm" class="max-[375px]:hidden" />
            <Button v-if="mounted && !manual" variant="ghost" size="xs" @click="togglePlayback">
              <template #icon><Icon :name="playing ? 'i-lucide-pause' : 'i-lucide-play'" /></template>
              {{ playing ? "Pause" : frame === timeline.live ? "Replay" : "Play" }}
            </Button>
            <Button v-if="manual" variant="ghost" size="xs" aria-label="Reset demo" title="Reset demo" @click="reset">
              <template #icon><Icon name="i-lucide-rotate-ccw" /></template>
            </Button>
            <div ref="publishButton" class="ml-1 rounded-md">
              <Button variant="solid" :disabled="!changed || !draft.title.trim()" aria-describedby="demo-scope" title="Publish in this demo" @click="takeOver(); publish()">Publish</Button>
            </div>
          </div>
        </div>
        <div class="px-5 pt-3 pb-6 sm:px-6" @focusin="takeOver" @input="takeOver">
          <textarea v-model="draft.title" aria-label="Title" :rows="1" maxlength="70" class="w-full p-0 text-3xl font-semibold tracking-tight" placeholder="Untitled" />
          <div ref="paragraph" class="ui-sdk mt-3 max-h-64 min-h-28 flex-auto overflow-y-auto pe-2 text-base/6" :class="{ playback: !manual, writing: showing && frame >= timeline.edit && frame < timeline.check }">
            <MarkdownEditor v-if="mounted" :key="post.slug" v-model="draft.text" :components="false" v-slot="{ editor }">
              <button
                type="button"
                class="mt-2 block w-full cursor-text py-1 text-left text-sm text-muted hover:text-highlighted"
                @vue:mounted="editor.view.dom.setAttribute('aria-label', 'Page body')"
                @click="takeOver(); editor.chain().focus('end').splitBlock().run()"
              >
                Type / to add a block
              </button>
            </MarkdownEditor>
            <p v-else>{{ draft.text }}</p>
          </div>
          <fieldset class="mt-4">
            <legend class="mb-2 text-xs text-muted">Cover</legend>
            <div class="flex gap-2" @change="takeOver">
              <input v-for="(cover, index) in covers" :key="cover.src" v-model="draft.cover" type="radio" data-motion-press name="cover" :value="index" :aria-label="cover.alt"
                :style="{ backgroundImage: `url(${cover.src})` }"
                class="h-16 min-w-0 flex-1 cursor-pointer md:h-20 appearance-none rounded-md bg-cover bg-center opacity-70 hover:opacity-100 checked:opacity-100 checked:ring-2 checked:ring-inverted checked:ring-offset-2" />
            </div>
          </fieldset>
          <div ref="thread" class="mt-6 min-h-24 max-h-40 overflow-auto border-t border-default" aria-live="polite">
            <div v-for="(item, index) in post.comments" :key="index" class="mt-4 flex items-start gap-2">
              <span class="avatar bg-error">M</span>
              <div class="min-w-0 flex-1 text-[0.8125rem]">
                <strong>Mia</strong><span v-if="item.resolved" class="ml-2 text-success">✓ Resolved</span>
                <blockquote class="mt-1 truncate border-l-2 border-warning pl-2 text-muted">{{ item.quote }}</blockquote>
                <p class="mt-1 [overflow-wrap:anywhere]" :class="{ 'text-muted line-through': item.resolved }">{{ item.body }}</p>
                <p v-if="item.drafted" class="mt-2"><strong>Headline Agent</strong> · Draft saved.</p>
              </div>
              <Button size="xs" variant="outline" @click="takeOver(); item.resolved = !item.resolved">{{ item.resolved ? "Reopen" : "Resolve" }}</Button>
            </div>
            <p v-if="!post.comments.length" class="mt-4 text-muted">Select text on the live page to comment.</p>
          </div>
          <p id="demo-scope" class="mt-2 text-xs text-muted">Edits stay in this tab.</p>
        </div>
      </div>

      <article class="min-w-0 border-t border-default [overflow-wrap:anywhere] md:border-t-0 md:border-l">
        <div class="flex h-9 items-center gap-2 bg-muted/50 px-3 text-xs text-muted">
          <span class="flex gap-1" aria-hidden="true"><span v-for="dot in 3" :key="dot" class="size-2 rounded-full bg-accented" /></span>
          <span class="flex min-w-0 flex-1 items-center justify-center gap-1.5">
            <Icon name="i-lucide-lock" class="size-3 shrink-0 opacity-60" /><span class="truncate">northping.example{{ paths[post.slug] }}</span>
          </span>
          <Button v-if="manual && changed" size="xs" variant="ghost" @click="showPublished = !showPublished">
            {{ showPublished ? "View draft" : "View published" }}
          </Button>
          <span role="status" :class="{ 'sr-only': manual && changed }">{{ !showPublished && changed ? "Preview" : "Live" }}</span>
        </div>
        <nav aria-label="Northping" data-motion-select class="flex items-center gap-3 px-4 py-3 text-xs sm:gap-4 sm:px-6">
          <span class="mr-auto font-serif text-base tracking-tight sm:text-lg">Northping</span>
          <button v-for="(page, index) in entries" :key="page.slug" type="button" data-motion-press :data-state="selected === index ? 'active' : 'inactive'" class="relative cursor-pointer py-1 capitalize text-muted hover:text-highlighted aria-current:font-medium aria-current:text-highlighted" :aria-current="selected === index ? 'page' : undefined" @click="navigate(index)">
            {{ page.slug }}
            <span v-if="selected === index" data-motion-indicator class="absolute inset-x-0 bottom-0 h-px bg-inverted" />
          </button>
        </nav>
        <LandingCmsScene :scene="covers[preview.cover]!" class="aspect-[2.2] w-full" />
        <div class="p-6 lg:px-9 lg:py-8">
          <LandingCmsFeedback
            :key="post.key" v-model="post.previewNote" :suggestion="suggestionTitle" :pressing="pressing" :target="reviewing ? previewPhrase : null" :title="reviewing ? phrase : preview.title" :selecting="reviewing && frame >= timeline.select && frame < timeline.comment"
            :message="reviewing && frame >= timeline.comment ? feedback.slice(0, frame - timeline.comment) : undefined"
            @interact="takeOver" @comment="comment"
          >
            <h2 data-headline class="font-serif text-4xl tracking-tight lg:text-5xl">{{ preview.title || "Untitled" }}</h2>
            <div class="vh-typeset rendered mt-5 max-h-60 overflow-y-auto pe-2 font-serif text-lg/7 [&_p+p]:mt-4">
              <template v-if="typed || (selected === start && preview.text === pages[start]!.text)">
                <p class="grid">
                  <span v-if="!manual" aria-hidden="true" class="invisible col-start-1 row-start-1 select-none">{{ opening }} {{ reply }}</span>
                  <span v-if="!typed" class="col-start-1 row-start-1">
                    {{ opening.slice(0, -phrase.length) }}<span ref="previewPhrase" :class="{ 'bg-warning/20': reviewing && frame >= timeline.select }">{{ phrase }}</span>
                  </span>
                  <span v-else-if="showing" class="col-start-1 row-start-1">
                    {{ opening }} <mark class="bg-amber-100 text-inherit dark:bg-amber-900">{{ typed }}</mark>
                  </span>
                  <span v-else class="col-start-1 row-start-1">{{ opening }} {{ typed }}</span>
                </p>
                <Suspense><LandingCmsRendered :text="remainder" /></Suspense>
              </template>
              <Suspense v-else><LandingCmsRendered :text="previewText" /></Suspense>
            </div>
          </LandingCmsFeedback>
        </div>
      </article>
    </div>
    <LandingCmsPointer v-if="showing && !reviewing" name="Leo" :pressing="pressing" class="text-info" :target="leo" />
  </section>

  <slot />

  <section id="drafts" ref="draftsSection" :inert="!mounted" class="feature">
    <div>
      <h2 class="font-serif text-4xl tracking-tight text-balance">Preview drafts on your site.</h2>
      <p class="mt-4 text-pretty">Edit the headline, then switch to Published to compare.</p>
      <Button data-motion-press to="/docs/content/preview" variant="outline" class="mt-5">
        <template #trailing><Icon name="i-lucide-arrow-right" /></template>
        Set up previews</Button>
    </div>
    <div class="site">
      <div class="flex items-center justify-between gap-2 px-3 py-2 sm:px-5">
        <span class="font-serif text-lg tracking-tight">Northping</span>
        <TabList v-model="version" aria-label="Page version" class="shrink-0" :items="versions" size="xs" @update:model-value="takeOver" />
      </div>
      <LandingCmsScene :scene="covers[post[version].cover]!" lazy class="aspect-[3] w-full" />
      <div class="p-5 font-serif sm:p-7">
        <div class="grid text-3xl tracking-tight">
          <h3 class="col-start-1 row-start-1" :class="{ invisible: version === 'draft' }" :inert="version === 'draft'">{{ post.published.title }}</h3>
          <div class="col-start-1 row-start-1 flex items-start gap-2" :class="{ invisible: version === 'published' }" :inert="version === 'published'">
            <textarea id="draft-title" v-model="draft.title" aria-label="Draft headline" class="min-w-0 flex-1 p-0 font-serif text-3xl tracking-tight" :class="{ 'bg-amber-100 dark:bg-amber-900': draft.title !== post.published.title }" :rows="1" maxlength="70" placeholder="Untitled" @focus="takeOver" />
            <label for="draft-title" class="cursor-text p-2 text-base text-muted"><Icon name="i-lucide-pencil-line" /></label>
          </div>
        </div>
        <div class="mt-3 grid text-lg/6">
          <div class="col-start-1 row-start-1 rendered max-h-48 overflow-hidden" :class="{ invisible: version === 'draft' }" :inert="version === 'draft'">
            <Suspense><LandingCmsRendered :text="post.published.text" /></Suspense>
          </div>
          <div class="col-start-1 row-start-1 rendered max-h-48 overflow-hidden" :class="{ invisible: version === 'published', 'bg-amber-100 dark:bg-amber-900': draft.text !== post.published.text }" :inert="version === 'published'">
            <Suspense><LandingCmsRendered :text="draftsText" /></Suspense>
          </div>
        </div>
        <p v-if="draft.title !== post.published.title" class="mt-4 font-sans text-xs text-muted" :class="{ invisible: version === 'published' }">Previous headline <del class="bg-error/10 px-1">{{ post.published.title }}</del></p>
      </div>
    </div>
  </section>

  <section id="review" :inert="!mounted" class="feature">
    <div class="md:order-last">
      <h2 class="font-serif text-4xl tracking-tight text-balance">Comment on live pages.</h2>
      <p class="mt-4 text-pretty">Select text to comment, or send the suggested title to the Headline Agent.</p>
      <Button data-motion-press to="/docs/comments" variant="outline" class="mt-5">
        <template #trailing><Icon name="i-lucide-arrow-right" /></template>
        Set up Comments</Button>
    </div>
    <div class="site">
      <div class="flex items-center justify-between gap-2 px-5 py-3">
        <span class="shrink-0 font-serif text-lg tracking-tight">Northping</span>
        <span class="truncate text-xs text-muted">northping.example{{ paths[post.slug] }}</span>
      </div>
      <LandingCmsScene :scene="covers[post.published.cover]!" lazy class="aspect-[3.6] min-h-40 w-full" />
      <div class="p-5 sm:p-7">
        <LandingCmsFeedback :key="post.key" v-model="post.reviewNote" :suggestion="suggestionTitle" v-slot="{ compose }" :title="post.published.title" example @interact="takeOver" @comment="comment">
          <h3 data-headline class="font-serif text-3xl tracking-tight"><mark class="bg-warning/20 text-inherit"><button type="button" class="cursor-text text-left select-text" @click="compose">{{ post.published.title }}</button></mark></h3>
          <div class="mt-4 rendered max-h-48 overflow-hidden font-serif text-lg/7">
            <Suspense><LandingCmsRendered :text="post.published.text" /></Suspense>
          </div>
        </LandingCmsFeedback>
      </div>
    </div>
  </section>

  <section id="agent" :inert="!mounted" class="feature">
    <div>
      <h2 class="font-serif text-4xl tracking-tight text-balance">Review agent drafts.</h2>
      <p class="mt-4 text-pretty">Agents save drafts through ViteHub MCP. You decide when to publish.</p>
      <Button data-motion-press to="/docs/console/mcp#connect-an-agent" variant="outline" class="mt-5">
        <template #trailing><Icon name="i-lucide-arrow-right" /></template>
        Connect an agent</Button>
    </div>
    <div class="site">
      <TabList v-model="agent" :items="agents" class="m-2" aria-label="AI agent" />
      <div class="relative grid">
        <div class="ui-sdk agent-view" :class="{ invisible: agent !== 'ChatGPT' }" :inert="agent !== 'ChatGPT'">
          <div class="flex items-center gap-2 font-semibold"><Icon name="i-simple-icons-openai" class="size-5" /> ChatGPT</div>
          <Message align="end" class="mt-6">
            <Bubble align="end" variant="soft" class="max-w-[85%] rounded-3xl bg-elevated">
              <BubbleContent>{{ prompt }}</BubbleContent>
            </Bubble>
          </Message>
          <Message class="mt-6 text-base/6">
            <MessageContent>
              <MessageHeader>
                <span class="flex items-center gap-1.5 text-xs text-muted"><Icon name="i-lucide-check" /> ViteHub CMS</span>
              </MessageHeader>
              <p class="text-base/6">Here is a draft entry for <code class="rounded bg-elevated px-1 text-sm">changelog.md</code>.</p>
              <p class="text-base/6 font-semibold">{{ suggestionDate }}</p>
              <p class="text-base/6">{{ suggestion }}</p>
            </MessageContent>
          </Message>
        </div>
        <div class="agent-view bg-stone-100 dark:bg-stone-900" :class="{ invisible: agent !== 'Claude' }" :inert="agent !== 'Claude'">
          <div class="flex items-center gap-2 font-serif text-xl"><Icon name="i-simple-icons-claude" class="size-6 text-orange-700 dark:text-orange-400" /> Claude</div>
          <p class="mt-5 ml-auto max-w-[85%] rounded-xl bg-stone-200 px-4 py-3 text-sm dark:bg-stone-800">{{ prompt }}</p>
          <p class="mt-5 font-serif text-lg">Here is a draft entry for changelog.md.</p>
          <div class="mt-3 overflow-hidden rounded-xl border border-accented bg-default">
            <div class="flex items-center gap-2 border-b border-default px-4 py-2 text-sm"><Icon name="i-lucide-file-text" /> changelog.md <span class="ml-auto text-xs text-muted">Suggestion</span></div>
            <p class="px-4 pt-4 font-serif text-lg/6 font-semibold">{{ suggestionDate }}</p>
            <p class="px-4 pb-4 font-serif text-lg/6">{{ suggestion }}</p>
          </div>
        </div>
        <div class="agent-view bg-neutral-950 font-mono text-xs/5 text-neutral-100" :class="{ invisible: agent !== 'MCP' }" :inert="agent !== 'MCP'">
          <div class="flex items-center gap-2 border-b border-neutral-700 pb-3 text-sm"><Icon name="i-simple-icons-modelcontextprotocol" class="size-5" /> ViteHub MCP</div>
          <p class="mt-5 text-neutral-300">&gt; {{ prompt }}</p>
          <p class="mt-5">Proposed run_operation <span class="text-sky-300">content.save</span></p>
          <p class="mb-2 text-neutral-400">changelog.md</p>
          <ins class="block bg-emerald-950 px-3 py-1 text-emerald-200 no-underline">+ - {{ suggestionDate }}: {{ suggestion }}</ins>
          <p class="mt-4 text-emerald-300">Ready to apply</p>
        </div>
        <div class="ui-sdk absolute top-3 right-3 sm:top-5 sm:right-5" :class="{ dark: agent === 'MCP' }">
          <CopyButton :value="prompt" aria-label="Copy prompt" title="Copy prompt" />
        </div>
      </div>
      <div class="flex items-center justify-between gap-2 border-t border-default p-3 sm:px-6">
        <Button data-motion-press to="#editor" variant="outline" @click="applySuggestion">
          <template #trailing><Icon name="i-lucide-arrow-up" /></template>
          Apply to draft</Button>
        <CopyButton :value="suggestionLine" aria-label="Copy response" title="Copy response" />
      </div>
    </div>
  </section>

  <section id="local" class="feature scroll-mt-12">
    <div class="min-w-0 md:order-last">
      <template v-if="availability === 'preview'">
        <h2 class="font-serif text-4xl tracking-tight text-balance">From CLI to Console.</h2>
        <p class="mt-4 text-pretty">Start Northping and its editor on one dev server. The Agent saves a draft, and you publish it.</p>
        <p class="mt-3 text-sm text-muted">The starter ships in an upcoming release.</p>
      </template>
      <template v-else>
        <h2 class="font-serif text-4xl tracking-tight text-balance">Run Northping locally.</h2>
        <p class="mt-4 text-pretty">Download the Nuxt site with the pages you published in this tab. Drafts and comments stay here.</p>
        <p v-if="availability === 'checkout'" class="mt-3 text-sm text-muted">Local checkout preview. The npm release lacks the CMS runtime. Link the packages from this checkout before starting the site.</p>
        <Button variant="solid" class="mt-5 min-h-11 px-4" size="lg" :loading="downloading" :disabled="!mounted" @click="download">
          <template #icon><Icon name="i-lucide-download" /></template>
          Download cms.zip</Button>
        <p v-if="downloadFailed" role="alert" class="mt-2 text-sm text-error">The download failed. Your edits are safe. Try again.</p>
        <p v-if="availability === 'checkout'" class="mt-5 text-sm">Place <code>cms.zip</code> in the ViteHub repository root and run this command there.</p>
        <p v-else class="mt-5 text-sm">Run these commands next to <code>cms.zip</code>.</p>
        <div class="mt-2 flex items-start gap-1 rounded-lg border border-accented py-3 pr-2 pl-4">
          <pre class="min-w-0 flex-1 text-xs/5 whitespace-pre-wrap sm:leading-6"><code>{{ commands }}</code></pre>
          <CopyButton :value="commands" aria-label="Copy setup commands" />
        </div>
        <p v-if="availability === 'released'" class="mt-3 text-sm text-muted">In a second terminal in <code>site</code>, run <code>pnpm vitehub editor draft pricing "Pricing for small teams"</code>. Review the draft in <code>/admin</code>.</p>
      </template>
    </div>
    <div class="min-w-0">
      <LandingCmsWalkthrough :released="availability === 'released'" />
      <details class="mt-2" @toggle="walkthrough?.pause()">
        <summary class="cursor-pointer py-3 text-sm font-medium">Watch the real recording (48s)</summary>
        <video ref="walkthrough" class="site aspect-video w-full" controls playsinline preload="none"
          aria-label="Create a site, start the dev server and publish an Agent draft in Console"
          poster="/images/cms/walkthrough.webp" src="/images/cms/walkthrough.mp4">
          <track kind="captions" label="English" srclang="en" src="/images/cms/walkthrough.vtt" default>
        </video>
      </details>
    </div>
  </section>
</template>

<style scoped>
.feature {
  contain: style;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-items: center;
  gap: clamp(2rem, 5vw, 4rem);
  max-width: 70rem;
  margin: clamp(4rem, 9vw, 8rem) auto;
  padding-inline: 1.5rem;
}

.agent-view {
  grid-area: 1 / 1;
  min-width: 0;
  padding: clamp(1rem, 3vw, 1.5rem);
}

.site {
  overflow: clip;
  overflow-wrap: anywhere;
  border: 1px solid var(--ui-border-accented);
  border-radius: 1rem;
}

@media (min-width: 48rem) {
  .feature {
    grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
  }

  #review,
  #local {
    grid-template-columns: minmax(0, 3fr) minmax(0, 2fr);
  }
}

.demo {
  contain: style;
  width: min(94%, 78rem);
}

.rendered :deep(:is(p, ul, table, h2) + :is(p, ul, table)) {
  margin-top: 0.75rem;
}

.rendered :deep(h2) {
  margin-top: 1.25rem;
  font-weight: 600;
}

.rendered :deep(ul) {
  padding-left: 1.25rem;
  list-style: disc;
}

.rendered :deep(table) {
  width: 100%;
  border-collapse: collapse;
  font-family: var(--font-sans);
  font-size: 0.875rem;
  text-align: left;
}

.rendered :deep(:is(th, td)) {
  padding: 0.375rem 0.75rem 0.375rem 0;
  border-bottom: 1px solid var(--ui-border);
}

.rendered :deep(ul[class]), .rendered :deep(ol[class]) { padding: 0; margin: 0; list-style: none; }
.rendered :deep(li[class]) { margin: 0; }
.ui-sdk :deep([data-comark-block]) { margin: 0.75rem 0; padding: 0.25rem 0.75rem 0.5rem; border: 1px dashed var(--ui-border-accented, currentColor); border-radius: 0.5rem; }
.ui-sdk :deep([data-comark-block])::before { content: "::" attr(data-comark-block); display: block; font: 500 0.6875rem/1.8 ui-monospace, monospace; color: var(--ui-text-muted, gray); }
.playback :deep(.ProseMirror > p:first-child) {
  min-height: 2lh;
}

.writing :deep(.ProseMirror > p:first-child)::after {
  content: "";
  border-left: 2px solid var(--ui-info);
}

:deep([data-slot="avatar-stack-item"]) {
  background: var(--vh-avatar-color);
  color: white;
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
    width: min(90%, 78rem);
  }
}
</style>
