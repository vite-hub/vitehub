/*
 * The tenant of a request, for `defineContent({ tenants: { resolve } })`.
 *
 * Content reads no host, header, or path itself: `resolve` maps a request to a tenant id, or to null for the base
 * content. `run()` resolves it once per request object and holds it in an async request scope, as preview does. Inside
 * that scope the top-level document operations of `content` forward to the runtime of the request's tenant; outside it
 * they throw `CONTENT_TENANT_REQUIRED` and never fall back to the base content. An explicit operation tenant overrides the request, even without a resolver.
 */
import { contentErrorDiagnostics } from "./error-diagnostics.ts"
import { createRequestScope } from "./preview.ts"
import { parseContentTenantId } from "./tenants.ts"

import type { ContentTenantRuntime } from "./index.ts"
import type { ContentTenants } from "./tenants.ts"

/** `defineContent({ tenants })` as an object. */
export interface ContentTenantsOptions {
  /**
   * The tenant of a request, such as the site that its host names, or null for the base content. Content parses the
   * id and answers `CONTENT_TENANT_ID_INVALID` (400) for one that is not valid. It runs once per request.
   */
  resolve?: (context: { request: Request }) => string | null | Promise<string | null>
}

export const operationTenant: unique symbol = Symbol.for("vitehub.content.operationTenant")

export interface ContentTenantRequests {
  runTenant<T>(tenant: string, callback: () => Promise<T>): Promise<T>
  /** Whether `tenants.resolve` is set. */
  readonly resolves: boolean
  /** Run `callback` with the tenant of `request`. A run inside another run keeps the outer tenant. */
  run<TResult>(request: Request, callback: () => TResult | Promise<TResult>): Promise<TResult>
  /** The tenant of the current request: null for the base content, undefined outside a request. Null without `resolve`. */
  current(): string | null | undefined
  /** The tenant of the current request. Throws `CONTENT_TENANT_REQUIRED` outside a request. Null without `resolve`. */
  require(): string | null
}

export function createContentTenantRequests(tenants: true | ContentTenantsOptions | undefined): ContentTenantRequests {
  const resolve = tenants === true ? undefined : tenants?.resolve
  let scope: ReturnType<typeof createRequestScope<{ tenant: string | null }>> | undefined
  const context = () => scope ??= createRequestScope<{ tenant: string | null }>(true)
  const resolved = new WeakMap<Request, Promise<string | null>>()
  return {
    resolves: !!resolve,
    runTenant: async (tenant, callback) => await context().run({ tenant }, callback),
    async run(request, callback) {
      if (!resolve || scope?.getStore()) return await callback()
      let pending = resolved.get(request)
      if (!pending) {
        pending = Promise.resolve(resolve({ request })).then(id => id === null ? null : parseContentTenantId(id))
        resolved.set(request, pending)
      }
      return await context().run({ tenant: await pending }, callback)
    },
    current: () => resolve ? scope?.getStore()?.tenant : scope?.getStore()?.tenant ?? null,
    require() {
      const state = scope?.getStore()
      if (!state && !resolve) return null
      if (!state) throw contentErrorDiagnostics.CONTENT_TENANT_REQUIRED()
      return state.tenant
    },
  }
}

const synchronous: ReadonlySet<string> = new Set(["collection", "collections", "onChange", "tags"])

/** The top-level document operations with `resolve`: each call runs on the runtime of the current request's tenant. */
export function contentRequestOperations(requests: ContentTenantRequests, base: ContentTenantRuntime, tenant: (id: string) => ContentTenantRuntime): Omit<ContentTenantRuntime, "tenant"> {
  const forward = (target: (runtime: ContentTenantRuntime) => object, key: string) => (...args: unknown[]) => {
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
  } as unknown as Omit<ContentTenantRuntime, "tenant">
}

/** The answer of a Content route to a tenant error: 403 for `CONTENT_TENANT_MISMATCH`, 400 for an id or a missing tenant. */
export function contentTenantErrorResponse(error: unknown): Response | undefined {
  const mismatch = contentErrorDiagnostics.CONTENT_TENANT_MISMATCH.is(error)
  if (!mismatch && !contentErrorDiagnostics.CONTENT_TENANT_ID_INVALID.is(error) && !contentErrorDiagnostics.CONTENT_TENANT_REQUIRED.is(error)) return
  const { code, message, fix } = error
  return Response.json({ error: mismatch ? "forbidden" : "bad_request", code, message, ...(fix ? { fix } : {}) }, { status: mismatch ? 403 : 400, headers: { "cache-control": "private, no-store" } })
}

/**
 * Serve a request of a Content reader, such as `/api/content/**` or `/sitemap.xml`, in the tenant of the request, so a
 * reader mounted without the ViteHub tenants plugin answers for its tenant too. A tenant error answers with its status.
 */
export async function serveContentTenant(content: { tenants?: Pick<ContentTenants, "run"> }, request: Request, serve: () => Promise<Response>): Promise<Response> {
  if (!content.tenants) return await serve()
  try {
    return await content.tenants.run(request, serve)
  }
  catch (error) {
    const response = contentTenantErrorResponse(error)
    if (response) return response
    throw error
  }
}
