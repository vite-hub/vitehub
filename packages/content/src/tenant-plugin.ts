/*
 * A Nitro plugin that runs every request in the tenant scope of `defineContent({ tenants: { resolve } })`, so route
 * rules, middleware, and every handler see the tenant of the request. It wraps H3's fetch entry like the preview
 * plugin, after it, so the preview grant of a request is checked against the request's tenant. A tenant error, such as
 * an invalid id from `resolve` or a preview grant of another tenant, answers with its status. ViteHub generates it
 * next to the preview plugin when the Content entry sets `tenants` to an object.
 */
import { isRequest } from "@vite-hub/runtime/internal/response"

import { contentTenantErrorResponse } from "./tenant-request.ts"

import type { ContentTenants } from "./tenants.ts"

/** Loads the Content runtime, such as `() => import("./server/content.ts").then(module => module.default)`. */
export type ContentTenantsHostLoader = () => Promise<{ tenants?: Pick<ContentTenants, "run"> }>

export function defineContentTenantsPlugin(content: ContentTenantsHostLoader): (nitroApp: unknown) => void {
  return (nitroApp) => {
    if (Object(nitroApp) !== nitroApp) return
    const h3: unknown = Reflect.get(Object(nitroApp), "h3")
    const owner: object = Object(h3) === h3 && Reflect.get(Object(h3), "fetch") instanceof Function ? Object(h3) : Object(nitroApp)
    const fetch: unknown = Reflect.get(owner, "fetch")
    if (!(fetch instanceof Function)) return
    let host: ReturnType<ContentTenantsHostLoader> | undefined
    Reflect.set(owner, "fetch", async (request: unknown, ...rest: unknown[]) => {
      const call = () => Reflect.apply(fetch, owner, [request, ...rest])
      if (!isRequest(request)) return await call()
      host ??= content().catch((error: unknown) => {
        host = undefined
        throw error
      })
      const tenants = (await host).tenants
      if (!tenants) return await call()
      try {
        return await tenants.run(request, call)
      }
      catch (error) {
        const response = contentTenantErrorResponse(error)
        if (response) return response
        throw error
      }
    })
  }
}
