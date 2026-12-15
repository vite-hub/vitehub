<script setup lang="ts">
import { CopyButton } from "@vite-hub/ui";

definePageMeta({ header: false });

const title = "ViteHub CMS for Vite and Nuxt";
const description = "Try editing a post in ViteHub CMS. Preview a draft and publish it without rebuilding your site.";
useSeoMeta({ title, description, ogTitle: title, ogDescription: description, ogImage: "https://vitehub.dev/images/cms/coast.webp" });

const command = "pnpm vitehub add content";
const sail = { background: "bay", foreground: "boat", src: "/images/cms/sail.webp", alt: "A red sail in a breaking wave" };
const terns = { background: "bluffs", foreground: "flock", src: "/images/cms/terns.webp", alt: "Terns above the cliffs" };
const coast = { background: "horizon", foreground: "cliffs", src: "/images/cms/coast.webp", alt: "A lighthouse at sunset" };
const covers = [sail, terns, coast];
const hosts = [
  { name: "Cloudflare", icon: "i-simple-icons-cloudflare" },
  { name: "Vercel", icon: "i-simple-icons-vercel" },
  { name: "Docker", icon: "i-simple-icons-docker" },
  { name: "Node.js", icon: "i-simple-icons-nodedotjs" },
];
const suggestion = "At dawn we slipped past the lighthouse. By noon, even the gulls had turned back.";
const firstEdition = {
  title: "The crossing",
  excerpt: "We set sail just before sunrise. A flock of terns followed us out of the bay.",
  cover: terns,
};
const original = {
  title: "Against the tide",
  excerpt: "We left the harbour at dawn. By noon, the last strip of land had slipped out of sight.",
  cover: sail,
};
const draft = ref({ ...original });
const published = ref(firstEdition);
const versions = [{ label: "Draft", value: "draft" }, { label: "Published", value: "published" }];
const view = ref("draft");
const article = computed(() => view.value === "draft" ? draft.value : published.value);
const changed = computed(() =>
  draft.value.title !== published.value.title
  || draft.value.excerpt !== published.value.excerpt
  || draft.value.cover !== published.value.cover,
);

function applySuggestion() {
  draft.value.excerpt = suggestion;
  view.value = "draft";
}

function publish() {
  published.value = { ...draft.value };
  view.value = "published";
}

function reset() {
  draft.value = { ...original };
  published.value = firstEdition;
  view.value = "draft";
}
</script>

<template>
  <div class="relative isolate bg-default text-highlighted">
    <header class="mx-auto flex max-w-7xl items-center justify-between gap-2 px-4 py-4 sm:px-10 sm:py-7">
      <NuxtLink to="/" class="flex items-center gap-1.5 font-semibold sm:text-lg tracking-tight">
        <img src="/vitehub-mark.svg" width="23" height="21" alt="" class="dark:invert" />
        ViteHub <span class="font-normal text-muted">CMS</span>
      </NuxtLink>
      <nav class="flex items-center gap-3 text-sm font-medium sm:gap-5">
        <NuxtLink to="/docs/cms" class="hover:underline max-[360px]:hidden">Docs</NuxtLink>
        <UButton to="/docs/content/get-started" trailing-icon="i-lucide-arrow-up-right">Get started</UButton>
      </nav>
    </header>
    <div class="mx-auto px-4 pt-4 text-center sm:pt-10 lg:pb-14">
      <h1 class="headline text-balance">
        A CMS for <span class="whitespace-nowrap"><UIcon name="i-simple-icons-vite" /> Vite</span>
        and <span class="whitespace-nowrap"><UIcon name="i-simple-icons-nuxt" /> Nuxt</span>
      </h1>
      <p class="mx-auto mt-4 max-w-md text-sm text-balance sm:text-base">Edit a draft alongside your site. Publish from ViteHub Console without waiting for a rebuild.</p>
    </div>

    <LandingCmsScene :scene="coast" hero class="coast relative -z-10 aspect-video w-full dark:invert dark:hue-rotate-180 lg:absolute lg:top-0" />
    <section id="editor" aria-label="Interactive CMS demo" class="mx-auto w-[min(94%,52rem)] lg:w-[min(66%,52rem)] overflow-clip rounded-xl border border-accented bg-default">
      <div class="flex items-center gap-2 border-b border-default px-4 py-2">
        <UIcon name="i-vitehub-cms" class="size-4" />
        <h2 class="mr-auto flex min-w-0 items-center gap-2 text-sm font-medium">
          <span class="hidden text-muted sm:inline">Content /</span> Posts <span class="text-muted">/</span>
          <span class="truncate">crossing.md</span>
        </h2>
        <span class="hidden text-xs text-muted sm:inline" role="status">{{ changed ? "Unpublished changes" : "Published" }}</span>
        <UButton variant="ghost" icon="i-lucide-rotate-ccw" aria-label="Reset demo" title="Reset demo" @click="reset" />
        <UButton title="Publish in this demo" :disabled="!changed || !draft.title.trim()" @click="publish">Publish</UButton>
      </div>
      <div class="grid md:grid-cols-[43%_1fr]">
        <div class="grid min-w-0 content-start gap-3 border-default p-4 text-sm max-md:border-b md:gap-5 md:border-r md:p-6" @input="view = 'draft'">
          <UFormField label="Title">
            <UInput v-model="draft.title" class="w-full" maxlength="70" placeholder="Give your post a title" />
          </UFormField>
          <UFormField label="Excerpt">
            <UTextarea v-model="draft.excerpt" class="w-full" :rows="2" autoresize maxlength="180" />
          </UFormField>
          <fieldset>
            <legend class="mb-2 font-medium">Cover image</legend>
            <div class="flex gap-2">
              <input
                v-for="cover in covers"
                :key="cover.src"
                v-model="draft.cover"
                type="radio"
                name="cover"
                :value="cover"
                :aria-label="cover.alt"
                :style="{ backgroundImage: `url(${cover.src})` }"
                class="h-11 min-w-0 flex-1 cursor-pointer appearance-none rounded bg-cover bg-center opacity-70 checked:opacity-100 checked:ring-2 checked:ring-inverted checked:ring-offset-2 md:h-16"
              />
            </div>
          </fieldset>
        </div>
        <div class="min-w-0 p-4 md:p-6">
          <div class="flex items-center justify-between gap-2">
            <span class="flex min-w-0 items-center gap-1 text-xs text-muted"><UIcon name="i-lucide-globe" class="shrink-0" /><span class="truncate">/journal/crossing</span></span>
            <UTabs v-model="view" :items="versions" :content="false" aria-label="Article version" />
          </div>
          <article class="mt-3 flex flex-col [overflow-wrap:anywhere]">
            <LandingCmsScene :scene="article.cover" class="order-last mt-4 aspect-[3] w-full md:order-first md:mt-0" />
            <p class="mb-1 font-mono text-xs text-muted md:mt-4">FIELD NOTES / 03</p>
            <h3 class="font-serif text-3xl tracking-tight md:text-4xl">{{ article.title || "Untitled" }}</h3>
            <p class="mt-2 font-serif whitespace-pre-line md:text-lg/6">{{ article.excerpt }}</p>
          </article>
        </div>
      </div>
    </section>
    <NuxtLink to="/docs/cms/hosts" class="group relative mx-auto block max-w-2xl px-3 text-center" aria-label="Explore CMS hosting options">
      <svg viewBox="0 0 400 48" class="w-full text-muted" stroke="currentColor" fill="none" aria-hidden="true">
        <path d="M200 0 C200 26 50 12 50 46 M200 0 C200 26 150 12 150 46 M200 0 C200 26 250 12 250 46 M200 0 C200 26 350 12 350 46" stroke-width=".65" />
      </svg>
      <span class="grid grid-cols-4">
        <span v-for="host in hosts" :key="host.name" class="flex flex-col items-center gap-1.5 text-xs font-medium sm:text-sm">
          <UIcon :name="host.icon" class="size-6" />{{ host.name }}
        </span>
      </span>
      <span class="mt-4 inline-flex items-center gap-1 text-sm text-muted group-hover:underline">Choose a host <UIcon name="i-lucide-arrow-right" /></span>
    </NuxtLink>

    <section class="story">
      <div>
        <h2 class="font-serif text-4xl tracking-tight">A typo shouldn’t need a deploy.</h2>
        <p class="mt-4 text-pretty">When a post ships with your code, a one-word fix waits for the next build. With ViteHub CMS, an editor can save a draft and preview it on the page while readers see the published version.</p>
        <NuxtLink to="/docs/content/preview" class="mt-4 inline-flex items-center gap-1 text-sm font-medium hover:underline">
          Preview a draft <UIcon name="i-lucide-arrow-right" />
        </NuxtLink>
      </div>
      <LandingCmsScene :scene="terns" class="aspect-video dark:invert dark:hue-rotate-180" />
    </section>
    <section class="story">
      <div class="md:order-last">
        <h2 class="font-serif text-4xl tracking-tight">Let an agent take the first pass.</h2>
        <p class="mt-4 text-pretty">Connect your agent to ViteHub MCP. It can save a CMS draft with <code>content.save</code> and check the page with <code>content.render</code>. Publishing requires confirmation.</p>
        <NuxtLink to="/docs/console/mcp#connect-an-agent" class="mt-4 inline-flex items-center gap-1 text-sm font-medium hover:underline">
          Connect an agent <UIcon name="i-lucide-arrow-right" />
        </NuxtLink>
      </div>
      <div class="rounded-lg border border-default bg-default p-5">
        <p class="text-sm">“Rewrite the excerpt for <code>crossing.md</code>. Mention the lighthouse and save it as a draft.”</p>
        <p class="mt-5 flex items-center gap-2 text-xs text-muted"><UIcon name="i-lucide-sparkles" /> Example agent draft</p>
        <blockquote class="mt-2 mb-4 font-serif text-xl">{{ suggestion }}</blockquote>
        <UButton to="#editor" variant="outline" trailing-icon="i-lucide-arrow-up" @click="applySuggestion">Try this excerpt</UButton>
      </div>
    </section>
    <section class="story">
      <LandingCmsScene :scene="sail" class="aspect-video dark:invert dark:hue-rotate-180" />
      <div>
        <h2 class="font-serif text-4xl tracking-tight">Write your first post</h2>
        <p class="mt-4 text-pretty">Run this in your ViteHub app to create a posts collection in <code>server/content.ts</code>.</p>
        <div class="my-5 flex items-center justify-between gap-2 rounded-md border border-default py-2 pr-2 pl-3">
          <code class="text-sm">{{ command }}</code>
          <CopyButton :value="command" aria-label="Copy setup command" />
        </div>
        <UButton to="/docs/content/get-started" trailing-icon="i-lucide-arrow-right">Follow the tutorial</UButton>
      </div>
    </section>
    <section class="mx-auto max-w-4xl px-6 pb-20">
      <h2 class="mb-6 font-serif text-4xl tracking-tight">Before you publish</h2>
      <details class="border-t border-default py-4">
        <summary class="cursor-pointer font-medium">Where do my drafts live?</summary>
        <p class="mt-3 max-w-prose">Locally, ViteHub uses files and SQLite. On your host, the default store uses <NuxtLink class="underline" to="/docs/cms/hosts">Blob and Database</NuxtLink> for drafts, revisions and scheduled posts.</p>
      </details>
      <details class="border-t border-default py-4">
        <summary class="cursor-pointer font-medium">Can I keep my Markdown in GitHub?</summary>
        <p class="mt-3 max-w-prose">Yes. The GitHub store commits drafts to a separate branch. Publish directly to main or <NuxtLink class="underline" to="/docs/cms/configure#pull-request-mode">open a pull request</NuxtLink> for review. Scheduled posts need the default store.</p>
      </details>
      <details class="border-y border-default py-4">
        <summary class="cursor-pointer font-medium">Who can publish?</summary>
        <p class="mt-3 max-w-prose">You set the <NuxtLink class="underline" to="/docs/cms/access">editor roles</NuxtLink> in your app. Until you grant access, the hosted Console shows no collections.</p>
      </details>
      <NuxtLink to="/docs/cms" class="mt-6 inline-flex items-center gap-1 text-sm font-medium hover:underline">
        Read the CMS docs <UIcon name="i-lucide-arrow-right" />
      </NuxtLink>
    </section>
  </div>
</template>

<style scoped>
.story {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 20rem), 1fr));
  align-items: center;
  gap: clamp(2rem, 5vw, 4rem);
  max-width: 58rem;
  margin: clamp(4rem, 8vw, 7rem) auto;
  padding-inline: 1.5rem;
}

.headline {
  font: 500 clamp(2.5rem, 10vw, 4rem)/1.04 Georgia, serif;
  letter-spacing: -0.055em;
}

.headline .iconify {
  font-size: 0.76em;
  vertical-align: baseline;
}

.coast {
  margin-block: -16% -9%;
  mask-image: linear-gradient(transparent, currentColor 32% 80%, transparent);
}

@media (min-width: 40rem) {
  .headline {
    font-size: clamp(3rem, 5.4vw, 5.5rem);
  }
}

@media (min-width: 64rem) {
  .coast {
    margin: 0;
    max-height: 49rem;
    mask-image: linear-gradient(currentColor 78%, transparent);
  }
}
</style>
