<script setup lang="ts">
import { CopyButton } from "@vite-hub/ui";

definePageMeta({ header: false });

const title = "ViteHub CMS for Vite and Nuxt";
const description = "Try editing a post in ViteHub CMS. Preview a draft and publish it without rebuilding your site.";
useSeoMeta({ title, description, ogTitle: title, ogDescription: description, ogImage: "https://vitehub.dev/images/cms/coast.webp" });

const command = "pnpm vitehub add content";
const sail = { src: "/images/cms/sail.webp", alt: "A red sail in a breaking wave" };
const covers = [
  sail,
  { src: "/images/cms/terns.webp", alt: "Terns above the cliffs" },
  { src: "/images/cms/coast.webp", alt: "A lighthouse at sunset" },
];
const original = {
  title: "Against the tide",
  excerpt: "We left the harbour at dawn. By noon, the last strip of land had slipped out of sight.",
  cover: sail,
};
const draft = ref({ ...original });
const published = ref({ ...original });
const versions = [{ label: "Live preview", value: "draft" }, { label: "Published", value: "published" }];
const view = ref("draft");
const article = computed(() => view.value === "draft" ? draft.value : published.value);
const changed = computed(() =>
  draft.value.title !== published.value.title
  || draft.value.excerpt !== published.value.excerpt
  || draft.value.cover !== published.value.cover,
);

function publish() {
  published.value = { ...draft.value };
  view.value = "published";
}

function reset() {
  draft.value = { ...original };
  published.value = { ...original };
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
      <h1 class="headline text-balance">Edit a post. See it live.</h1>
      <p class="mx-auto mt-3 max-w-md text-sm text-balance sm:text-base">An open-source CMS for Vite and Nuxt. Publish from ViteHub Console without rebuilding your site.</p>
    </div>

    <img src="/images/cms/coast.webp" alt="" fetchpriority="high" class="coast relative -z-10 w-full dark:invert dark:hue-rotate-180 lg:absolute lg:top-0" />
    <section aria-label="Interactive CMS demo" class="mx-auto w-[min(94%,52rem)] lg:w-[min(66%,52rem)] overflow-hidden rounded-xl border border-accented bg-default">
      <div class="flex items-center gap-2 border-b border-default px-4 py-2">
        <UIcon name="i-vitehub-cms" class="size-4" />
        <h2 class="mr-auto text-sm font-medium">Try the editor</h2>
        <UButton variant="ghost" icon="i-lucide-rotate-ccw" aria-label="Reset demo" title="Reset demo" @click="reset" />
        <UButton :disabled="!changed || !draft.title.trim()" @click="publish">Publish</UButton>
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
          <UTabs v-model="view" :items="versions" :content="false" aria-label="Article version" />
          <article class="mt-3 flex flex-col [overflow-wrap:anywhere]">
            <img :src="article.cover.src" :alt="article.cover.alt" class="order-last mt-4 aspect-[3] w-full object-cover md:order-first md:mt-0" />
            <h3 class="font-serif text-3xl tracking-tight md:mt-4 md:text-4xl">{{ article.title || "Untitled" }}</h3>
            <p class="mt-2 font-serif whitespace-pre-line md:text-lg/6">{{ article.excerpt }}</p>
          </article>
        </div>
      </div>
    </section>
    <p class="mx-auto mt-4 w-fit rounded bg-default px-3 text-center text-balance text-sm text-muted" role="status">
      {{ view === "published" ? "Readers see this version." : "Edit the draft to see your changes." }} This demo stays in your tab.
    </p>

    <section class="mx-auto my-20 grid max-w-4xl items-center gap-8 px-6 md:grid-cols-2 md:gap-16">
      <img src="/images/cms/terns.webp" loading="lazy" alt="" width="960" height="540" class="w-full dark:invert dark:hue-rotate-180" />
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
.headline {
  font: 500 clamp(2.35rem, 11vw, 6rem)/1.04 Georgia, serif;
  letter-spacing: -0.055em;
}

.coast {
  margin-block: -16% -9%;
  mask-image: linear-gradient(transparent, currentColor 32% 80%, transparent);
}

@media (min-width: 40rem) {
  .headline {
    font-size: clamp(3rem, 6.3vw, 6rem);
  }
}

@media (min-width: 64rem) {
  .coast {
    margin: 0;
    max-height: 49rem;
    object-fit: cover;
    mask-image: linear-gradient(currentColor 78%, transparent);
  }
}
</style>
