/*
 * The tenant of a Content read, for `defineContent({ tenants })`.
 *
 * Content reads no host, header, or path itself: `resolve` maps a request to a tenant id, or to null for the base
 * content. The request runtime is the full Content runtime that the built-in routes use: each of its reads uses the
 * tenant in an async scope. `run()` sets the scope once per request object and keeps an outer one, and `bind()` always
 * sets it, which is how `content.tenant(id)`, `content.base`, and `content.forRequest(request)` read one tenant in a
 * request, a job, or a cached function. With `tenants`, `defineContent()` returns a root without the reads, so app code
 * names the tenant at each call. `contentRequestRuntime()` gives the built-in surfaces the request runtime of a root.
 * Outside a scope, with `resolve`, a read throws `CONTENT_TENANT_REQUIRED` and never falls back to the base content.
 */
import { contentRequestRuntime, contentRequestRuntimeKey } from "@vite-hub/internal/content-host"

import { contentErrorDiagnostics } from "./error-diagnostics.ts"
import { createRequestScope } from "./preview.ts"
import { parseContentTenantId } from "./tenants.ts"

import type { ContentHost } from "@vite-hub/internal/content-host"
import type { ContentDocumentOperations } from "./tenants.ts"

/** `defineContent({ tenants })` as an object. */
export interface ContentTenantsOptions {
  /**
   * The tenant of a request, such as the site that its host names, or null for the base content. Content parses the
   * id and answers `CONTENT_TENANT_ID_INVALID` (400) for one that is not valid. It runs once per request.
   */
  resolve?: (context: { request: Request }) => string | null | Promise<string | null>
}

export interface ContentTenantRequests {
  /** Whether `tenants.resolve` is set. */
  readonly resolves: boolean
  /** Run `callback` with the tenant of `request`. A run inside another run or a `bind()` keeps the outer tenant. */
  run<TResult>(request: Request, callback: () => TResult | Promise<TResult>): Promise<TResult>
  /** Run `callback` with `tenant`, whatever tenant is outside. */
  bind<TResult>(tenant: string | null, callback: () => TResult): TResult
  /** The tenant that `content.forRequest(request)` binds: the one of the scope, else the one `resolve` gives `request`. */
  forRequest(request: Request): Promise<string | null>
  /** The tenant of the scope: null for the base content, undefined outside a scope. Null without `resolve`. */
  current(): string | null | undefined
  /** The tenant of the scope. Throws `CONTENT_TENANT_REQUIRED` outside a scope. Null without `resolve`. */
  require(): string | null
}

const tenantRequestsKey = Symbol.for("vitehub.content.tenant-requests")

export { contentRequestRuntime, contentRequestRuntimeKey }
export type { ContentHost }

/** The request scope of the tenant of `content`. A runtime without tenants only runs the callback. */
export function contentTenantRequests(content: object): Pick<ContentTenantRequests, "run" | "current"> {
  const requests: Pick<ContentTenantRequests, "run" | "current"> | undefined = Reflect.get(contentRequestRuntime(content), tenantRequestsKey)
  return requests ?? { run: async (_request, callback) => await callback(), current: () => null }
}

/** Create the tenant scope of one Content runtime. `enabled` is false when no read can depend on a tenant. */
export function createContentTenantRequests(tenants: true | ContentTenantsOptions | undefined, enabled: boolean): ContentTenantRequests {
  const resolve = tenants === undefined || tenants === true ? undefined : tenants.resolve
  const scope = createRequestScope<{ tenant: string | null }>(enabled)
  const resolved = new WeakMap<Request, Promise<string | null>>()
  const current = () => scope.getStore()
  function tenantOf(request: Request, resolve: NonNullable<ContentTenantsOptions["resolve"]>): Promise<string | null> {
    let pending = resolved.get(request)
    if (!pending) {
      pending = Promise.resolve(resolve({ request })).then(id => id === null ? null : parseContentTenantId(id))
      resolved.set(request, pending)
    }
    return pending
  }
  return {
    resolves: resolve !== undefined,
    async run(request, callback) {
      if (!resolve || current()) return await callback()
      return await scope.run({ tenant: await tenantOf(request, resolve) }, callback)
    },
    // SAFETY: The scope runs the callback synchronously and returns what it returns.
    bind: (tenant, callback) => scope.run({ tenant }, callback) as ReturnType<typeof callback>,
    async forRequest(request) {
      const state = current()
      if (state) return state.tenant
      if (resolve) return await tenantOf(request, resolve)
      if (tenants === undefined) return null
      throw contentErrorDiagnostics.CONTENT_TENANT_REQUIRED({})
    },
    current: () => resolve ? current()?.tenant : current()?.tenant ?? null,
    require() {
      const state = current()
      if (state) return state.tenant
      if (resolve) throw contentErrorDiagnostics.CONTENT_TENANT_REQUIRED({})
      return null
    },
  }
}

/** Attach the tenant scope to the request runtime, for `contentTenantRequests()`. */
export function setContentTenantRequests(runtime: object, requests: ContentTenantRequests): void {
  Object.defineProperty(runtime, tenantRequestsKey, { value: requests })
}

/** The members that the root of `defineContent({ tenants })` keeps. No other member of the request runtime is on it. */
export const contentRootKeys = ["sources", "seo", "robots", "preview", "route", "access", "live", "hasPolicy", "tags", "tenants", "tenant", "base", "forRequest", "dispose"] as const

/**
 * The runtime of one tenant: its document operations, and every read of the request runtime with the tenant bound.
 * A member that is a getter, such as a plugin method, is read and called with the tenant bound.
 */
export function contentBoundRuntime(requests: ContentTenantRequests, runtime: object, operations: ContentDocumentOperations): object {
  const { tenant } = operations
  const bind = (value: unknown, owner: object): unknown => value instanceof Function ? (...args: unknown[]) => requests.bind(tenant, () => Reflect.apply(value, owner, args)) : value
  const root: ReadonlySet<string> = new Set(contentRootKeys)
  const bound: object = { ...operations }
  for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(runtime))) {
    if (!descriptor.enumerable || Object.hasOwn(bound, key) || (root.has(key) && key !== "tags")) continue
    if (descriptor.get) Object.defineProperty(bound, key, { enumerable: true, get: () => bind(requests.bind(tenant, () => Reflect.get(runtime, key)), runtime) })
    else if (key === "cache") Reflect.set(bound, key, Object.fromEntries(Object.entries(Object(descriptor.value)).map(([name, method]) => [name, bind(method, Object(descriptor.value))])))
    else Reflect.set(bound, key, bind(descriptor.value, runtime))
  }
  return bound
}

/**
 * The root that `defineContent({ tenants })` returns: the members of `runtime` that need no tenant. A call of a read
 * that the root does not have throws `CONTENT_TENANT_REQUIRED`; the read is not a key of the root.
 */
export function contentTenantRoot(runtime: object): object {
  const root: object = Object.fromEntries(contentRootKeys.flatMap(key => key in runtime ? [[key, Reflect.get(runtime, key)]] : []))
  Object.defineProperty(root, contentRequestRuntimeKey, { value: runtime })
  const removed = new Set(Object.entries(Object.getOwnPropertyDescriptors(runtime)).flatMap(([key, descriptor]) => descriptor.value instanceof Function && !(key in root) ? [key] : []))
  return new Proxy(root, {
    get(target, key, receiver) {
      if (String(key) === key && removed.has(key)) return () => { throw contentErrorDiagnostics.CONTENT_TENANT_REQUIRED({ member: key }) }
      return Reflect.get(target, key, receiver)
    },
  })
}

const synchronous: ReadonlySet<string> = new Set(["collection", "collections", "onChange"])

/** The document operations of the request runtime with `resolve`: each call runs on the runtime of the scope's tenant. */
export function contentRequestOperations(requests: ContentTenantRequests, base: ContentDocumentOperations, tenant: (id: string) => ContentDocumentOperations): Omit<ContentDocumentOperations, "tenant"> {
  const forward = (target: (runtime: ContentDocumentOperations) => object, key: string) => (...args: unknown[]) => {
    let runtime: object
    try {
      const id = requests.require()
      runtime = target(id === null ? base : tenant(id))
    }
    catch (error) {
      if (synchronous.has(key)) throw error
      return Promise.reject(error)
    }
    const method: unknown = Reflect.get(runtime, key)
    return method instanceof Function ? Reflect.apply(method, runtime, args) : method
  }
  const keys = Object.keys(base).filter(key => key !== "tenant" && key !== "sessions")
  // SAFETY: Each key forwards the method of the same name with its arguments unchanged, so the runtime's types hold.
  return {
    ...Object.fromEntries(keys.map(key => [key, forward(runtime => runtime, key)])),
    sessions: Object.fromEntries(["report", "acquire", "release", "list"].map(key => [key, forward(runtime => runtime.sessions, key)])),
  } as unknown as Omit<ContentDocumentOperations, "tenant">
}

/** The answer of a Content route to a tenant error: 403 for `CONTENT_TENANT_MISMATCH`, 400 for an id or a missing tenant. */
export function contentTenantErrorResponse(error: unknown): Response | undefined {
  const mismatch = contentErrorDiagnostics.CONTENT_TENANT_MISMATCH.is(error)
  if (!mismatch && !contentErrorDiagnostics.CONTENT_TENANT_ID_INVALID.is(error) && !contentErrorDiagnostics.CONTENT_TENANT_REQUIRED.is(error)) return
  const { code, message, fix } = error
  return Response.json({ error: mismatch ? "forbidden" : "bad_request", code, message, ...(fix ? { fix } : {}) }, { status: mismatch ? 403 : 400, headers: { "cache-control": "private, no-store" } })
}
