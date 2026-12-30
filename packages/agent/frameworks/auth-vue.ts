import { createApp, createSSRApp, defineComponent, getCurrentInstance, h, nextTick, reactive } from "vue"
import { renderToString } from "vue/server-renderer"

import { AuthPermission, createAuthClient, onSignOut, provideAuthClient, setSessionSeedResolver, useAbility, useUserSession } from "../../auth/src/vue.ts"
import { adasPost, words } from "./auth-framework.ts"

import type { App } from "vue"
import type { AbilityView, AuthFramework, AuthServerFramework, PageInit, SessionView } from "./auth-framework.ts"

type Views = { ability: AbilityView, session: SessionView }

const seeds = new WeakMap<App, PageInit["session"]>()
setSessionSeedResolver(() => {
  const app = getCurrentInstance()?.appContext.app
  return app ? seeds.get(app) : undefined
})

function page(init: PageInit, report: (views: Views) => void) {
  const Probe = defineComponent(() => {
    const session = useUserSession()
    const ability = useAbility()
    report({ ability: reactive(ability), session: reactive(session) })
    return () => h("p", [
      session.ready.value ? session.user.value?.name ?? "signed out" : "pending",
      " ",
      h(AuthPermission, { args: [adasPost], check: "posts.edit" }, {
        default: () => "can edit",
        denied: (refusal: { code: string }) => `denied:${refusal.code}`,
      }),
    ])
  })
  return defineComponent(() => {
    provideAuthClient(init.client)
    return () => Array.from({ length: init.components ?? 1 }, () => h(Probe))
  })
}

export const vue: AuthFramework = {
  createClient: createAuthClient,
  mount(init) {
    let views!: Views
    const target = document.createElement("div")
    const app = createApp(page(init, next => (views = next)))
    seeds.set(app, init.session)
    app.mount(target)
    return {
      ability: views.ability,
      session: views.session,
      text: () => words(target.innerHTML),
      unmount: () => app.unmount(),
    }
  },
  name: "vue",
  onSignOut,
}

export const vueServer: AuthServerFramework = {
  createClient: createAuthClient,
  name: "vue",
  async render(init) {
    const app = createSSRApp(page(init, () => undefined))
    seeds.set(app, init.session)
    return words(await renderToString(app))
  },
}

export { nextTick }
