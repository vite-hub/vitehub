import type { Auth } from "better-auth"

/**
 * Better Auth reads the client IP for its rate limiter and for `session.ipAddress` only from request headers. Auth puts
 * the address that the host reports in this header and removes any value that a client sends, at every entry of the
 * Better Auth instances that it creates: `handler` and each `api` endpoint.
 */
export const clientAddressHeader = "x-vitehub-client-address"

const eventAddresses = new WeakMap<object, string>()

function readStringAtPath(value: unknown, path: readonly string[]): string | undefined {
  let current = value
  for (const key of path) {
    if (current === null || (typeof current !== "object" && typeof current !== "function")) return undefined
    current = Reflect.get(current, key)
  }
  return typeof current === "string" && current ? current : undefined
}

/**
 * The client IP address that the host reports for a request event: Standard Context `runtime.clientAddress`, which is
 * `cf-connecting-ip` on Cloudflare and the peer address on Node. Forwarding headers such as `X-Forwarded-For` are
 * not read.
 */
export function eventClientAddress(event: unknown): string | undefined {
  return readStringAtPath(event, ["~standard", "runtime", "clientAddress"])
}

/** Remember the host address of a Request that Auth passes to Better Auth. */
export function setRequestClientAddress(request: Request, address: string | undefined): Request {
  if (address) eventAddresses.set(request, address)
  return request
}

interface RequestInitWithDuplex extends RequestInit {
  duplex?: "half"
}

function addressedRequest(request: Request): Request {
  const address = eventAddresses.get(request) ?? readStringAtPath(request, ["ip"])
  const sent = request.headers.get(clientAddressHeader)
  if (sent === (address ?? null)) return request
  const headers = new Headers(request.headers)
  if (address) headers.set(clientAddressHeader, address)
  else headers.delete(clientAddressHeader)
  const init: RequestInitWithDuplex = { headers, method: request.method, redirect: request.redirect, signal: request.signal }
  if (request.body) {
    init.body = request.body
    init.duplex = "half"
  }
  const addressed = new Request(request.url, init)
  if ("context" in request) Object.assign(addressed, { context: request.context })
  return addressed
}

type ApiInput = { headers?: ConstructorParameters<typeof Headers>[0], request?: Request } | undefined

function withoutClientAddress(input: ApiInput): ApiInput {
  if (!input || typeof input !== "object") return input
  let result = input
  if (input.headers && (!(input.headers instanceof Headers) || input.headers.has(clientAddressHeader))) {
    const headers = new Headers(input.headers)
    if (headers.has(clientAddressHeader)) {
      headers.delete(clientAddressHeader)
      result = { ...result, headers }
    }
  }
  const request = input.request
  if (request && typeof request.url === "string" && typeof request.headers?.get === "function") {
    const addressed = addressedRequest(request)
    if (addressed !== request) result = { ...result, request: addressed }
  }
  return result
}

const isEndpoint = (value: unknown): value is (...args: never[]) => unknown => typeof value === "function"

export function wrapAuthApi(
  originalApi: Auth["api"],
  wrap: (endpoint: (...args: never[]) => unknown, api: Auth["api"]) => object,
): Auth["api"] {
  const cache = new Map<PropertyKey, unknown>()
  const wrapEndpoint = (prop: PropertyKey, value: unknown): unknown => {
    if (cache.has(prop)) return cache.get(prop)
    if (!isEndpoint(value)) return value
    const wrapped = Object.assign(wrap(value, originalApi), value)
    cache.set(prop, wrapped)
    return wrapped
  }
  // SAFETY: every endpoint retains its arguments, result shape, and metadata behind the lazy proxy.
  return new Proxy(originalApi, {
    get(target, prop, receiver) {
      if (cache.has(prop)) return cache.get(prop)
      const value = Reflect.get(target, prop, target)
      return Object.hasOwn(target, prop) ? wrapEndpoint(prop, value) : value === undefined ? Reflect.get(target, prop, receiver) : value
    },
    getOwnPropertyDescriptor(target, prop) {
      const descriptor = Reflect.getOwnPropertyDescriptor(target, prop)
      if (!descriptor) return undefined
      if ("value" in descriptor && (descriptor.configurable || descriptor.writable)) {
        return { ...descriptor, value: wrapEndpoint(prop, descriptor.value) }
      }
      return descriptor
    },
    has(target, prop) {
      return Reflect.has(target, prop)
    },
    ownKeys(target) {
      return Reflect.ownKeys(target)
    },
    set(target, prop, value) {
      if (!Reflect.set(target, prop, value, target)) return false
      cache.set(prop, value)
      return true
    },
    defineProperty(target, prop, descriptor) {
      if (!Reflect.defineProperty(target, prop, descriptor)) return false
      if ("value" in descriptor) cache.set(prop, descriptor.value)
      else cache.delete(prop)
      return true
    },
    deleteProperty(target, prop) {
      cache.delete(prop)
      return Reflect.deleteProperty(target, prop)
    },
  }) as Auth["api"]
}

/** Give Better Auth the host address of each handler request, and only that address. */
export function withClientAddress(auth: Auth): Auth {
  const handler = auth.handler
  const addressedHandler: Auth["handler"] = request => handler(addressedRequest(request))
  const originalApi: Auth["api"] | undefined = Object.getOwnPropertyDescriptor(auth, "api")?.value
  if (originalApi) {
    auth.api = wrapAuthApi(originalApi, (endpoint, api) => (input?: ApiInput, ...rest: unknown[]) =>
      Reflect.apply(endpoint, api, [withoutClientAddress(input), ...rest]))
  }
  return Object.assign(auth, { handler: addressedHandler, fetch: addressedHandler })
}
