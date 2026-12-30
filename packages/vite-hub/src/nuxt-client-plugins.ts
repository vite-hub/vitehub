import { join } from "node:path"

import { writeFileIfChanged } from "@vite-hub/internal/definition-catalog"

interface NuxtPluginTarget {
  options: { plugins?: (string | { src: string, mode?: "client" | "server" | "all" })[] }
}

function addClientPlugin(nuxt: NuxtPluginTarget, src: string): void {
  const plugins = (nuxt.options.plugins ??= [])
  if (!plugins.some(plugin => (typeof plugin === "string" ? plugin : plugin.src) === src)) plugins.push({ src, mode: "client" })
}

export async function addAnalyticsPlugin(nuxt: NuxtPluginTarget, projectRoot: string): Promise<void> {
  const src = join(projectRoot, ".vitehub/analytics/nuxt-pageviews.mjs")
  await writeFileIfChanged(src, `import { defineNuxtPlugin } from "#imports"
import { trackPageviews } from "vite-hub/analytics/client"

export default defineNuxtPlugin({ name: "vite-hub:analytics", setup: () => trackPageviews() })
`)
  addClientPlugin(nuxt, src)
}

export async function addSyncSignOutPlugin(nuxt: NuxtPluginTarget, projectRoot: string): Promise<void> {
  const src = join(projectRoot, ".vitehub/sync/nuxt-sign-out.mjs")
  await writeFileIfChanged(src, `import { defineNuxtPlugin, watch } from "#imports"
import { onSignOut, useUserSession } from "vite-hub/auth/vue"
import { clearSync, setSyncUser } from "vite-hub/sync/client"

export default defineNuxtPlugin({
  name: "vite-hub:sync-sign-out",
  dependsOn: ["vitehub:auth"],
  setup() {
    const session = useUserSession()
    // A session read that failed names nobody, so an offline reload keeps the user.
    watch(() => session.ready.value && !session.error.value ? session.user.value?.id ?? null : undefined, (id) => {
      if (id !== undefined) setSyncUser(id)
    }, { immediate: true, flush: "sync" })
    onSignOut(async () => {
      await clearSync({ keepWrites: true })
      setSyncUser(null)
    })
  },
})
`)
  addClientPlugin(nuxt, src)
}
