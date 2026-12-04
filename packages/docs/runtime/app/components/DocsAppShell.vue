<script setup lang="ts">
import { docsCanonicalUrl } from "#docs/navigation"
import { ownsApp } from "#docs/shell"
import design from "#docs/theme"

import { resolveDocsTheme } from "../utils/docs-theme"

const props = defineProps<{
  layout?: boolean
}>()

const active = !props.layout || !ownsApp
const route = useRoute()
const words = (text: string) => ` ${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `
const { site, appBase } = useDocsConfig()
const appConfig = useAppConfig()
const theme = computed(() => resolveDocsTheme(design, appConfig.ui))

const canonical = () => docsCanonicalUrl(site.url, route.path, appBase)

if (active) {
  useHead({
    titleTemplate: title => !title ? site.name : words(title).includes(words(site.name)) ? title : `${title} · ${site.name}`,
    link: site.url ? [{ rel: "canonical", href: canonical }] : [],
    meta: ownsApp ? [] : [{ name: "viewport", content: "width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content" }],
    htmlAttrs: ownsApp ? {} : { class: "vh-docs" },
  })

  useSeoMeta({
    ogSiteName: site.name,
    ogType: "website",
    ...site.url ? { ogUrl: canonical } : {},
    twitterCard: "summary_large_image",
    robots: "index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1",
  })
}
</script>

<template>
  <!-- In an app with its own `app.vue`, the theme reaches the docs pages through `<UTheme>`. Its maps are empty in a docs site. -->
  <UTheme v-if="active" :ui="theme.ui" :props="theme.props">
    <div class="flex">
      <div class="min-w-0 flex-1">
        <AppHeader v-if="$route.meta.header !== false" />
        <slot />

        <ClientOnly>
          <AppSearch />
        </ClientOnly>
        <DocsAssistant />
      </div>
    </div>
  </UTheme>
  <slot v-else />
</template>
