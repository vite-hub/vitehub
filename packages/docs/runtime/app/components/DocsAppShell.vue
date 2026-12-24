<script setup lang="ts">
import { Toast, ToastAction, ToastClose, ToastDescription, ToastRegion, ToastTitle } from "@ui-sdk/vue/toast"
import { Icon } from "@vite-hub/ui"
import { docsCanonicalUrl } from "#docs/navigation"
import { embed, ownsApp } from "#docs/shell"
const props = defineProps<{
  layout?: boolean
}>()

const active = !props.layout || !ownsApp
const toast = active ? provideDocsToaster() : undefined
const route = useRoute()
const words = (text: string) => ` ${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `
const { site, appBase } = useDocsConfig()
const canonical = () => docsCanonicalUrl(site.url, route.path, appBase)

if (active) {
  useDocsKitCss()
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
  <!-- Without the header, sticky offsets and full-height columns reserve no space for it. -->
  <div v-if="active" class="vh-docs-root ui-sdk flex" :style="embed.header ? undefined : { '--ui-header-height': '0px' }">
    <div class="min-w-0 flex-1">
      <AppHeader v-if="embed.header && $route.meta.header !== false" />
      <slot />

      <ClientOnly v-if="embed.search === 'own'">
        <AppSearch />
      </ClientOnly>
      <DocsAssistant />
      <ToastRegion v-if="toast" :toaster="toast">
        <Toast>
          <div class="grid min-w-0 gap-1">
            <ToastTitle />
            <ToastDescription class="select-text wrap-anywhere" />
          </div>
          <ToastAction />
          <ToastClose aria-label="Dismiss"><Icon name="i-lucide-x" /></ToastClose>
        </Toast>
      </ToastRegion>
    </div>
  </div>
  <slot v-else />
</template>
