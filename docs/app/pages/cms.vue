<script setup lang="ts">
import { Button, CopyButton, Icon } from "@vite-hub/ui";
import { cmsAvailability, cmsTemplateCommand } from "../components/landing/cms-availability";
import { landingPrimitives } from "../components/landing/content";

definePageMeta({ header: false });

const title = "ViteHub CMS for Vite and Nuxt";
const description = "Try editing a page in ViteHub CMS. Preview a draft and publish it without rebuilding your site.";
useSeoMeta({ title, description, ogTitle: title, ogDescription: description, ogImage: "https://vitehub.dev/images/cms/coast.webp" });

const availability = cmsAvailability(import.meta.dev);
const command = cmsTemplateCommand(availability === "released");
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
const extensions = ([
  ["forms", "Collect enquiries", "Add a contact form and get each message in your inbox."],
  ["realtime", "Write together", "See a teammate’s edits as you work on the same draft."],
  ["auth", "Control who publishes", "Let editors write drafts and publishers release them."],
  ["i18n", "Reach more readers", "Serve each reader the right translation of a page."],
  ["comments", "Review in context", "Leave a note on a sentence while you read the page."],
  ["agent", "Draft with AI", "Turn a product update into a first draft for review."],
] as const).map(([id, title, description]) => ({
  ...landingPrimitives.find(item => item.id === id)!,
  title,
  description,
}));
</script>

<template>
  <div class="relative isolate bg-default text-highlighted">
    <header class="mx-auto flex max-w-7xl items-center justify-between gap-2 px-4 py-1.5 sm:px-10 sm:py-4">
      <NuxtLink to="/" class="flex items-center gap-1.5 font-semibold sm:text-lg tracking-tight">
        <img src="/vitehub-mark.svg" width="23" height="21" alt="" class="dark:invert" />
        ViteHub <span class="font-normal text-muted">CMS</span>
      </NuxtLink>
      <nav class="flex items-center gap-2 text-sm font-medium sm:gap-5">
        <NuxtLink to="/docs/cms" class="inline-flex min-h-11 items-center hover:underline">Docs</NuxtLink>
        <NuxtLink to="/docs/cms/hosts" class="inline-flex min-h-11 items-center hover:underline">Hosting</NuxtLink>
        <DocsColorModeButton class="theme-toggle" />
      </nav>
    </header>
    <div class="mx-auto px-4 pt-8 text-center sm:pt-12 lg:pt-16 lg:pb-20">
      <h1 class="headline text-balance">
        Edit a page. See it live.
      </h1>
      <p class="mx-auto mt-4 max-w-xl text-sm text-balance sm:text-base">
        A free, open-source CMS for <span class="whitespace-nowrap"><Icon name="i-simple-icons-vite" /> Vite</span>
        and <span class="whitespace-nowrap"><Icon name="i-simple-icons-nuxt" /> Nuxt</span>.
        Run it on your own host and publish without rebuilding your site.
      </p>
      <div class="mt-8 flex flex-wrap items-center justify-center gap-3">
        <Button v-if="availability !== 'released'" size="lg" variant="outline" class="min-h-12 px-5 text-base" to="#editor">
          <template #icon><Icon name="i-lucide-pencil-line" /></template>
          Try the editor</Button>
        <div v-else class="flex min-h-12 min-w-0 items-center gap-3 rounded-lg border border-accented bg-default py-2 pr-2 pl-4">
          <code class="min-w-0 text-left text-xs sm:text-base">{{ command }}</code>
          <CopyButton :value="command" aria-label="Copy setup command" />
        </div>
        <Button variant="solid" size="lg" class="min-h-12 px-5 text-base" to="#local">
          <template #trailing><Icon name="i-lucide-arrow-down" /></template>
          {{ availability === "preview" ? "See the CLI" : "Run it locally" }}</Button>
      </div>
    </div>

    <LandingCmsScene :scene="coast" hero class="coast relative -z-10 aspect-video w-full dark:invert dark:hue-rotate-180 lg:absolute lg:top-0" />
    <LandingCmsDemo :covers="covers" :availability="availability">
      <NuxtLink to="/docs/cms/hosts" class="group relative mx-auto block max-w-2xl px-3 text-center" aria-label="Explore CMS hosting options">
        <svg viewBox="0 0 400 48" class="w-full text-muted" stroke="currentColor" fill="none" aria-hidden="true">
          <path d="M200 0 C200 26 50 12 50 46 M200 0 C200 26 150 12 150 46 M200 0 C200 26 250 12 250 46 M200 0 C200 26 350 12 350 46" stroke-width=".65" />
        </svg>
        <span class="grid grid-cols-4">
          <span v-for="host in hosts" :key="host.name" class="flex flex-col items-center gap-1.5 text-xs font-medium sm:text-sm">
            <Icon :name="host.icon" class="size-6" />{{ host.name }}
          </span>
        </span>
      </NuxtLink>
    </LandingCmsDemo>
    <section id="built-on" class="mx-auto my-24 max-w-5xl px-6 sm:my-32">
      <h2 class="text-center font-serif text-4xl tracking-tight text-balance sm:text-5xl">Make the CMS your own</h2>
      <p class="mx-auto mt-4 max-w-xl text-center text-balance">
        You own the code. Add ViteHub primitives to your site as you need them, from a contact form to a shared editor.
      </p>
      <div class="mt-8 grid gap-x-6 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
        <NuxtLink v-for="item in extensions" :key="item.id" :to="item.to" class="group rounded-xl p-4 hover:bg-muted">
          <span class="flex items-center gap-2 text-sm text-muted">
            <Icon :name="item.icon" class="size-5 text-highlighted" /> {{ item.name }}
            <Icon name="i-lucide-arrow-up-right" class="ml-auto size-4 group-hover:text-highlighted" />
          </span>
          <strong class="mt-3 block font-medium">{{ item.title }}</strong>
          <span class="mt-1 block text-sm text-default">{{ item.description }}</span>
        </NuxtLink>
      </div>
      <div class="mt-6 text-center">
        <Button data-motion-press to="/#primitives" variant="outline">
          <template #trailing><Icon name="i-lucide-arrow-right" /></template>
          Explore all ViteHub primitives</Button>
      </div>
      <p class="mx-auto mt-12 max-w-xl text-center text-balance">
        Write in Markdown with <a class="font-medium underline underline-offset-4" href="https://comark.dev">Comark</a>.
        <NuxtLink class="font-medium underline underline-offset-4" to="/docs/cms/markdown-components">Register your own components</NuxtLink>
        so writers can add a signup form or a pricing table right inside a post.
      </p>
    </section>
    <section class="mx-auto max-w-4xl px-6 pb-20">
      <h2 class="mb-6 font-serif text-4xl tracking-tight">Before you publish</h2>
      <details class="border-t border-default py-4">
        <summary class="cursor-pointer font-medium">Can two people edit at once?</summary>
        <p class="mt-3 max-w-prose">Yes, with <NuxtLink to="/docs/content/editing-together#live-editing" class="underline">Realtime on Node or Cloudflare</NuxtLink>. The demo simulates two writers.</p>
      </details>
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
      <Button data-motion-press to="/docs/cms" variant="outline" class="mt-6">
        <template #trailing><Icon name="i-lucide-arrow-right" /></template>
        Read the CMS docs</Button>
    </section>
  </div>
</template>

<style scoped>
.headline {
  font: 500 clamp(2.5rem, 10vw, 4rem)/1.04 Georgia, serif;
  letter-spacing: -0.055em;
}

.headline + p .iconify {
  display: inline-block;
  width: 1em;
  height: 1em;
  vertical-align: -0.125em;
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
  .coast :deep(img) {
    width: 106%;
    max-width: none;
    margin-inline: -3%;
  }

  .coast {
    margin: 0;
    max-height: 49rem;
    mask-image: linear-gradient(currentColor 78%, transparent);
  }
}
</style>
