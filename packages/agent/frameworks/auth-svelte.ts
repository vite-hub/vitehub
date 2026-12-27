import { flushSync, mount, unmount } from "svelte"
import { render } from "svelte/server"

import { createAuthClient, onSignOut } from "../../auth/src/svelte.svelte.ts"
import AuthPage from "./AuthPage.svelte"
import { words } from "./auth-framework.ts"

import type { AbilityView, AuthFramework, AuthServerFramework, SessionView } from "./auth-framework.ts"

export const svelte: AuthFramework = {
  createClient: createAuthClient,
  mount(init) {
    let views!: { ability: AbilityView, session: SessionView }
    const target = document.createElement("div")
    const component = mount(AuthPage, { props: { init, report: (next: typeof views) => (views = next) }, target })
    flushSync()
    return {
      ability: views.ability,
      session: views.session,
      text() {
        flushSync()
        return words(target.innerHTML)
      },
      unmount() {
        void unmount(component)
        flushSync()
      },
    }
  },
  name: "svelte",
  onSignOut,
}

export const svelteServer: AuthServerFramework = {
  createClient: createAuthClient,
  name: "svelte",
  render: async init => words(render(AuthPage, { props: { init, report: () => undefined } }).body),
}
