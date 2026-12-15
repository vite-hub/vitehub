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
const demo = useTemplateRef("demo");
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
        Edit a post. See it live.
      </h1>
      <p class="mx-auto mt-4 max-w-xl text-sm text-balance sm:text-base">
        A free, open-source CMS for <span class="whitespace-nowrap"><UIcon name="i-simple-icons-vite" /> Vite</span>
        and <span class="whitespace-nowrap"><UIcon name="i-simple-icons-nuxt" /> Nuxt</span>.
        Run it on your own host and publish without rebuilding your site.
      </p>
    </div>

    <LandingCmsScene :scene="coast" hero class="coast relative -z-10 aspect-video w-full dark:invert dark:hue-rotate-180 lg:absolute lg:top-0" />
    <LandingCmsDemo ref="demo" :covers="covers" />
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

    <h2 class="mx-auto mt-24 max-w-6xl border-y border-default px-5 py-14 text-center font-serif text-4xl text-balance tracking-tight sm:py-20 sm:text-6xl lg:text-7xl">
      A typo shouldn’t need a deploy.
    </h2>
    <section class="story">
      <div>
        <h2 class="font-serif text-4xl tracking-tight">See the change before your readers do.</h2>
        <p class="mt-4 text-pretty">Try a new headline, swap the cover and check the page in your own layout. Readers see the last published version until you publish the draft.</p>
        <NuxtLink to="/docs/content/preview" class="mt-4 inline-flex items-center gap-1 text-sm font-medium hover:underline">
          Preview a draft <UIcon name="i-lucide-arrow-right" />
        </NuxtLink>
      </div>
      <LandingCmsScene :scene="terns" class="aspect-video dark:invert dark:hue-rotate-180" />
    </section>
    <section class="story">
      <div class="md:order-last">
        <h2 class="font-serif text-4xl tracking-tight">Write together in one draft.</h2>
        <p class="mt-4 text-pretty">In the demo, edit the opening while Mia, a simulated teammate, finishes the last paragraph. With <NuxtLink to="/docs/content/editing-together#live-editing" class="underline">Realtime on Node or Cloudflare</NuxtLink>, each writer has a named cursor in the same Markdown document.</p>
        <UButton to="#editor" class="mt-5" variant="outline" trailing-icon="i-lucide-arrow-up" @click="demo?.collaborate()">Try co-editing</UButton>
      </div>
      <figure class="border-l-2 border-accented pl-6">
        <figcaption class="mb-4 flex items-center gap-2 text-xs text-muted"><UIcon name="i-lucide-users" /> You and Mia · crossing.md</figcaption>
        <p class="font-serif text-2xl">We left the harbour at dawn.<span class="border-l-2 px-1 align-top font-sans text-xs">You</span></p>
        <p class="mt-6 font-serif text-2xl">By dusk, we could see the lights of the next harbour.<span class="bg-inverted px-1 align-top font-sans text-xs text-inverted">Mia</span></p>
      </figure>
    </section>
    <section class="story">
      <div>
        <h2 class="font-serif text-4xl tracking-tight">Leave feedback on the page.</h2>
        <p class="mt-4 text-pretty">Point to the exact sentence on the live site. Your editor sees the <NuxtLink to="/docs/comments" class="underline">comment in the Console</NuxtLink> and can resolve it after the fix.</p>
        <UButton to="#editor" class="mt-5" variant="outline" trailing-icon="i-lucide-arrow-up" @click="demo?.showSite()">Leave a comment</UButton>
      </div>
      <figure class="rounded-lg border border-default p-5">
        <figcaption class="flex items-center gap-2 text-xs text-muted"><UIcon name="i-lucide-message-square" /> Mia · /journal/crossing</figcaption>
        <blockquote class="mt-5 border-l-2 border-accented pl-3 font-serif text-xl">We set sail just before sunrise.</blockquote>
        <p class="mt-4 text-sm">Can we say what time we left the harbour?</p>
      </figure>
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
        <UButton to="#editor" variant="outline" trailing-icon="i-lucide-arrow-up" @click="demo?.applySuggestion(suggestion)">Try this excerpt</UButton>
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

.headline + p .iconify {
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
