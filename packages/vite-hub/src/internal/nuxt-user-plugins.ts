import { join } from "node:path"

import { writeFileIfChanged } from "@vite-hub/internal/definition-catalog"

interface NuxtPluginsLike {
  options: { plugins?: Array<string | { src: string, mode?: "client" | "server" | "all" }> }
}

/** The client plugin of Device, which opens the store and follows the signed-in account. */
export async function addDevicePlugin(nuxt: NuxtPluginsLike, projectRoot: string, options: { version: string | undefined, auth: boolean }): Promise<void> {
  const src = join(projectRoot, ".vitehub/device/nuxt-plugin.mjs")
  const open = `openDevice(${options.version === undefined ? "" : JSON.stringify({ version: options.version })})`
  const account = `
    const report = ([error]) => error && console.warn(error)
    const session = useUserSession()
    // A session read that failed names nobody, so an offline reload keeps the copies.
    watch(() => session.ready.value && !session.error.value ? session.user.value?.id ?? null : undefined, (account) => {
      if (account !== undefined) setDeviceAccount(account).then(report)
    }, { immediate: true, flush: "sync" })
    onSignOut(() => setDeviceAccount(null).then(report))`
  await writeFileIfChanged(src, `import { defineNuxtPlugin, watch } from "#imports"
import { openDevice, setDeviceAccount } from "vite-hub/device"
${options.auth ? `import { onSignOut, useUserSession } from "vite-hub/auth/vue"\n` : ""}
export default defineNuxtPlugin({
  name: "vitehub:device",${options.auth ? `\n  dependsOn: ["vitehub:auth"],` : ""}
  async setup(nuxtApp) {${options.auth ? account : ""}
    // Hydration does not wait for IndexedDB. A read that hydrates renders what the server rendered either way.
    if (nuxtApp.payload.serverRendered) nuxtApp.hooks.hookOnce("app:suspense:resolve", () => void ${open})
    else await ${open}
  },
})
`)
  const plugins = (nuxt.options.plugins ??= [])
  if (!plugins.some(plugin => (typeof plugin === "string" ? plugin : plugin.src) === src)) plugins.push({ src, mode: "client" })
}

/** The client plugin of Sync, which follows the signed-in user and clears synced rows at sign-out. */
export async function addSyncSignOutPlugin(nuxt: NuxtPluginsLike, projectRoot: string): Promise<void> {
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
  const plugins = (nuxt.options.plugins ??= [])
  if (!plugins.some(plugin => (typeof plugin === "string" ? plugin : plugin.src) === src)) plugins.push({ src, mode: "client" })
}

/**
 * The flags of the visitor in Vue. The server renders the visitor's values, except on a route that a cache can share
 * (`cache`, `swr`, `isr`, or `prerender`): there it renders the values of a visitor who is not signed in, and the
 * browser reads its own values after hydration. The browser reads them again when the signed-in user changes.
 */
export async function addFlagsPlugins(nuxt: NuxtPluginsLike, projectRoot: string, options: { auth: boolean }): Promise<void> {
  const server = join(projectRoot, ".vitehub/flags/nuxt-plugin.server.mjs")
  const client = join(projectRoot, ".vitehub/flags/nuxt-plugin.client.mjs")
  const url = "const url = `${useRuntimeConfig().app.baseURL.replace(/\\/$/, \"\")}/_vitehub/flags`"
  await writeFileIfChanged(server, `import { defineNuxtPlugin, useRequestEvent, useRuntimeConfig, useState } from "#imports"
import { getRouteRules } from "nitro/app"
import { readPublicFlags } from "vite-hub/flags/runtime"
import { createFlagsState, flagsStateKey } from "vite-hub/flags/vue"

export default defineNuxtPlugin({
  name: "vitehub:flags",
  async setup(nuxtApp) {
    ${url}
    const event = useRequestEvent()
    const { matchedRules: rules } = getRouteRules(event.req.method, event.url.pathname)
    const personal = !import.meta.prerender && !rules.cache && !rules.swr && !rules.isr && !rules.prerender
    const { flags } = await readPublicFlags(personal ? event : { user: null })
    const payload = useState("vitehub:flags", () => ({ values: flags, personal }))
    nuxtApp.vueApp.provide(flagsStateKey, createFlagsState({ url, initial: payload.value }))
  },
})
`)
  const watchUser = `
    const session = useUserSession()
    // A session read that failed names nobody, so the values stay until a read names a user other than the last one.
    let known
    watch(() => session.ready.value && !session.error.value ? session.user.value?.id ?? null : undefined, (user) => {
      if (user === undefined) return
      if (known !== undefined && user !== known) state.refresh().catch(report)
      known = user
    }, { immediate: true })`
  await writeFileIfChanged(client, `import { defineNuxtPlugin, useRuntimeConfig, useState${options.auth ? ", watch" : ""} } from "#imports"
import { createFlagsState, flagsStateKey } from "vite-hub/flags/vue"
${options.auth ? `import { useUserSession } from "vite-hub/auth/vue"
` : ""}
export default defineNuxtPlugin({
  name: "vitehub:flags",${options.auth ? `
  dependsOn: ["vitehub:auth"],` : ""}
  setup(nuxtApp) {
    ${url}
    const payload = useState("vitehub:flags", () => undefined)
    const state = createFlagsState({ url, initial: payload.value })
    nuxtApp.vueApp.provide(flagsStateKey, state)
    const report = error => console.error(error)
    if (!state.personal) {
      // Hydration renders what the server rendered. The visitor's own values come after it.
      if (nuxtApp.payload.serverRendered) nuxtApp.hooks.hookOnce("app:suspense:resolve", () => state.refresh().catch(report))
      else state.refresh().catch(report)
    }${options.auth ? watchUser : ""}
  },
})
`)
  const plugins = (nuxt.options.plugins ??= [])
  for (const [src, mode] of [[server, "server"], [client, "client"]] as const) {
    if (!plugins.some(plugin => (typeof plugin === "string" ? plugin : plugin.src) === src)) plugins.push({ src, mode })
  }
}
