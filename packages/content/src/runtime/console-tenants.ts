/*
 * The Console document actions in a tenant. The editor sends the tenant that it picked with each action, as
 * `context.tenant`. The action then runs on `content.tenant(id)`, after a check that the user may read the drafts of a
 * collection in that tenant, so `authorize` decides every action with that tenant. Without `context.tenant`, the actions
 * run on `content` as before: in the tenant of the request, or in the base content. Live rooms and draft previews follow
 * the host of the request, not the picked tenant, so a picked tenant has neither.
 */
import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { createViteHubConsoleActionError } from "@vite-hub/internal/console"

import { contentCollectionsRuntimeOf, registerContentCollectionsRuntime } from "../documents.ts"

import type { ViteHubConsoleDocumentActionContext, ViteHubConsoleDocumentActions } from "@vite-hub/internal/console"
import type { ContentDocumentsRuntime, ContentTenantRuntime } from "../index.ts"

type TenantsRuntime = Pick<ContentDocumentsRuntime, "collections" | "tenant" | "tenants">

async function readable(runtime: Pick<ContentTenantRuntime, "can" | "collections">, user: ViteHubConsoleDocumentActionContext["user"]): Promise<boolean> {
  return (await mapWithLimit(runtime.collections(), 3, collection => runtime.can({ user, collection: collection.name, action: "read-draft" }))).includes(true)
}

/**
 * The actions of `create(content)`, each run in the tenant of its context, plus the `tenants` action. `translate` turns
 * an error of `content.tenant(id)` into a Console action failure.
 */
export function contentConsoleTenantActions<TRuntime extends TenantsRuntime>(content: TRuntime, create: (content: TRuntime) => ViteHubConsoleDocumentActions, translate: (error: unknown) => never): ViteHubConsoleDocumentActions {
  const base = create(content)
  const opened = new WeakMap<object, ViteHubConsoleDocumentActions>()

  function tenant(id: string): ContentTenantRuntime {
    try {
      return content.tenant(id)
    }
    catch (error) {
      translate(error)
    }
  }

  async function actionsFor(context: ViteHubConsoleDocumentActionContext): Promise<ViteHubConsoleDocumentActions> {
    if (context.tenant === undefined) return base
    const api = tenant(context.tenant)
    if (!await readable(api, context.user)) {
      throw createViteHubConsoleActionError({ status: 403, code: "CONTENT_FORBIDDEN", message: `You cannot read the content of tenant ${JSON.stringify(context.tenant)}.` })
    }
    let actions = opened.get(api)
    if (!actions) {
      const runtime = Object.assign(Object.create(content, Object.getOwnPropertyDescriptors(api)), { live: false, preview: undefined })
      const documents = contentCollectionsRuntimeOf(api)
      if (documents) registerContentCollectionsRuntime(runtime, documents)
      actions = create(runtime)
      opened.set(api, actions)
    }
    return actions
  }

  const forward = (name: string) => async (...args: unknown[]) => {
    // SAFETY: The Console passes the action context as the last argument of every action.
    const context = args.at(-1) as ViteHubConsoleDocumentActionContext
    return Reflect.apply(Reflect.get(await actionsFor(context), name), undefined, args)
  }
  return {
    // SAFETY: Each entry forwards its arguments to the action of the same name, so it keeps the signature of that action.
    ...Object.fromEntries(Object.keys(base).map(name => [name, forward(name)])) as unknown as ViteHubConsoleDocumentActions,
    async tenants(context) {
      if (!content.collections().length) return []
      const listed = await content.tenants.list()
      const allowed: string[] = []
      for (const id of listed) {
        if (await readable(content.tenant(id), context.user)) allowed.push(id)
      }
      return allowed
    },
  }
}
