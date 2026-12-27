/*
 * The Auth client that every framework entry returns from `createAuthClient()`: a proxy with the members of Better
 * Auth's client that imports Better Auth on the first call. The entry gives the import and what a `use*` hook returns.
 */
import type { BetterAuthClientOptions } from "better-auth"
import type { RequestFetch } from "../nuxt-bridge.ts"

export const LOAD: unique symbol = Symbol.for("vitehub.auth.client.load")
export const ON_LOAD: unique symbol = Symbol.for("vitehub.auth.client.on-load")
export const OPTIONS: unique symbol = Symbol.for("vitehub.auth.client.options")

type Callable = (...args: unknown[]) => unknown

export interface LazyAuthClientInit<Client extends object, Option extends BetterAuthClientOptions> {
  /** Imports the Better Auth client of the framework. */
  importClient: () => Promise<{ createAuthClient: (options?: Option) => Client }>
  resolveOptions: () => Option | undefined | Promise<Option | undefined>
  knownOptions?: () => Option | undefined
  /** What `client.useSession()` and the hooks of client plugins return before Better Auth has loaded. */
  hook: (context: { client: Client, load: () => Promise<Client> }, name: string, args: unknown[]) => unknown
  /** On the server, the fetch of the current request, so a call carries the visitor's cookie. */
  request?: () => RequestFetch | undefined
}

export function createLazyAuthClient<Client extends object, Option extends BetterAuthClientOptions>(init: LazyAuthClientInit<Client, Option>): Client {
  let loaded: Promise<Client> | undefined
  let betterAuth: Client | undefined
  const onLoad = new Set<(client: Client) => void>()
  const load = () => (loaded ??= Promise.all([init.importClient(), init.resolveOptions()]).then(([module, options]) => {
    betterAuth = module.createAuthClient(options)
    for (const run of onLoad) run(betterAuth)
    onLoad.clear()
    return betterAuth
  }).catch((error: unknown) => {
    loaded = undefined
    throw error
  }))
  const whenLoaded = (run: (client: Client) => void) => {
    if (betterAuth) run(betterAuth)
    else onLoad.add(run)
  }
  const requestClients = new WeakMap<object, Promise<Client>>()

  function loadForCall(): Promise<Client> {
    const request = "window" in globalThis ? undefined : init.request?.()
    if (!request) return load()
    let client = requestClients.get(request.request)
    if (!client) {
      client = Promise.all([init.importClient(), init.resolveOptions()]).then(([module, options]) => {
        if (options?.baseURL || options?.fetchOptions?.customFetchImpl) return load()
        // SAFETY: the same options with the origin and the fetch of the request, which change no type of the client.
        const requestOptions = { ...options, baseURL: request.origin, fetchOptions: { ...options?.fetchOptions, customFetchImpl: request.fetch } } as Option
        return module.createAuthClient(requestOptions)
      }).catch((error: unknown) => {
        requestClients.delete(request.request)
        throw error
      })
      requestClients.set(request.request, client)
    }
    return client
  }

  function call(path: string[]): unknown {
    return new Proxy(function () {}, {
      get(_, key) {
        if (key === LOAD && !path.length) return loadForCall
        if (key === ON_LOAD && !path.length) return whenLoaded
        if (key === OPTIONS && !path.length) return init.knownOptions?.()
        if (typeof key !== "string" || key === "then" || key === "catch" || key === "finally") return undefined
        if (!path.length && /^use[A-Z]/.test(key)) return (...args: unknown[]) => init.hook({ client, load }, key, args)
        return call([...path, key])
      },
      async apply(_, __, args) {
        const client = await loadForCall()
        // SAFETY: Better Auth's client resolves every path to a callable endpoint, as it does for its own calls.
        const target = path.reduce<unknown>((node, key) => Reflect.get(Object(node), key), client) as Callable
        return target(...args)
      },
    })
  }

  // SAFETY: the proxy answers every member of Better Auth's client: calls through `apply`, hooks through `hook`.
  const client = call([]) as Client
  return client
}

/** Better Auth's own client behind one that `createAuthClient()` returned, once it has loaded. */
export async function loadLazyAuthClient<Client extends object>(client: Client): Promise<Client> {
  // SAFETY: a lazy client answers `LOAD` with its loader; any other client has no such member.
  const load = Reflect.get(client, LOAD) as (() => Promise<Client>) | undefined
  return load ? await load() : client
}
