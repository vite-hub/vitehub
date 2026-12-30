import type { BetterAuthClientOptions } from "better-auth"
import type { AuthClientLike } from "../../auth/src/internal/session-client.ts"

export interface Session {
  session: { id: string }
  user: { id: string, name: string }
}

export const ada: Session = { session: { id: "s-ada" }, user: { id: "u1", name: "Ada" } }
export const grace: Session = { session: { id: "s-grace" }, user: { id: "u2", name: "Grace" } }
export const adasPost = { authorId: "u1", published: false }

export interface SessionView {
  loggedIn: boolean
  ready: boolean
  refresh: () => Promise<unknown>
  signOut: () => Promise<unknown>
  user: { name: string } | null
}

export interface AbilityView {
  authorize: (name: "posts.edit", post: typeof adasPost) => Promise<void>
  can: (name: "posts.edit", post: typeof adasPost) => boolean | undefined
  cannot: (name: "posts.edit", post: typeof adasPost) => boolean | undefined
  ready: boolean
}

export type Client = AuthClientLike & { useSession: () => unknown }

export interface PageInit {
  client: Client
  components?: number
  session?: Session | null
}

export interface Page {
  ability: AbilityView
  session: SessionView
  text: () => string
  unmount: () => void
}

export interface AuthFramework {
  createClient: (options: BetterAuthClientOptions) => Client
  mount: (init: PageInit) => Page
  name: "react" | "svelte" | "vue"
  onSignOut: (listener: () => unknown) => () => void
}

export interface AuthServerFramework {
  createClient: (options: BetterAuthClientOptions) => Client
  name: AuthFramework["name"]
  render: (init: PageInit) => Promise<string>
}

export function backend(initial: Session | null) {
  const state = { reads: 0, session: initial, signOuts: 0 }
  const options: BetterAuthClientOptions = {
    baseURL: "http://localhost:3000",
    fetchOptions: {
      customFetchImpl: async (input: Request | URL | string) => {
        const { pathname } = new URL(input instanceof Request ? input.url : String(input))
        if (pathname.endsWith("/get-session")) {
          state.reads++
          return Response.json(state.session)
        }
        if (pathname.endsWith("/sign-out")) {
          state.signOuts++
          state.session = null
          return Response.json({ success: true })
        }
        return Response.json(null, { status: 404 })
      },
    },
  }
  return { options, state }
}

export const words = (text: string | null) => (text ?? "").replaceAll(/<!--.*?-->/g, "").replaceAll(/<[^>]+>/g, " ").replaceAll(/\s+/g, " ").trim()
