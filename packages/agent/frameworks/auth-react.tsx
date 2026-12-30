import { StrictMode } from "react"
import { flushSync } from "react-dom"
import { createRoot } from "react-dom/client"
import { renderToString } from "react-dom/server"

import { AuthPermission, AuthProvider, createAuthClient, onSignOut, useAbility, useUserSession } from "../../auth/src/react.ts"
import { adasPost, words } from "./auth-framework.ts"

import type { AbilityView, AuthFramework, AuthServerFramework, PageInit, SessionView } from "./auth-framework.ts"

type Views = { ability: AbilityView, session: SessionView }

function Probe({ report }: { report: (views: Views) => void }) {
  const session = useUserSession()
  const ability = useAbility()
  report({ ability, session })
  return (
    <p>
      {session.ready ? session.user?.name ?? "signed out" : "pending"}
      {" "}
      <AuthPermission check="posts.edit" args={[adasPost]} denied={refusal => `denied:${refusal.code}`}>can edit</AuthPermission>
    </p>
  )
}

function Page({ init, report }: { init: PageInit, report: (views: Views) => void }) {
  return (
    <AuthProvider client={init.client} session={init.session}>
      {Array.from({ length: init.components ?? 1 }, (_, index) => <Probe key={index} report={report} />)}
    </AuthProvider>
  )
}

export const react: AuthFramework = {
  createClient: createAuthClient,
  mount(init) {
    let views!: Views
    const container = document.createElement("div")
    const root = createRoot(container)
    flushSync(() => root.render(<StrictMode><Page init={init} report={next => (views = next)} /></StrictMode>))
    return {
      get ability() {
        return views.ability
      },
      get session() {
        return views.session
      },
      text: () => words(container.innerHTML),
      unmount: () => flushSync(() => root.unmount()),
    }
  },
  name: "react",
  onSignOut,
}

export const reactServer: AuthServerFramework = {
  createClient: createAuthClient,
  name: "react",
  render: async init => words(renderToString(<Page init={init} report={() => undefined} />)),
}
