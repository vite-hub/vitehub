import { flushSync } from "react-dom"
import { createRoot } from "react-dom/client"
import { expect, it } from "vitest"

import { AuthProvider, createAuthClient, useUserSession } from "../../auth/src/react.ts"
import { ada, backend, grace, type SessionView } from "./auth-framework.ts"

it("uses the replacement provider client for the session and sign-out", async () => {
  const first = backend(ada)
  const second = backend(grace)
  const root = createRoot(document.createElement("div"))
  let current!: SessionView
  function Probe() {
    current = useUserSession()
    return null
  }
  try {
    flushSync(() => root.render(<AuthProvider client={createAuthClient(first.options)} session={ada}><Probe /></AuthProvider>))
    flushSync(() => root.render(<AuthProvider client={createAuthClient(second.options)} session={grace}><Probe /></AuthProvider>))
    expect(current.user).toEqual(grace.user)
    await current.signOut()
    expect(first.state.signOuts).toBe(0)
    expect(second.state.signOuts).toBe(1)
  }
  finally {
    flushSync(() => root.unmount())
  }
})
