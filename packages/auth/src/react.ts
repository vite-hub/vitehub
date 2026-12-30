import { createContext, createElement, useContext, useMemo, useSyncExternalStore } from "react"

import { abilityChecks, abilityRefusal } from "./internal/ability-client.ts"
import { registeredClientOptions, withDefaultBasePath } from "./internal/default-client.ts"
import { createLazyAuthClient, loadLazyAuthClient } from "./internal/lazy-client.ts"
import { pluginHookState, provideAuth, sessionStoreOf, userSessionSnapshot } from "./internal/session-client.ts"

import type { BetterAuthClientOptions } from "better-auth"
import type { createAuthClient as createBetterAuthClient, ReactAuthClient } from "better-auth/react"
import type { ReactNode } from "react"
import type { AbilityArgs, AbilityName, AbilityRefusal } from "./abilities.ts"
import type { AbilityChecks } from "./internal/ability-client.ts"
import type { RegisteredAuthClientOptions } from "./internal/registered-client.ts"
import type { AuthClientLike, ProvidedAuth, ReadableState, SessionStore, UserSessionSnapshot } from "./internal/session-client.ts"
import type { StoreClient } from "./internal/session-wake.ts"

export type { ReactAuthClient } from "better-auth/react"
export { defineAuthClient, extendAuthClient } from "./client-extension.ts"
export type { AuthClientExtension, AuthClientExtensionOptions, ExtendedAuthClientOptions } from "./client-extension.ts"
export { onSignOut } from "./internal/sign-out.ts"
export type { SignOutOptions } from "./internal/session-client.ts"

const AuthContext = createContext<ProvidedAuth | undefined>(undefined)

function useStoreState<State>(store: ReadableState<State>): State {
  return useSyncExternalStore(store.listen, store.get, store.get)
}

function useSessionStore(client: StoreClient): SessionStore {
  return sessionStoreOf(client, useContext(AuthContext))
}

function createLazyReactClient<Option extends BetterAuthClientOptions>(resolveOptions: () => Option | undefined | Promise<Option | undefined>, knownOptions?: () => Option | undefined): ReactAuthClient<Option> {
  return createLazyAuthClient<ReactAuthClient<Option>, Option>({
    importClient: () => import("better-auth/react"),
    resolveOptions,
    knownOptions,
    hook: ({ client, load }, name) => useStoreState(name === "useSession" ? useSessionStore(client) : pluginHookState(client, load, name)),
  })
}

/**
 * Better Auth's React client with the same options, types, and calls, which loads `better-auth/react` the first time
 * it is used. Creating one costs nothing, so an app can create it up front and only pages that sign in pay for Better
 * Auth. Calls such as `signIn.social()` wait for the load. Hooks such as `useSession()` are pending until then. Below
 * an `<AuthProvider>` with a `session`, `useSession()` starts settled with it, on the server and in the browser, and
 * the browser reads the session again only when it can change. Use `loadAuthClient()` for anything else, such as
 * `$store`. Without `basePath`, it uses `/api/auth` below the base path of the build.
 */
export const createAuthClient: typeof createBetterAuthClient = <Option extends BetterAuthClientOptions>(options?: Option) => createLazyReactClient(() => withDefaultBasePath(options), () => options)

/** Better Auth's own React client behind one that `createAuthClient()` returned, once it has loaded. */
export async function loadAuthClient<Client extends AuthClientLike>(client: Client): Promise<Client> {
  return loadLazyAuthClient(client)
}

/**
 * The type of the default client: Better Auth's React client with the options of the app's `auth.client.ts`. Generated
 * declarations also register the app's Auth Definition, so `user` and `session` have the fields that the Definition
 * and its plugins add. Without them, it has the plain Better Auth fields.
 */
export type RegisteredAuthClient<TRegistry = ViteHub.AuthRegistry> = RegisteredAuthClientOptions<TRegistry> extends infer TOptions extends BetterAuthClientOptions ? ReactAuthClient<TOptions> : ReactAuthClient<{}>

// SAFETY: `RegisteredAuthClient` has the options of the same `auth.client.ts`, from the generated registry. Its other
// plugins change only types. Better Auth sends the same requests without them.
export const authClient = createLazyReactClient(registeredClientOptions, registeredClientOptions) as RegisteredAuthClient

export interface AuthProviderProps {
  /** The client of the components below. Without it, they use the default `authClient`. */
  client?: AuthClientLike
  /**
   * The session that the server read for this request, from the loader of the page: `null` for a signed-out visitor.
   * With it, the session is settled during server rendering and hydration, and the browser sends no first request.
   * Without it, the session is pending on the server and the browser reads it once.
   */
  session?: { session: object, user: object } | null
  children?: ReactNode
}

/** Gives the Auth client, and the session that the server read, to the hooks and `<AuthPermission>` below it. */
export function AuthProvider({ client = authClient, session, children }: AuthProviderProps): ReactNode {
  const provided = useMemo(() => provideAuth(client, session), [client, session])
  return createElement(AuthContext.Provider, { value: provided }, children)
}

/** The client of the nearest `<AuthProvider>`, or the default `authClient`. */
export function useAuthClient(): typeof authClient {
  // SAFETY: the provided client uses the app's Auth Definition, which supplies `RegisteredAuthClient`'s types.
  return (useContext(AuthContext)?.client ?? authClient) as typeof authClient
}

export type UserSession<Client extends AuthClientLike = typeof authClient> = UserSessionSnapshot<Client>

/**
 * The current user and session of `client`, with sign-in and sign-out actions. Every component that calls it for the
 * same client reads the same state, so a list of components costs nothing more. The actions keep their identity
 * between renders.
 */
export function useUserSession<Client extends AuthClientLike = typeof authClient>(client?: Client): UserSession<Client> {
  const fallback = useAuthClient()
  // SAFETY: without an argument, `Client` is the type of the default client, which `useAuthClient()` returns.
  const used = (client ?? fallback) as Client
  const store = useSessionStore(used)
  useStoreState(store)
  return userSessionSnapshot(used, store)
}

/** What `useAbility()` returns. */
export interface Ability extends AbilityChecks {
  /** `true` once the session is known. */
  ready: boolean
}

/**
 * Checks the rules of `shared/abilities.ts` in the app, with the same rules the server runs. `can()` and `cannot()`
 * follow the session, so read them while rendering. They only decide what the page shows: the server must check the
 * rule again with `requireAbility()` before it reads or changes anything.
 *
 * @example
 * const { can } = useAbility()
 * return can("posts.edit", post) ? <EditButton post={post} /> : null
 */
export function useAbility(client?: AuthClientLike): Ability {
  const fallback = useAuthClient()
  const used = client ?? fallback
  const store = useSessionStore(used)
  const state = useStoreState(store)
  const checks = useMemo(() => abilityChecks(used, store.get), [used, store])
  return useMemo(() => ({ ...checks, ready: !state.isPending }), [checks, state])
}

type PermissionArguments<Args extends unknown[]> = [] extends Args ? { args?: Args } : { args: Args }

export type AuthPermissionProps<Name extends AbilityName> = {
  check: Name
  /** Render nothing, such as while the data of `args` loads. */
  pending?: boolean
  /** What to render when the rule allows. `children` is shorthand for it. */
  allowed?: ReactNode
  children?: ReactNode
  /** What to render when the rule refuses, from the refusal. */
  denied?: (refusal: AbilityRefusal<Name>) => ReactNode
} & PermissionArguments<AbilityArgs<Name>>

/** Renders `allowed` or `children` when the rule allows, `denied` when it refuses, and nothing until the session is known. */
export function AuthPermission<const Name extends AbilityName>(props: AuthPermissionProps<Name>): ReactNode {
  const state = useStoreState(useSessionStore(useAuthClient()))
  const refusal = props.pending ? undefined : abilityRefusal(state, props.check, props.args ?? [])
  if (refusal === undefined) return null
  if (refusal === null) return props.allowed ?? props.children
  // SAFETY: the refusal of the rule named `check` has the codes and details that the rule declares.
  return props.denied?.({ code: refusal.code, details: refusal.details } as AbilityRefusal<Name>)
}
