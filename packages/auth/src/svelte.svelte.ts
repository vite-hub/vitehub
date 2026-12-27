import { getContext, hasContext, setContext } from "svelte"
import { createSubscriber } from "svelte/reactivity"

import { abilityChecks, abilityRefusal } from "./internal/ability-client.ts"
import { registeredClientOptions, withDefaultBasePath } from "./internal/default-client.ts"
import { createLazyAuthClient, loadLazyAuthClient } from "./internal/lazy-client.ts"
import { pluginHookState, provideAuth, sessionStoreOf, userSessionSnapshot } from "./internal/session-client.ts"

import type { BetterAuthClientOptions } from "better-auth"
import type { SvelteAuthClient as BetterAuthSvelteClient } from "better-auth/svelte"
import type { AbilityRefusal } from "./abilities.ts"
import type { AbilityChecks } from "./internal/ability-client.ts"
import type { RegisteredAuthClientOptions } from "./internal/registered-client.ts"
import type { AuthClientLike, ProvidedAuth, ReadableState, SessionStore, UserSessionSnapshot } from "./internal/session-client.ts"

type LazyStores<Client> = {
  [Key in keyof Client]: Key extends `use${string}`
    ? Client[Key] extends () => { get: () => infer State } ? () => ReadableState<State> : Client[Key]
    : Client[Key]
}

/** Lazy hooks expose readable stores. Load the underlying client for writable Nanostores atoms. */
export type SvelteAuthClient<Option extends BetterAuthClientOptions> = LazyStores<BetterAuthSvelteClient<Option>>

export { default as AuthPermission } from "./AuthPermission.svelte"
export type { AuthPermissionProps } from "./AuthPermission.svelte"
export { defineAuthClient, extendAuthClient } from "./client-extension.ts"
export type { AuthClientExtension, AuthClientExtensionOptions, ExtendedAuthClientOptions } from "./client-extension.ts"
export { onSignOut } from "./internal/sign-out.ts"
export type { SignOutOptions } from "./internal/session-client.ts"

const authKey = Symbol("vitehub.auth")

function provided(): ProvidedAuth | undefined {
  return hasContext(authKey) ? getContext<ProvidedAuth>(authKey) : undefined
}

function createLazySvelteClient<Option extends BetterAuthClientOptions>(resolveOptions: () => Option | undefined | Promise<Option | undefined>, knownOptions?: () => Option | undefined): SvelteAuthClient<Option> {
  const clientProxy = createLazyAuthClient<BetterAuthSvelteClient<Option>, Option>({
    importClient: () => import("better-auth/svelte"),
    resolveOptions,
    knownOptions,
    hook: ({ client, load }, name) => name === "useSession" ? sessionStoreOf(client, provided()) : pluginHookState(client, load, name),
  })
  // SAFETY: the proxy replaces atom hooks with readable stores and forwards the other client members.
  return clientProxy as unknown as SvelteAuthClient<Option>
}

/**
 * Better Auth's Svelte client with readable stores and the same options and calls, which loads `better-auth/svelte` the first time
 * it is used. Creating one costs nothing, so an app can create it up front and only pages that sign in pay for Better
 * Auth. Calls such as `signIn.social()` wait for the load. Hooks such as `useSession()` return a store at once that is
 * pending until then. Call `useSession()` while a component is created: below `provideAuthClient()` with a `session`,
 * it starts settled with it, on the server and in the browser, and the browser reads the session again only when it
 * can change. Use `loadAuthClient()` for anything else, such as `$store`. Without `basePath`, it uses `/api/auth`
 * below the base path of the build.
 */
export function createAuthClient<Option extends BetterAuthClientOptions>(options?: Option): SvelteAuthClient<Option> {
  return createLazySvelteClient(() => withDefaultBasePath(options), () => options)
}

/** Better Auth's own Svelte client behind one that `createAuthClient()` returned, once it has loaded. */
export async function loadAuthClient<Client extends AuthClientLike>(client: Client): Promise<Client> {
  return loadLazyAuthClient(client)
}

/**
 * The type of the default client: Better Auth's Svelte client with the options of the app's `auth.client.ts`.
 * Generated declarations also register the app's Auth Definition, so `user` and `session` have the fields that the
 * Definition and its plugins add. Without them, it has the plain Better Auth fields.
 */
export type RegisteredAuthClient<TRegistry = ViteHub.AuthRegistry> = RegisteredAuthClientOptions<TRegistry> extends infer TOptions extends BetterAuthClientOptions ? SvelteAuthClient<TOptions> : SvelteAuthClient<{}>

// SAFETY: `RegisteredAuthClient` has the options of the same `auth.client.ts`, from the generated registry. Its other
// plugins change only types. Better Auth sends the same requests without them.
export const authClient = createLazySvelteClient(registeredClientOptions, registeredClientOptions) as RegisteredAuthClient

export interface AuthProviderOptions {
  /** The client of the components below. Without it, they use the default `authClient`. */
  client?: AuthClientLike
  /**
   * The session that the server read for this request, from the `load` of the layout: `null` for a signed-out
   * visitor. With it, the session is settled during server rendering and hydration, and the browser sends no first
   * request. Without it, the session is pending on the server and the browser reads it once.
   */
  session?: { session: object, user: object } | null
}

/**
 * Gives the Auth client, and the session that the server read, to the components below the one that calls it. Call it
 * while the root layout is created.
 */
export function provideAuthClient({ client = authClient, session }: AuthProviderOptions = {}): void {
  setContext(authKey, provideAuth(client, session))
}

/** The client of the nearest `provideAuthClient()`, or the default `authClient`. Call it while a component is created. */
export function useAuthClient(): typeof authClient {
  // SAFETY: the provided client uses the app's Auth Definition, which supplies `RegisteredAuthClient`'s types.
  return (provided()?.client ?? authClient) as typeof authClient
}

function tracked(store: SessionStore): () => SessionStore {
  const subscribe = createSubscriber(update => store.listen(update))
  return () => {
    subscribe()
    return store
  }
}

export type UserSession<Client extends AuthClientLike = typeof authClient> = Readonly<UserSessionSnapshot<Client>>

/**
 * The current user and session of `client`, with sign-in and sign-out actions. Each property follows the session, so
 * read it from the object (`session.user`): a destructured value does not update. Call it while a component is
 * created. Every component that calls it for the same client reads the same state.
 */
export function useUserSession<Client extends AuthClientLike = typeof authClient>(client?: Client): UserSession<Client> {
  // SAFETY: without an argument, `Client` is the type of the default client, which `useAuthClient()` returns.
  const used = (client ?? useAuthClient()) as Client
  const store = tracked(sessionStoreOf(used, provided()))
  const now = () => userSessionSnapshot(used, store())
  return {
    client: used,
    get data() { return now().data },
    get error() { return now().error },
    get impersonatedBy() { return now().impersonatedBy },
    get loggedIn() { return now().loggedIn },
    get pending() { return now().pending },
    get ready() { return now().ready },
    refresh: () => now().refresh(),
    get session() { return now().session },
    signIn: used.signIn,
    signOut: (...args) => now().signOut(...args),
    signUp: used.signUp,
    stopImpersonating: () => now().stopImpersonating(),
    get user() { return now().user },
  }
}

/** What `useAbility()` returns. */
export interface Ability extends AbilityChecks {
  /** `true` once the session is known. */
  readonly ready: boolean
}

/**
 * Checks the rules of `shared/abilities.ts` in the app, with the same rules the server runs. `can()` and `cannot()`
 * follow the session, so call them in the template or in `$derived()`. They only decide what the page shows: the
 * server must check the rule again with `requireAbility()` before it reads or changes anything. Call it while a
 * component is created.
 *
 * @example
 * const ability = useAbility()
 * const editable = $derived(ability.can("posts.edit", post))
 */
export function useAbility(client?: AuthClientLike): Ability {
  const used = client ?? useAuthClient()
  const store = tracked(sessionStoreOf(used, provided()))
  return {
    ...abilityChecks(used, () => store().get()),
    get ready() { return !store().get().isPending },
  }
}

/**
 * Internal: what `<AuthPermission>` renders. `check()` returns the rule and its arguments, or `undefined` to wait.
 * `current` is `null` when the rule allows, the refusal when it refuses, and `undefined` until the session is known.
 */
export function permissionRefusal(check: () => { name: string, args: unknown[] } | undefined): { readonly current: AbilityRefusal<never> | null | undefined } {
  const store = tracked(sessionStoreOf(useAuthClient(), provided()))
  return {
    get current() {
      const asked = check()
      const refusal = asked && abilityRefusal(store().get(), asked.name, asked.args)
      // SAFETY: the component gives the refusal the type of the rule that its `check` prop names.
      return refusal && { code: refusal.code, details: refusal.details } as AbilityRefusal<never>
    },
  }
}
